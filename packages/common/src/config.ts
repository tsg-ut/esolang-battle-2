/**
 * Shared Infrastructure Configurations
 */

// Redis Connection Settings
const getRedisUrl = () => {
  if (typeof (globalThis as any).process !== 'undefined') {
    const process = (globalThis as any).process;
    if (process.env.REDIS_URL) return process.env.REDIS_URL;
    const host = process.env.REDIS_HOST || 'localhost';
    const port = process.env.REDIS_PORT || '6379';
    return `redis://${host}:${port}`;
  }
  return 'redis://localhost:6379';
};

export const REDIS_CONFIG = {
  url: getRedisUrl(),
  options: {
    maxRetriesPerRequest: null, // Required by BullMQ
  },
};

// Execution Limits
export const CASE_TIME_LIMIT_MS = 20 * 1000;
// 提出 1 件の全ケースの合計
export const TOTAL_TIME_LIMIT_MS = 120 * 1000;
// この数のケースが時間切れになったら、残りを実行しない。
// コンパイルが重いだけの提出を止めずに、無限ループが判定枠を使う時間を 60 秒に抑える
export const MAX_TIMED_OUT_CASES = 3;

// 1 人が同時に実行できる件数。提出とコードテストは別々に数える
export type ExecutionSlotKind = 'submission' | 'test';
export const MAX_CONCURRENT_EXECUTIONS_PER_USER: Record<ExecutionSlotKind, number> = {
  submission: 1,
  test: 1,
};
export const getExecutionSlotKey = (kind: ExecutionSlotKind, userId: string) =>
  `execution-slots:${kind}:${userId}`;

// Default BullMQ Job Options
export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 1000,
  },
  removeOnComplete: true,
  removeOnFail: {
    count: 500,
  },
};

// 新しく設定するパスワードの長さ。これより短い設定済みのパスワードでもログインはできる
export const MIN_PASSWORD_LENGTH = 10;

// 同じメールアドレスか IP アドレスからのログインの失敗が、この時間にこの回数へ達したら、同じ時間だけ止める
export const LOGIN_ATTEMPT_LIMIT = 10;
export const LOGIN_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
// ログインを止めているときに、認証の処理から画面へ渡すエラー
export const LOGIN_BLOCKED_ERROR = 'LoginBlocked';

// 利用者ごとに、招待リンクの発行と承諾を、それぞれこの時間にこの回数まで受け付ける
export const INVITATION_LIMIT = 20;
export const INVITATION_WINDOW_MS = 60 * 60 * 1000;
