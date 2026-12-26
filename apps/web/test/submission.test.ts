import { afterAll, beforeEach, expect, test } from 'vitest';

import { prisma } from '@esolang-battle/db';

import {
  createContestFixture,
  createUser,
  resetDatabase,
} from '../../../packages/db/test/fixtures';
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

test.each([{ period: 'before' as const }, { isPublic: false }])(
  '開始前と非公開のコンテストには、管理者だけが提出できる: %o',
  async (options) => {
    const { python, problem, red } = await createContestFixture(options);
    const input = { code: '1', languageId: python.id, problemId: problem.id };
    await expect(callerFor(red.user).submitCode(input)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(await prisma.submission.count()).toBe(0);

    await callerFor(await createUser('admin', [], true)).submitCode(input);
  }
);

test('問題で使えない言語では提出できない', async () => {
  const { python, other, problem, red } = await createContestFixture();
  const submitWith = (languageId: number) =>
    callerFor(red.user).submitCode({ code: '1', languageId, problemId: problem.id });
  await expect(submitWith(other.id)).rejects.toMatchObject({ code: 'BAD_REQUEST' });

  // 言語を指定していない問題では、登録されているすべての言語を使える
  await prisma.problem.update({
    where: { id: problem.id },
    data: { acceptedLanguages: { set: [] } },
  });
  await expect(submitWith(python.id + other.id)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  await submitWith(other.id);
});

test('終了後の提出は受け付け、時間外として返す', async () => {
  const { python, problem, red } = await createContestFixture({ period: 'over' });
  const result = await callerFor(red.user).submitCode({
    code: '1',
    languageId: python.id,
    problemId: problem.id,
  });
  expect(result.inTime).toBe(false);
});

test('チームに所属していなくても提出でき、開催中は自分の提出だけが見える', async () => {
  const { contest, python, problem, red } = await createContestFixture();
  const input = { code: '1', languageId: python.id, problemId: problem.id };
  const guest = await createUser('guest');
  const guestSubmission = await callerFor(guest).submitCode(input);
  const redSubmission = await callerFor(red.user).submitCode(input);

  const list = async (user: typeof guest | typeof red.user, filter = {}) => {
    const { items } = await callerFor(user).getSubmissions({ contestId: contest.id, ...filter });
    return items.map(({ id }) => id);
  };
  expect(await list(guest)).toEqual([guestSubmission.id]);
  expect(await list(guest, { teamId: red.team.id })).toEqual([guestSubmission.id]);
  expect(await list(guest, { userId: red.user.id })).toEqual([guestSubmission.id]);
  expect(await list(red.user)).toEqual([redSubmission.id]);
  expect(await list(red.user, { userId: guest.id })).toEqual([redSubmission.id]);
});

test('サンプル以外のケースは、開催中は管理者にだけ中身を見せる', async () => {
  const { contest, python, problem, red } = await createContestFixture();
  const submission = await prisma.submission.create({
    data: {
      code: Buffer.from('1'),
      codeLength: 1,
      submittedAt: new Date(),
      status: 'WA',
      userId: red.user.id,
      languageId: python.id,
      problemId: problem.id,
      executions: {
        create: problem.testCases.map((testCase) => ({
          testcaseId: testCase.id,
          status: 'WA',
          stdout: Buffer.from(`out-${Buffer.from(testCase.input)}`),
          stderr: Buffer.from(`err-${Buffer.from(testCase.input)}`),
          message: `Expected [${Buffer.from(testCase.output)}]`,
          executionTime: 12,
          executedAt: new Date(),
        })),
      },
    },
  });
  const detailFor = async (user: typeof red.user) => {
    const detail = await callerFor(user).getSubmissionDetail({ submissionId: submission.id });
    return detail?.executions ?? [];
  };

  const [sample, hidden] = await detailFor(red.user);
  expect(sample).toMatchObject({
    isHidden: false,
    stdout: 'out-sample',
    testcase: { input: 'sample' },
  });
  expect(hidden).toMatchObject({ isHidden: true, status: 'WA', executionTime: 12 });
  expect(JSON.stringify(hidden)).not.toMatch(/out-|err-|Expected|"hidden"/);

  const admin = await createUser('admin', [], true);
  expect((await detailFor(admin))[1]).toMatchObject({ isHidden: false, stdout: 'out-hidden' });

  await prisma.contest.update({
    where: { id: contest.id },
    data: { endAt: new Date(Date.now() - 1000) },
  });
  expect((await detailFor(red.user))[1]).toMatchObject({
    isHidden: false,
    message: 'Expected [hidden]',
    testcase: { input: 'hidden', output: 'hidden' },
  });
});
