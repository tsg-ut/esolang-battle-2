import { Job, Worker } from 'bullmq';
import 'dotenv/config';

import { getExecutionSlotKey } from '@esolang-battle/common';

import { syncBoardWithSubmissions } from './jobs/board';
import { startRequeueTimer } from './jobs/requeue';
import { markSubmissionAsInternalError, processSubmission } from './jobs/submission';
import { TestJobData, processTest } from './jobs/test';
import { cleanupOldContainers } from './lib/docker';
import { withMetric } from './lib/metrics';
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

  connection
    .zrem(getExecutionSlotKey('submission', userId), slotId)
    .catch((err) => console.error(`Failed to release execution slot ${slotId}:`, err));
}

/**
 * 同時に実行する数。増やすときは、1 件あたり最大 512MB のメモリを使うことに注意する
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

// --- Main Startup ---

async function main() {
  const submissionConcurrency = getConcurrency('SUBMISSION_CONCURRENCY');
  const testConcurrency = getConcurrency('TEST_CONCURRENCY');

  console.log('Cleaning up old containers...');
  await cleanupOldContainers();

  // --- Workers ---

  const submissionWorker = new Worker<SubmissionJobData>(
    'submission',
    async (job: Job<SubmissionJobData>) => {
      console.log(`Processing submission ${job.data.submissionId}`);
      const { submissionId } = job.data;
      await withMetric(job, { kind: 'SUBMISSION', submissionId }, () =>
        processSubmission(submissionId)
      );
    },
    { connection, concurrency: submissionConcurrency }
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
    { connection, concurrency: testConcurrency }
  );

  const boardUpdateWorker = new Worker<BoardUpdateJobData>(
    'board-update',
    async (job: Job<BoardUpdateJobData>) => {
      console.log(`Syncing board ${job.data.boardId}...`);
      await syncBoardWithSubmissions(job.data.boardId, {
        recalculate: job.data.recalculate,
      });
    },
    { connection, concurrency: 1 }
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
      markSubmissionAsInternalError(job.data.submissionId).catch((err) =>
        console.error(`Failed to mark submission ${job.data.submissionId} as IE:`, err)
      );
    }
  });

  testWorker.on('failed', (job, err) => {
    console.error(`Test job ${job?.id} failed with ${err.message}`);
  });

  boardUpdateWorker.on('failed', (job, err) => {
    console.error(`Board update job ${job?.id} failed with ${err.message}`);
  });

  startRequeueTimer();

  console.log(
    `Worker started (submission: ${submissionConcurrency}, test: ${testConcurrency}, board-update: 1)...`
  );
}

main().catch((err) => {
  console.error('Failed to start worker:', err);
  process.exit(1);
});
