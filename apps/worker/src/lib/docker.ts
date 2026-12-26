import { UnrecoverableError } from 'bullmq';
import Docker from 'dockerode';
import tar from 'tar-stream';

import {
  CASE_TIME_LIMIT_MS,
  MAX_TIMED_OUT_CASES,
  TOTAL_TIME_LIMIT_MS,
} from '@esolang-battle/common';

import { runInBackground } from './background';

const docker = new Docker();

export type DockerResult = {
  stdout: Buffer;
  stderr: Buffer;
  exitCode: number;
  durationMs: number;
  // 制限時間に達して強制終了したか
  timedOut: boolean;
  // 時間切れのケース数か合計時間の制限に達したため、このケースを実行しなかったか
  skipped: boolean;
};

export type TestCaseWithIO = {
  id: number;
  input: string | Uint8Array;
};

const MEMORY_LIMIT = 512 * 1024 * 1024; // 512MB
// 全言語のイメージで計測した実行時の pids.peak は最大 56 (F#、6 CPU 相当)。
// Go と Elixir は CPU 数に比例して増え、12 CPU 相当では 76 になる。fork bomb もこの値で止まる
const PIDS_LIMIT = 512;
// 計測した最大のファイルは Go のビルドキャッシュの約 12MB。stdout もこの制限を受ける
const FILE_SIZE_LIMIT = 256 * 1024 * 1024; // 256MB
// CapDrop: ['ALL'] から戻す権限。
// SYS_CHROOT: esolang/bash-busybox が jailkit (jk_chrootlaunch) で chroot するため
// DAC_OVERRIDE: esolang/abc の /root/ABC/abc が uid 1001 所有かつ 0744 で、所有者以外の root は実行できないため
const CAP_ADD = ['SYS_CHROOT', 'DAC_OVERRIDE'];

/**
 * Tar helper: Create a tarball buffer from a record of files
 */
