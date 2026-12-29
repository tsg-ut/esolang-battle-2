import { Job } from 'bullmq';

import { prisma } from '@esolang-battle/db';

import { runInBackground } from '../background';

type MetricTarget =
  | { kind: 'SUBMISSION'; submissionId: number }
  | { kind: 'TEST'; languageId: number };

/**
 * ジョブを実行し、待ち時間と実行時間を記録する。
 * 誰が何を実行したかは残さない。記録に失敗しても、判定とコードテストの結果には影響させない
 */
export async function withMetric<T extends { timedOut: boolean }>(
  job: Job,
  target: MetricTarget,
  run: () => Promise<T>
): Promise<T> {
  const startedAt = new Date();
  // 記録の完了を待つと、その分だけ結果が遅れるため待たない
  const record = (timedOut: boolean, failed: boolean) => {
    const timing = {
      queuedAt: new Date(job.timestamp),
      startedAt,
      finishedAt: new Date(),
      timedOut,
      failed,
    };
    runInBackground(`record the metric of job ${job.id}`, saveMetric(target, timing));
  };

  try {
    const result = await run();
    record(result.timedOut, false);
    return result;
  } catch (err) {
    record(false, true);
    throw err;
  }
}

async function saveMetric(
  target: MetricTarget,
  timing: {
    queuedAt: Date;
    startedAt: Date;
    finishedAt: Date;
    timedOut: boolean;
    failed: boolean;
  }
) {
  if (target.kind === 'TEST') {
    await prisma.executionMetric.create({ data: { ...target, ...timing } });
    return;
  }

  const submission = await prisma.submission.findUnique({
    where: { id: target.submissionId },
    select: { languageId: true },
  });
  // 判定中に削除された提出は記録しない
  if (!submission) return;
  await prisma.executionMetric.create({
    data: { ...target, languageId: submission.languageId, ...timing },
  });
}
