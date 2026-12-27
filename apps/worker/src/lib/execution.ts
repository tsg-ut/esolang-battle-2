import { UnrecoverableError } from 'bullmq';
import tar from 'tar-stream';

// Docker と Modal のどちらで実行するときにも使う型と処理

export type ExecutionResult = {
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

/** 実行先のサービスに接続できない。参加者のプログラムとは関係がなく、復旧すれば実行できる */
export class BackendUnavailableError extends Error {}

/** チェッカーか集計のスクリプトの不備。実行し直しても直らない */
export class JudgeScriptError extends UnrecoverableError {}

// 参加者のプログラムを置くファイル。コンテナの /tmp に入れる
export const CODE_FILE = 'solution.src';
export const TIME_LIMIT_MESSAGE = Buffer.from('\nTime Limit Exceeded');

export const SKIPPED_RESULT: ExecutionResult = {
  stdout: Buffer.alloc(0),
  stderr: Buffer.alloc(0),
  exitCode: 137,
  durationMs: 0,
  timedOut: true,
  skipped: true,
};

/**
 * Tar helper: Create a tarball buffer from a record of files
 */
export async function createTar(files: Record<string, string | Uint8Array>): Promise<Buffer> {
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
export async function extractTar(stream: any): Promise<Record<string, Buffer>> {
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

/** /usr/bin/time -v の出力から CPU 時間を読み取る。なければ経過時間を使う */
export function parseDurationMs(timeText: string): number {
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

/** チェッカーか集計のスクリプトの出力を JSON として読む */
export function parseJudgeScriptOutput(stdout: Buffer, stderr: Buffer): unknown {
  try {
    return JSON.parse(stdout.toString('utf8').trim());
  } catch {
    throw new JudgeScriptError(
      `Invalid JSON from judge script: ${stdout.toString('utf8').slice(0, 1000)}\n${stderr.toString('utf8').slice(0, 1000)}`
    );
  }
}