async function createTar(files: Record<string, string | Uint8Array>): Promise<Buffer> {
  const pack = tar.pack();

  const tarBufferPromise = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    pack.on('data', (chunk) => chunks.push(chunk));
    pack.on('error', reject);
    pack.on('end', () => resolve(Buffer.concat(chunks)));
  });

  for (const [name, content] of Object.entries(files)) {
    const buffer = Buffer.from(content as Uint8Array);
    await new Promise<void>((resolve, reject) => {
      pack.entry({ name, mode: 0o755, size: buffer.length }, buffer, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }
  pack.finalize();

  return tarBufferPromise;
}

/**
 * Tar helper: Extract files from a tar stream
 */
async function extractTar(stream: any): Promise<Record<string, Buffer>> {
  const extract = tar.extract();
  const files: Record<string, Buffer> = {};
  const MAX_FILE_SIZE = 1 * 1024 * 1024; // 各ファイル最大 1MB までキャプチャ

  return new Promise((resolve, reject) => {
    extract.on('entry', (header, stream, next) => {
      const chunks: Buffer[] = [];
      let currentSize = 0;
      // 取り出したディレクトリの直下だけを見る。プログラムが下の階層に作った同じ名前のファイルを混ぜない
      const [, fileName, ...rest] = header.name.split('/');

      stream.on('data', (chunk) => {
        if (currentSize < MAX_FILE_SIZE) {
          const remaining = MAX_FILE_SIZE - currentSize;
          const toAdd = chunk.length > remaining ? chunk.slice(0, remaining) : chunk;
          chunks.push(toAdd);
          currentSize += toAdd.length;
        }
      });
      stream.on('end', () => {
        if (header.type === 'file' && fileName && rest.length === 0) {
          files[fileName] = Buffer.concat(chunks);
        }
        next();
      });
      stream.on('error', reject);
    });
    extract.on('finish', () => resolve(files));
    extract.on('error', reject);
    stream.pipe(extract);
  });
}

/**
 * コンテナの設定 セキュリティなど
 */
const WORKER_LABEL = { 'com.esolang-battle.container-type': 'worker-task' };

const getHostConfig = (): Docker.HostConfig => ({
  Memory: MEMORY_LIMIT,
  MemorySwap: MEMORY_LIMIT,
  PidsLimit: PIDS_LIMIT,
  CapDrop: ['ALL'],
  CapAdd: CAP_ADD,
  SecurityOpt: ['no-new-privileges'],
  Ulimits: [
    { Name: 'fsize', Soft: FILE_SIZE_LIMIT, Hard: FILE_SIZE_LIMIT },
    { Name: 'nofile', Soft: 65535, Hard: 65535 },
    { Name: 'nproc', Soft: 4096, Hard: 8192 },
  ],
  NetworkMode: 'none',
});

// 実行の制限時間を過ぎても残っているコンテナは、worker が途中で止まって消せなかったもの
const MAX_CONTAINER_AGE_MS = TOTAL_TIME_LIMIT_MS + 3 * 60 * 1000;

/**
 * 消されずに残ったコンテナを掃除する。ほかの worker が実行中のものは消さない
 */
export async function cleanupOldContainers() {
  const containers = await docker.listContainers({
    all: true,
    filters: JSON.stringify({ label: ['com.esolang-battle.container-type=worker-task'] }),
  });
  for (const { Id, Created } of containers) {
    if (Date.now() - Created * 1000 < MAX_CONTAINER_AGE_MS) continue;
    console.log(`Cleaning up old container: ${Id}`);
    await docker
      .getContainer(Id)
      .remove({ force: true })
      .catch((err) => console.error(`Failed to remove container ${Id}:`, err));
  }
}

/**
 * コンテナの終了を待つ。制限時間を超えたら止めて true を返す
 */
async function waitWithTimeout(container: Docker.Container, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<true>((resolve) => {
    timer = setTimeout(() => resolve(true), timeoutMs);
  });
  try {
    const timedOut = await Promise.race([container.wait().then(() => false), timeout]);
    if (timedOut) {
      await container.kill().catch((err) => console.error('Failed to kill container:', err));
    }
    return timedOut;
  } finally {
    clearTimeout(timer);
  }
}

const CODE_PATH = '/tmp/solution.src';
// 結果は /tmp に書き出し、終了後に取り出す
const RUN_COMMAND = `/usr/bin/time -v -o /tmp/TIME script ${CODE_PATH} < /tmp/IN > /tmp/OUT 2> /tmp/ERR; echo $? > /tmp/EXIT`;

async function prepareContainer(
  image: string,
  code: string | Buffer,
  input: string | Uint8Array
): Promise<Docker.Container> {
  const container = await docker.createContainer({
    Image: image,
    Cmd: ['sh', '-c', RUN_COMMAND],
    HostConfig: getHostConfig(),
    Labels: WORKER_LABEL,
  });
  try {
    const files = await createTar({ 'solution.src': code, IN: input });
    await container.putArchive(files, { path: '/tmp' });
    return container;
  } catch (err) {
    removeContainer(container);
    throw err;
  }
}

function removeContainer(container: Docker.Container) {
  runInBackground(`remove container ${container.id}`, container.remove({ force: true }));
}

async function runContainer(container: Docker.Container, timeoutMs: number): Promise<DockerResult> {
  await container.start();
  const timedOut = await waitWithTimeout(container, timeoutMs);
  const files = await extractTar(await container.getArchive({ path: '/tmp' }));

  const text = (name: string) => files[name]?.toString('utf8') ?? '';
  const stdout = files['OUT'] ?? Buffer.alloc(0);
  const stderr = files['ERR'] ?? Buffer.alloc(0);

  if (timedOut) {
    return {
      stdout,
      stderr: Buffer.concat([stderr, Buffer.from('\nTime Limit Exceeded')]),
      exitCode: 137,
      // time も止めているため、計測結果がない
      durationMs: timeoutMs,
      timedOut: true,
      skipped: false,
    };
  }

  const exitCode = parseInt(text('EXIT').trim(), 10);
  return {
    stdout,
    stderr,
    exitCode: Number.isNaN(exitCode) ? -1 : exitCode,
    durationMs: parseDurationMs(text('TIME')),
    timedOut: false,
    skipped: false,
  };
}

/** /usr/bin/time -v の出力から CPU 時間を読み取る。なければ経過時間を使う */
function parseDurationMs(timeText: string): number {
  const userTime = timeText.match(/User time \(seconds\): ([\d.]+)/);
  const systemTime = timeText.match(/System time \(seconds\): ([\d.]+)/);
  if (userTime && systemTime) {
    return Math.round((parseFloat(userTime[1]) + parseFloat(systemTime[1])) * 1000);
  }
  const elapsed = timeText.match(
    /Elapsed \(wall clock\) time \(h:mm:ss or m:ss\): (?:(\d+):)?(\d+):([\d.]+)/
  );
  if (!elapsed) return 0;
  const [, hours = '0', minutes, seconds] = elapsed;
  return Math.round(
    (parseInt(hours, 10) * 3600 + parseInt(minutes, 10) * 60 + parseFloat(seconds)) * 1000
  );
}

/**
 * 実行エンジンのコア: 複数の入力を順番に処理する
 *
 * ほかのケースの入力や、前のケースが残したファイルとプロセスが見えないように、ケースごとに新しいコンテナを使う。
 * 待ち時間を減らすため、実行中に次のケースのコンテナを準備しておく
 */
async function runExecutionBatch(
  image: string,
  code: string | Buffer,
  testCases: TestCaseWithIO[]
): Promise<Record<number, DockerResult>> {
  const results: Record<number, DockerResult> = {};
  const deadline = Date.now() + TOTAL_TIME_LIMIT_MS;
  let timedOutCases = 0;
  let next: Promise<Docker.Container> | undefined;

  const prepare = (index: number) => {
    next = undefined;
    if (index >= testCases.length) return;
    next = prepareContainer(image, code, testCases[index].input);
    // 使う前に失敗しても、使うときまで例外として扱わない
    next.catch(() => undefined);
  };

  prepare(0);
  try {
    for (const [index, testCase] of testCases.entries()) {
      const remainingMs = deadline - Date.now();
      if (timedOutCases >= MAX_TIMED_OUT_CASES || remainingMs <= 0 || !next) {
        results[testCase.id] = SKIPPED_RESULT;
        continue;
      }

      const container: Docker.Container = await next;
      prepare(index + 1);
      try {
        const result = await runContainer(container, Math.min(CASE_TIME_LIMIT_MS, remainingMs));
        if (result.timedOut) timedOutCases++;
        results[testCase.id] = result;
      } finally {
        removeContainer(container);
      }
    }
    return results;
  } catch (err) {
    console.error('Execution error:', err);
    throw err;
  } finally {
    next?.then(removeContainer, () => undefined);
  }
}

const SKIPPED_RESULT: DockerResult = {
  stdout: Buffer.alloc(0),
  stderr: Buffer.alloc(0),
  exitCode: 137,
  durationMs: 0,
  timedOut: true,
  skipped: true,
};

/**
 * 単一のコード execution (コードテスト用)
 */
export async function runCode(
  image: string,
  code: string | Buffer,
  stdin = ''
): Promise<DockerResult> {
  const results = await runExecutionBatch(image, code, [{ id: 0, input: stdin }]);
  return results[0];
}

/**
 * 全テストケースの一括実行 (提出用)
 */
export async function runAllTestCases(
  image: string,
  code: string | Buffer,
  testCases: TestCaseWithIO[]
): Promise<Record<number, DockerResult>> {
  return await runExecutionBatch(image, code, testCases);
}

/** チェッカーか集計のスクリプトの不備。実行し直しても直らない */
export class JudgeScriptError extends UnrecoverableError {}

/**
 * ジャッジ用スクリプト (Checker/Aggregator) を実行する
 */
export async function runJudgeScript(
  image: string,
  code: string,
  inputJson: any,
  timeoutMs: number = CASE_TIME_LIMIT_MS
): Promise<any> {
  const files: Record<string, string> = {
    'judge.src': code,
    'input.json': JSON.stringify(inputJson),
  };

  let container: Docker.Container | undefined;
  try {
    const tarBuffer = await createTar(files);
    container = await docker.createContainer({
      Image: image,
      Cmd: ['sh', '-c', 'script /tmp/judge.src < /tmp/input.json'],
      HostConfig: getHostConfig(),
      Labels: WORKER_LABEL,
    });

    await container.putArchive(tarBuffer, { path: '/tmp' });
    await container.start();

    const isTimeout = await waitWithTimeout(container, timeoutMs);

    const logs = await container.logs({ stdout: true, stderr: true });
    const output = decodeDockerLogs(logs);

    if (isTimeout) throw new JudgeScriptError('Judge script timeout');

    try {
      return JSON.parse(output.stdout.toString('utf8').trim());
    } catch {
      throw new JudgeScriptError(
        `Invalid JSON from judge script: ${output.stdout.toString('utf8').slice(0, 1000)}\n${output.stderr.toString('utf8').slice(0, 1000)}`
      );
    }
  } catch (err) {
    console.error('Judge error:', err);
    throw err;
  } finally {
    if (container) removeContainer(container);
  }
}

/**
 * Docker logs (Buffer) から stdout/stderr を抽出するユーティリティ
 */
function decodeDockerLogs(buffer: Buffer): { stdout: Buffer; stderr: Buffer } {
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let offset = 0;
  const MAX_LOG_SIZE = 1 * 1024 * 1024; // 各ストリーム最大 1MB まで

  while (offset < buffer.length) {
    const type = buffer.readUInt8(offset);
    const size = buffer.readUInt32BE(offset + 4);
    const payload = buffer.slice(offset + 8, offset + 8 + size);

    if (type === 1) {
      stdoutChunks.push(payload);
    } else if (type === 2) {
      stderrChunks.push(payload);
    }

    offset += 8 + size;
  }

  return {
    stdout: Buffer.concat(stdoutChunks).slice(0, MAX_LOG_SIZE),
    stderr: Buffer.concat(stderrChunks).slice(0, MAX_LOG_SIZE),
  };
}
