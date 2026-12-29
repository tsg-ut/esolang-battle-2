import {
  type App,
  type Image,
  InvalidError,
  ModalClient,
  NotFoundError,
  RemoteError,
  type Sandbox,
} from 'modal';
import { Readable } from 'node:stream';

import { CASE_TIME_LIMIT_MS } from '@esolang-battle/common';

import { runInBackground } from '../background';
import { parseDurationMs, parseJudgeScriptOutput } from './output';
import { runCasesInParallel } from './parallel';
import { createTar, extractTar } from './tar';
import {
  BackendUnavailableError,
  CODE_FILE,
  ExecutionResult,
  JudgeScriptError,
  TIME_LIMIT_MESSAGE,
  TestCaseWithIO,
} from './types';

const APP_NAME = 'esolang-battle-2';
// 使った分だけ課金される。OS の分を含むため、Docker の 512MB より大きくする
const CPU_CORES = 1;
const MEMORY_MIB = 1024;
// 初めて使うイメージの取り込みを待つ時間。計測した最長は Swift の 54 秒
const IMAGE_TIMEOUT_MS = 5 * 60 * 1000;
// 作成を始めてから、コードを受け取れるようになるまでの時間
const START_TIMEOUT_MS = 60 * 1000;
// 制限時間に加えて、結果の受け渡しを待つ時間
const RESULT_TIMEOUT_MS = 15 * 1000;
// 制限時間のうち、CPU を使っていた割合がこれより低い時間切れは、イメージの読み込みを待っていた可能性がある
const SLOW_START_CPU_RATIO = 0.5;
const MAX_SLOW_STARTS = 3;

const READY = 'READY\n';
/**
 * 標準入力から受け取ったファイルを /tmp に置いて実行し、結果を標準出力に書く。どちらも tar を base64 にしたもの。
 * 参加者のプログラムを受け取る前に READY を出し、環境の準備の失敗と区別できるようにする
 *
 * $1: 制限時間 (秒)  $2: 実行するファイル
 */
const RUN_SCRIPT = `
cd /
printf 'READY\\n'
base64 -d | tar x -C /tmp
ulimit -f 524288
cpu() { read -r _ user nice system _ < /proc/stat; echo $((user + nice + system)); }
uptime() { read -r up _ < /proc/uptime; echo $((\${up%.*} * 100 + 1\${up#*.} - 100)); }
c=$(cpu); t=$(uptime)
/usr/bin/time -v -o /tmp/TIME timeout -s KILL "$1" script "/tmp/$2" < /tmp/IN > /tmp/OUT 2> /tmp/ERR
echo $? > /tmp/EXIT
echo "$(($(uptime) - t)) $(($(cpu) - c))" > /tmp/USAGE
mkdir /tmp/result.$$
for f in OUT ERR TIME EXIT USAGE; do head -c 1048576 /tmp/$f > /tmp/result.$$/$f; done
cd /tmp && tar c result.$$ | base64
`;

// 認証情報がないと作れないため、Modal を使うときに作る
let client: ModalClient | undefined;
const getClient = () => (client ??= new ModalClient());
let app: Promise<App> | undefined;
const images = new Map<string, Promise<Image>>();

/** 失敗した結果は残さず、次に使うときにやり直す */
function getApp(): Promise<App> {
  app ??= getClient()
    .apps.fromName(APP_NAME, { createIfMissing: true })
    .catch((err) => {
      app = undefined;
      throw err;
    });
  return app;
}

/** 初めて使うイメージは Modal に取り込む。2 回目からは、取り込み済みのものがすぐに使われる */
function getImage(name: string): Promise<Image> {
  let image = images.get(name);
  if (!image) {
    image = getApp()
      .then((app) => getClient().images.fromRegistry(name).build(app))
      .catch((err) => {
        images.delete(name);
        throw err;
      });
    images.set(name, image);
  }
  return image;
}

