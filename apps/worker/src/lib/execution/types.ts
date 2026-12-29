import { UnrecoverableError } from 'bullmq';

// Docker と Modal のどちらで実行するときにも使う型と定数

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
