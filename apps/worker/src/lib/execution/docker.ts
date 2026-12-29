import Docker from 'dockerode';

import {
  CASE_TIME_LIMIT_MS,
  MAX_TIMED_OUT_CASES,
  TOTAL_TIME_LIMIT_MS,
} from '@esolang-battle/common';

import { runInBackground } from '../background';
import { parseDurationMs, parseJudgeScriptOutput } from './output';
import { createTar, extractTar } from './tar';
import {
  CODE_FILE,
  ExecutionResult,
  JudgeScriptError,
  SKIPPED_RESULT,
  TIME_LIMIT_MESSAGE,
  TestCaseWithIO,
} from './types';

const docker = new Docker();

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

// 結果は /tmp に書き出し、終了後に取り出す
const RUN_COMMAND = `/usr/bin/time -v -o /tmp/TIME script /tmp/${CODE_FILE} < /tmp/IN > /tmp/OUT 2> /tmp/ERR; echo $? > /tmp/EXIT`;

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
    const files = await createTar({ [CODE_FILE]: code, IN: input });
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

async function runContainer(
  container: Docker.Container,
  timeoutMs: number
): Promise<ExecutionResult> {
  await container.start();
  const timedOut = await waitWithTimeout(container, timeoutMs);
  const files = await extractTar(await container.getArchive({ path: '/tmp' }));

  const text = (name: string) => files[name]?.toString('utf8') ?? '';
  const stdout = files['OUT'] ?? Buffer.alloc(0);
  const stderr = files['ERR'] ?? Buffer.alloc(0);

  if (timedOut) {
    return {
      stdout,
      stderr: Buffer.concat([stderr, TIME_LIMIT_MESSAGE]),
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
): Promise<Record<number, ExecutionResult>> {
  const results: Record<number, ExecutionResult> = {};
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

/** 初めての実行が失敗しないように、イメージを先に取得する */
export async function prepareImage(name: string) {
  const stream = await docker.pull(name);
  await new Promise<void>((resolve, reject) => {
    docker.modem.followProgress(stream, (err) => (err ? reject(err) : resolve()));
  });
}

/**
 * 単一のコード execution (コードテスト用)
 */
export async function runCode(
  image: string,
  code: string | Buffer,
  stdin = ''
): Promise<ExecutionResult> {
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
): Promise<Record<number, ExecutionResult>> {
  return await runExecutionBatch(image, code, testCases);
}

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

    return parseJudgeScriptOutput(output.stdout, output.stderr);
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
