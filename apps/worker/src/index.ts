import { Job, Worker } from 'bullmq';
import 'dotenv/config';

import { getExecutionSlotKey } from '@esolang-battle/common';
import { prisma } from '@esolang-battle/db';

import { syncBoardWithSubmissions } from './jobs/board';
import { requeueMissingSubmissions } from './jobs/requeue';
import { markSubmissionAsInternalError, processSubmission } from './jobs/submission';
import { TestJobData, processTest } from './jobs/test';
import { flushBackground, runInBackground } from './lib/background';
import { cleanupOldContainers } from './lib/execution/docker';
import { executionBackend } from './lib/execution/runner';
import { BackendUnavailableError } from './lib/execution/types';
import { startHeartbeat } from './lib/monitoring/heartbeat';
import { withMetric } from './lib/monitoring/metrics';
import { connection } from './queue';

// --- Types ---
type SubmissionJobData = {
  submissionId: number;
  // 再判定のジョブには実行枠がない
  userId?: string;
  slotId?: string;
};

type BoardUpdateJobData = {
  boardId: number;
  recalculate?: boolean;
};

function releaseSubmissionSlot(job: Job<SubmissionJobData>) {
  const { userId, slotId } = job.data;
  if (!userId || !slotId) return;

  runInBackground(
    `release execution slot ${slotId}`,
    connection.zrem(getExecutionSlotKey('submission', userId), slotId)
  );
}

/**
 * 同時に実行する数。Docker で実行するときは、1 件あたり最大 512MB のメモリを使うことに注意する
 */
function getConcurrency(name: string) {
  const value = process.env[name];
  if (!value) return 1;
  const concurrency = Number(value);
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`${name} must be a positive integer: ${value}`);
  }
  return concurrency;
}

// 実行先のサービスに接続できないときに、提出の判定を止めておく時間
const UNAVAILABLE_WAIT_MS = 30 * 1000;
const PERIODIC_TASK_INTERVAL_MS = 60 * 1000;
// 終了の指示を受けてから、実行中の判定を待つ時間。最長の判定 (120 秒) に余裕を加えた値。
// docker-compose.yml の stop_grace_period はこれより長くする
const SHUTDOWN_TIMEOUT_MS = 150 * 1000;
// worker が強制終了して止まった判定を、やり直す回数。使い切ると IE になる
const MAX_STALLED_COUNT = 3;

// --- Main Startup ---

async function main() {
  const submissionConcurrency = getConcurrency('SUBMISSION_CONCURRENCY');
  const testConcurrency = getConcurrency('TEST_CONCURRENCY');

  const cleanUp = () => {
    if (executionBackend !== 'docker') return;
    runInBackground('clean up old containers', cleanupOldContainers());
  };
  cleanUp();

  // --- Workers ---

  const submissionWorker = new Worker<SubmissionJobData>(
    'submission',
    async (job: Job<SubmissionJobData>) => {
      console.log(`Processing submission ${job.data.submissionId}`);
      const { submissionId } = job.data;
      try {
        await withMetric(job, { kind: 'SUBMISSION', submissionId }, () =>
          processSubmission(submissionId)
        );
      } catch (err) {
        if (!(err instanceof BackendUnavailableError)) throw err;
        // 参加者の失敗でも IE でもないため、試行回数を減らさずに待ち、復旧したら続きから判定する
        console.error(`Submission ${submissionId} is waiting for the backend:`, err.message);
        await submissionWorker.rateLimit(UNAVAILABLE_WAIT_MS);
        throw Worker.RateLimitError();
      }
    },
    {
      connection,
      concurrency: submissionConcurrency,
      maxStalledCount: MAX_STALLED_COUNT,
      // rateLimit() は limiter を設定したときだけ効く。普段は制限にならない大きな値にする
      limiter: { max: 1000, duration: 1000 },
    }
  );

  const testWorker = new Worker<TestJobData>(
    'test',
    async (job: Job<TestJobData>) => {
      console.log(`Processing test code for language ${job.data.languageId}`);
      if (job.name === 'runTest') {
        return await withMetric(job, { kind: 'TEST', languageId: job.data.languageId }, () =>
          processTest(job.data)
        );
      }
    },
    { connection, concurrency: testConcurrency, maxStalledCount: MAX_STALLED_COUNT }
  );

  const boardUpdateWorker = new Worker<BoardUpdateJobData>(
    'board-update',
    async (job: Job<BoardUpdateJobData>) => {
      console.log(`Syncing board ${job.data.boardId}...`);
      await syncBoardWithSubmissions(job.data.boardId, {
        recalculate: job.data.recalculate,
      });
    },
    { connection, concurrency: 1, maxStalledCount: MAX_STALLED_COUNT }
  );

  // --- Events ---

  submissionWorker.on('completed', (job) => {
    console.log(`Submission job ${job.id} completed!`);
    releaseSubmissionSlot(job);
  });

  testWorker.on('completed', (job) => {
    console.log(`Test job ${job.id} completed!`);
  });

  boardUpdateWorker.on('completed', (job) => {
    console.log(`Board update job ${job.id} completed!`);
  });

  submissionWorker.on('failed', (job, err) => {
    console.error(`Submission job ${job?.id} failed with ${err.message}`);
    // 再試行が残っている間は枠を保持する。finishedOn は再試行せずに失敗が確定したときだけ設定される
    // (再試行の使い切りに加えて、UnrecoverableError や discard() の場合も含む)
    if (job?.finishedOn) {
      releaseSubmissionSlot(job);
      runInBackground(
        `mark submission ${job.data.submissionId} as IE`,
        markSubmissionAsInternalError(job.data.submissionId)
      );
    }
  });

  testWorker.on('failed', (job, err) => {
    console.error(`Test job ${job?.id} failed with ${err.message}`);
  });

  boardUpdateWorker.on('failed', (job, err) => {
    console.error(`Board update job ${job?.id} failed with ${err.message}`);
  });

  const timer = setInterval(() => {
    runInBackground('requeue missing submissions', requeueMissingSubmissions());
    cleanUp();
  }, PERIODIC_TASK_INTERVAL_MS);

  startHeartbeat();

  // --- Shutdown ---

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}. Waiting for running jobs...`);
    clearInterval(timer);

    // 間に合わなかったジョブは、ロックが切れた後にほかの worker がやり直す
    setTimeout(() => {
      console.error('Running jobs did not finish in time. Exiting.');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();

    // 新しいジョブを受け取らず、実行中のジョブの完了を待つ。盤面の更新は判定の後に登録されるため最後に閉じる
    await Promise.all([submissionWorker.close(), testWorker.close()]);
    await flushBackground();
    await boardUpdateWorker.close();
    await flushBackground();
    await prisma.$disconnect();
    console.log('Worker stopped.');
    process.exit(0);
  };
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      shutdown(signal).catch((err) => {
        console.error('Failed to shut down:', err);
        process.exit(1);
      });
    });
  }

  console.log(
    `Worker started (backend: ${executionBackend}, submission: ${submissionConcurrency}, test: ${testConcurrency}, board-update: 1)...`
  );
}

main().catch((err) => {
  console.error('Failed to start worker:', err);
  process.exit(1);
});