/** 初めての実行が遅くならないように、イメージを先に取り込む */
export async function prepareImage(name: string) {
  if ((await withTimeout(getImage(name), IMAGE_TIMEOUT_MS)) === 'timeout') {
    throw new Error(`Timed out while importing ${name}`);
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | 'timeout'> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 参加者のプログラムを渡す前の失敗を、サービスの問題とイメージの問題に分ける
 */
function toStartError(err: unknown): unknown {
  const imageProblem =
    err instanceof RemoteError ||
    err instanceof InvalidError ||
    err instanceof NotFoundError ||
    // イメージの取り込みの失敗には、専用の型がない
    (err instanceof Error && /^Image build for \S+ failed/.test(err.message));
  if (imageProblem) return err;
  return new BackendUnavailableError(`Modal is unavailable: ${String(err)}`, { cause: err });
}

function terminate(sandbox: Sandbox) {
  runInBackground(
    `terminate sandbox ${sandbox.sandboxId}`,
    sandbox.terminate().finally(() => sandbox.detach())
  );
}

type RawResult = { files: Record<string, Buffer>; elapsedMs: number; cpuMs: number };

/** サンドボックスを 1 つ作って実行する。結果を返さずに終わったときは undefined を返す */
async function runSandbox(
  imageName: string,
  fileName: string,
  files: Record<string, string | Uint8Array>,
  timeoutMs: number
): Promise<RawResult | 'timeout' | undefined> {
  let sandbox: Sandbox | undefined;
  try {
    let reader: ReadableStreamDefaultReader<string>;
    let output = '';
    try {
      const image = await withTimeout(getImage(imageName), IMAGE_TIMEOUT_MS);
      if (image === 'timeout') throw new Error(`Timed out while importing ${imageName}`);
      sandbox = await getClient().sandboxes.create(await getApp(), image, {
        command: ['sh', '-c', RUN_SCRIPT, 'sh', String(timeoutMs / 1000), fileName],
        // gVisor では 32 ビットのプログラムが動かない
        runtime: 'vm',
        cpu: CPU_CORES,
        cpuLimit: CPU_CORES,
        memoryMiB: MEMORY_MIB,
        memoryLimitMiB: MEMORY_MIB,
        blockNetwork: true,
        // worker が途中で止まっても残り続けないようにする
        timeoutMs: START_TIMEOUT_MS + timeoutMs + RESULT_TIMEOUT_MS,
      });
      reader = sandbox.stdout.getReader();
      const waitUntilReady = async () => {
        while (output.length < READY.length) {
          const { done, value } = await reader.read();
          if (done) throw new Error('The sandbox exited before it became ready');
          output += value;
        }
      };
      if ((await withTimeout(waitUntilReady(), START_TIMEOUT_MS)) === 'timeout') {
        throw new Error('The sandbox did not become ready');
      }
      output = output.slice(READY.length);
    } catch (err) {
      throw toStartError(err);
    }

    const { stdin } = sandbox;
    const communicate = async () => {
      const writer = stdin.getWriter();
      await writer.write((await createTar(files)).toString('base64'));
      await writer.close();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        output += value;
      }
    };
    // コンテナの中の制限時間が効かなかったときも、ここで打ち切る
    if ((await withTimeout(communicate(), timeoutMs + RESULT_TIMEOUT_MS)) === 'timeout') {
      return 'timeout';
    }
    return await parseResult(output);
  } finally {
    if (sandbox) terminate(sandbox);
  }
}

async function parseResult(output: string): Promise<RawResult | undefined> {
  const files = await extractTar(Readable.from([Buffer.from(output, 'base64')])).catch((err) => {
    console.error('Failed to read the result from Modal:', err);
    return undefined;
  });
  const usage = files?.USAGE?.toString('utf8').match(/^(\d+) (\d+)/);
  if (!files || !usage) return undefined;
  // どちらも 1/100 秒単位
  return { files, elapsedMs: Number(usage[1]) * 10, cpuMs: Number(usage[2]) * 10 };
}

/**
 * プログラムを実行する。次のときはやり直す
 *
 * - 結果を返さずに終わった: サービスの一時的な問題の可能性がある。1 回だけやり直す
 * - CPU をあまり使わずに時間切れになった: イメージの読み込みを待つ時間が長いことがある。
 *   別のマシンで動くと再び遅くなることがあるため、合計で MAX_SLOW_STARTS 回まで実行する
 */
async function runProgram(
  image: string,
  fileName: string,
  files: Record<string, string | Uint8Array>,
  timeoutMs = CASE_TIME_LIMIT_MS
): Promise<ExecutionResult> {
  const run = () => runSandbox(image, fileName, files, timeoutMs);
  const isSlowStart = (raw: RawResult) =>
    raw.elapsedMs >= timeoutMs && raw.cpuMs < timeoutMs * SLOW_START_CPU_RATIO;

  let raw = await run();
  let crashes = 0;
  let slowStarts = 0;
  while (raw !== 'timeout') {
    if (!raw ? ++crashes >= 2 : !isSlowStart(raw) || ++slowStarts >= MAX_SLOW_STARTS) break;
    console.log(`Retrying a run of ${image} on Modal`);
    raw = await run();
  }

  if (raw === 'timeout') {
    return {
      stdout: Buffer.alloc(0),
      stderr: TIME_LIMIT_MESSAGE,
      exitCode: 137,
      durationMs: timeoutMs,
      timedOut: true,
      skipped: false,
    };
  }
  // 2 回続けて結果を返さなければ、プログラムが実行環境を壊したとみなす
  if (!raw) {
    return {
      stdout: Buffer.alloc(0),
      stderr: Buffer.from('The execution environment stopped unexpectedly'),
      exitCode: -1,
      durationMs: 0,
      timedOut: false,
      skipped: false,
    };
  }

  const { files: result, elapsedMs } = raw;
  const timedOut = elapsedMs >= timeoutMs;
  const stderr = result.ERR ?? Buffer.alloc(0);
  const exitCode = parseInt(result.EXIT?.toString('utf8') ?? '', 10);
  return {
    stdout: result.OUT ?? Buffer.alloc(0),
    stderr: timedOut ? Buffer.concat([stderr, TIME_LIMIT_MESSAGE]) : stderr,
    exitCode: timedOut ? 137 : Number.isNaN(exitCode) ? -1 : exitCode,
    durationMs: timedOut ? timeoutMs : parseDurationMs(result.TIME?.toString('utf8') ?? ''),
    timedOut,
    skipped: false,
  };
}

export async function runCode(
  image: string,
  code: string | Buffer,
  stdin = ''
): Promise<ExecutionResult> {
  return await runProgram(image, CODE_FILE, { [CODE_FILE]: code, IN: stdin });
}

export async function runAllTestCases(
  image: string,
  code: string | Buffer,
  testCases: TestCaseWithIO[]
): Promise<Record<number, ExecutionResult>> {
  return await runCasesInParallel(testCases, ({ input }) =>
    runProgram(image, CODE_FILE, { [CODE_FILE]: code, IN: input })
  );
}

/**
 * ジャッジ用スクリプト (Checker/Aggregator) を実行する
 */
export async function runJudgeScript(
  image: string,
  code: string,
  inputJson: unknown
): Promise<any> {
  const result = await runProgram(image, 'judge.src', {
    'judge.src': code,
    IN: JSON.stringify(inputJson),
  });
  if (result.timedOut) throw new JudgeScriptError('Judge script timeout');
  return parseJudgeScriptOutput(result.stdout, result.stderr);
}
