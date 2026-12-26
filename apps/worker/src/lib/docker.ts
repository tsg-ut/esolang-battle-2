import Docker from 'dockerode';
import tar from 'tar-stream';

import {
  CASE_TIME_LIMIT_MS,
  MAX_TIMED_OUT_CASES,
  TOTAL_TIME_LIMIT_MS,
} from '@esolang-battle/common';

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
  input: string;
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
async function createTar(files: Record<string, string | Buffer>): Promise<Buffer> {
  const pack = tar.pack();

  const tarBufferPromise = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    pack.on('data', (chunk) => chunks.push(chunk));
    pack.on('error', reject);
    pack.on('end', () => resolve(Buffer.concat(chunks)));
  });

  for (const [name, content] of Object.entries(files)) {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content);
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
      const fileName = header.name.split('/').pop() || header.name;

      stream.on('data', (chunk) => {
        if (currentSize < MAX_FILE_SIZE) {
          const remaining = MAX_FILE_SIZE - currentSize;
          const toAdd = chunk.length > remaining ? chunk.slice(0, remaining) : chunk;
          chunks.push(toAdd);
          currentSize += toAdd.length;
        }
      });
      stream.on('end', () => {
        files[fileName] = Buffer.concat(chunks);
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

/**
 * 以前のセッションで残ってしまったコンテナを掃除する
 */
export async function cleanupOldContainers() {
  try {
    const containers = await docker.listContainers({
      all: true,
      filters: JSON.stringify({ label: ['com.esolang-battle.container-type=worker-task'] }),
    });
    for (const containerInfo of containers) {
      console.log(`Cleaning up old container: ${containerInfo.Id}`);
      try {
        const container = docker.getContainer(containerInfo.Id);
        await container.remove({ force: true });
      } catch (err) {
        console.error(`Failed to remove container ${containerInfo.Id}:`, err);
      }
    }
  } catch (err) {
    console.error('Failed to list containers for cleanup:', err);
  }
}

/**
 * 実行エンジンのコア: コンテナ内で複数の入力を処理する
 */
async function runExecutionBatch(
  image: string,
  code: string | Buffer,
  testCases: TestCaseWithIO[]
): Promise<Record<number, DockerResult>> {
  const codeFileName = 'solution.src';
  const files: Record<string, string | Buffer> = {
    [codeFileName]: code,
  };

  // 1 ケースごとに制限時間で止める。timeout コマンドは、ない言語や書式が違う言語があるため使わない。
  // kill -1 は、実行した sh とコンテナの PID 1 以外のすべてのプロセスを止める。
  // 後のケースに影響しないように、制限時間内に終わったときも残ったプロセスを止める
  const scriptLines: string[] = [
    'timed_out=0',
    'run_case() {',
    `  /usr/bin/time -v -o /tmp/TIME_$1 script /tmp/${codeFileName} < /tmp/IN_$1 > /tmp/OUT_$1 2>/tmp/ERR_$1 &`,
    '  pid=$!',
    `  (sleep ${CASE_TIME_LIMIT_MS / 1000}; echo 1 > /tmp/TLE_$1; kill -9 -1) &`,
    '  wait $pid',
    '  echo $? > /tmp/EXIT_$1',
    '  kill -9 -1',
    '  wait',
    '  if [ -e /tmp/TLE_$1 ]; then timed_out=$((timed_out + 1)); fi',
    `  if [ "$timed_out" -ge ${MAX_TIMED_OUT_CASES} ]; then exit; fi`,
    '}',
  ];
  for (const tc of testCases) {
    const base = String(tc.id);
    files[`IN_${base}`] = tc.input;

    // /tmp に結果を書き出す
    scriptLines.push(`run_case ${base}`);
  }

  files['runner.sh'] = scriptLines.join('\n');

  let container: Docker.Container | undefined;
  try {
    // 1. コンテナ作成
    console.log(`Creating container with image: ${image}`);
    container = await docker.createContainer({
      Image: image,
      Cmd: ['sh', '/tmp/runner.sh'],
      HostConfig: getHostConfig(),
      Labels: WORKER_LABEL,
    });

    // 2. ファイルを送り込む (/tmp に展開)
    const tarBuffer = await createTar(files);
    await container.putArchive(tarBuffer, { path: '/tmp' });

    // 3. 開始
    await container.start();

    // 4. 監視
    const waitPromise = container.wait();
    const timeoutPromise = new Promise((resolve) =>
      setTimeout(() => resolve({ timeout: true }), TOTAL_TIME_LIMIT_MS)
    );

    const raceResult: any = await Promise.race([waitPromise, timeoutPromise]);
    const isTimeout = !!(raceResult && raceResult.timeout);

    if (isTimeout) {
      await container.kill().catch((err) => console.error('Failed to kill container:', err));
    }

    // 5. 結果回収 (/tmp から取得)
    const archiveStream = await container.getArchive({ path: '/tmp' });
    const outputFiles = await extractTar(archiveStream);

    const timedOutCases = testCases.filter((tc) => `TLE_${tc.id}` in outputFiles).length;
    const stoppedEarly = isTimeout || timedOutCases >= MAX_TIMED_OUT_CASES;

    const results: Record<number, DockerResult> = {};
    for (const tc of testCases) {
      const base = String(tc.id);

      const stdout = outputFiles[`OUT_${base}`] || Buffer.alloc(0);
      let stderr = outputFiles[`ERR_${base}`] || Buffer.alloc(0);
      const exitText = (outputFiles[`EXIT_${base}`] || Buffer.from('-1')).toString('utf8');
      const timeText = (outputFiles[`TIME_${base}`] || Buffer.from('')).toString('utf8');

      let exitCode = parseInt(exitText.trim(), 10);

      const reachedCaseLimit = `TLE_${base}` in outputFiles;
      const notFinished = stoppedEarly && !(`EXIT_${base}` in outputFiles);
      const timedOut = reachedCaseLimit || notFinished;

      if (timedOut) {
        exitCode = 137;
        stderr = Buffer.concat([stderr, Buffer.from('\nTime Limit Exceeded')]);
      }

      let durationMs = 0;
      const userTimeMatch = timeText.match(/User time \(seconds\): ([\d.]+)/);
      const sysTimeMatch = timeText.match(/System time \(seconds\): ([\d.]+)/);
      const elapsedMatch = timeText.match(
        /Elapsed \(wall clock\) time \(h:mm:ss or m:ss\): (?:(\d+):)?(\d+):([\d.]+)/
      );

      if (reachedCaseLimit) {
        // time も止めているため、計測結果がない
        durationMs = CASE_TIME_LIMIT_MS;
      } else if (userTimeMatch && sysTimeMatch) {
        const userTime = parseFloat(userTimeMatch[1]);
        const sysTime = parseFloat(sysTimeMatch[1]);
        durationMs = Math.round((userTime + sysTime) * 1000);
      } else if (elapsedMatch) {
        const hours = elapsedMatch[1] ? parseInt(elapsedMatch[1], 10) : 0;
        const mins = parseInt(elapsedMatch[2], 10);
        const secs = parseFloat(elapsedMatch[3]);
        durationMs = Math.round((hours * 3600 + mins * 60 + secs) * 1000);
      }

      results[tc.id] = {
        stdout,
        stderr,
        exitCode: Number.isNaN(exitCode) ? -1 : exitCode,
        durationMs: Math.max(0, durationMs),
        timedOut,
        skipped: notFinished && !(`OUT_${base}` in outputFiles),
      };
    }
    return results;
  } catch (err) {
    console.error('Execution error:', err);
    throw err;
  } finally {
    if (container) {
      await container
        .remove({ force: true })
        .catch((err) => console.error('Failed to remove container:', err));
    }
  }
}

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
export async function runAllTestCasesInSingleContainer(
  image: string,
  code: string | Buffer,
  testCases: TestCaseWithIO[]
): Promise<Record<number, DockerResult>> {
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

    const waitPromise = container.wait();
    const timeoutPromise = new Promise((resolve) =>
      setTimeout(() => resolve({ timeout: true }), timeoutMs)
    );

    const raceResult: any = await Promise.race([waitPromise, timeoutPromise]);
    const isTimeout = !!(raceResult && raceResult.timeout);

    if (isTimeout) {
      await container.kill().catch((err) => console.error('Failed to kill judge container:', err));
    }

    const logs = await container.logs({ stdout: true, stderr: true });
    const output = decodeDockerLogs(logs);

    if (isTimeout) throw new Error('Judge script timeout');

    try {
      return JSON.parse(output.stdout.toString('utf8').trim());
    } catch (e) {
      console.error('Failed to parse judge script output:', output.stdout.toString('utf8'));
      throw new Error(`Invalid JSON from judge script: ${output.stderr}`);
    }
  } catch (err) {
    console.error('Judge error:', err);
    throw err;
  } finally {
    if (container) {
      await container
        .remove({ force: true })
        .catch((err) => console.error('Failed to remove judge container:', err));
    }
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
