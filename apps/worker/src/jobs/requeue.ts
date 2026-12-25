import { prisma } from '@esolang-battle/db';

import { submissionQueue } from '../queue';

const CHECK_INTERVAL_MS = 60 * 1000;
// 提出の保存からキューへの登録までの間にある提出を対象にしない
const MIN_AGE_MS = 2 * 60 * 1000;
// 過去のコンテストに残っている提出を勝手に再判定して、結果を変えないようにする
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

// 前回の確認でもキューになかった提出
let previouslyMissing = new Set<number>();

/**
 * 判定待ち (WJ) なのにキューにない提出を登録し直す
 *
 * キューへの登録に失敗したときや、Redis のデータが消えたときに、提出が WJ のまま残るのを防ぐ。
 * ジョブの状態が変わる瞬間は一覧から漏れることがあるため、2 回続けてなかった提出だけを対象にする
 */
export async function requeueMissingSubmissions() {
  const now = Date.now();
  const pending = await prisma.submission.findMany({
    where: {
      status: 'WJ',
      submittedAt: { gte: new Date(now - MAX_AGE_MS), lte: new Date(now - MIN_AGE_MS) },
    },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  if (pending.length === 0) {
    previouslyMissing.clear();
    return;
  }

  const jobs = await submissionQueue.getJobs([
    'active',
    'waiting',
    'delayed',
    'prioritized',
    'paused',
  ]);
  const queuedIds = new Set(jobs.map((job) => job?.data.submissionId));
  const missing = pending.map((s) => s.id).filter((id) => !queuedIds.has(id));

  for (const submissionId of missing) {
    if (!previouslyMissing.has(submissionId)) continue;
    console.warn(`[Requeue] Submission ${submissionId} is WJ but not in the queue. Requeueing.`);
    await submissionQueue.add(
      'evaluate',
      { submissionId },
      // 複数のワーカーが同時に登録しても 1 つになるように、ID を固定する。
      // 失敗したジョブが残ると同じ ID で登録できないため、失敗時も削除する
      { jobId: `requeue-${submissionId}`, removeOnComplete: true, removeOnFail: true }
    );
  }
  previouslyMissing = new Set(missing);
}

export function startRequeueTimer() {
  setInterval(() => {
    requeueMissingSubmissions().catch((err) =>
      console.error('Failed to requeue missing submissions:', err)
    );
  }, CHECK_INTERVAL_MS);
}
