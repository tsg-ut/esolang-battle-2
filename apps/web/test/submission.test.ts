import { afterAll, beforeEach, expect, test } from 'vitest';

import { prisma } from '@esolang-battle/db';

import { createContestFixture, resetDatabase } from '../../../packages/db/test/fixtures';
import { connection, submissionQueue, testQueue, testQueueEvents } from '../src/server/queue';
import { callerFor } from './caller';

beforeEach(async () => {
  await connection.flushdb();
  await resetDatabase();
});

afterAll(async () => {
  await Promise.all([submissionQueue.close(), testQueue.close(), testQueueEvents.close()]);
  connection.disconnect();
});

test('提出を保存し、判定のキューに登録する', async () => {
  const { python, problem, red } = await createContestFixture();
  const result = await callerFor(red.user).submitCode({
    code: 'print(1)',
    languageId: python.id,
    problemId: problem.id,
  });

  expect(result.inTime).toBe(true);
  expect(await prisma.submission.findUnique({ where: { id: result.id } })).toMatchObject({
    status: 'WJ',
    userId: red.user.id,
  });
  const jobs = await submissionQueue.getJobs(['waiting']);
  expect(jobs.map((job) => job.data.submissionId)).toEqual([result.id]);
});

test('1 人が同時に提出できるのは 1 件まで', async () => {
  const { python, problem, red, blue } = await createContestFixture();
  const input = { code: 'print(1)', languageId: python.id, problemId: problem.id };
  await callerFor(red.user).submitCode(input);
  await expect(callerFor(red.user).submitCode(input)).rejects.toMatchObject({
    code: 'TOO_MANY_REQUESTS',
  });
  await callerFor(blue.user).submitCode(input);
});

test('開始前は提出できない', async () => {
  const { python, problem, red } = await createContestFixture({ period: 'before' });
  await expect(
    callerFor(red.user).submitCode({ code: '1', languageId: python.id, problemId: problem.id })
  ).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|NOT_FOUND/) });
  expect(await prisma.submission.count()).toBe(0);
});
