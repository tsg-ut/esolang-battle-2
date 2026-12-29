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

test.each([
  { options: { period: 'before' as const }, viewer: 'red' as const },
  { options: { period: 'before' as const, isPublic: false }, viewer: 'red' as const },
  { options: { isPublic: false }, viewer: 'guest' as const },
])(
  '開始前のコンテストと、メンバーでない限定公開のコンテストには、管理者だけが提出できる: %o',
  async ({ options, viewer }) => {
    const { python, problem, red } = await createContestFixture(options);
    const user = viewer === 'red' ? red.user : await createUser('guest');
    const input = { code: '1', languageId: python.id, problemId: problem.id };
    await expect(callerFor(user).submitCode(input)).rejects.toMatchObject({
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
  // 見られない提出を選んでも、代わりに自分の提出を返さない
  expect(await list(guest, { teamId: red.team.id })).toEqual([]);
  expect(await list(guest, { userId: red.user.id })).toEqual([]);
  expect(await list(red.user)).toEqual([redSubmission.id]);
  expect(await list(red.user, { userId: guest.id })).toEqual([]);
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

test('提出したときのチームを記録し、所属を変えても、見られる提出と順位表を変えない', async () => {
  const { contest, python, problem, red, blue } = await createContestFixture();
  const input = { code: '1', languageId: python.id, problemId: problem.id };
  const { id } = await callerFor(red.user).submitCode(input);
  const submission = await prisma.submission.update({
    where: { id },
    data: { status: 'AC', score: 7 },
  });
  expect(submission.teamId).toBe(red.team.id);

  const guest = await createUser('guest');
  const guestSubmission = await callerFor(guest).submitCode(input);
  await prisma.submission.update({
    where: { id: guestSubmission.id },
    data: { status: 'AC', score: 1 },
  });

  const contestId = contest.id;
  const setTeam = (userId: string, teamId: number) =>
    prisma.user.update({
      where: { id: userId },
      data: { teams: { set: [{ id: teamId }] } },
      include: { teams: true },
    });
  const redMember = await createUser('red-member', [red.team.id]);
  const moved = await setTeam(red.user.id, blue.team.id);
  await setTeam(guest.id, blue.team.id);

  const { teamStandings, userStandings } = await callerFor(moved).getStandings({ contestId });
  // 開催中に加わった人の、それまでの提出は数えない
  expect(teamStandings.map((t) => [t.teamId, t.solvedCount, t.totalScore, t.rank])).toEqual([
    [red.team.id, 1, 7, 1],
    [blue.team.id, 0, 0, 2],
  ]);
  expect(userStandings.find((u) => u.userId === red.user.id)).toMatchObject({ totalScore: 7 });
  expect(userStandings.find((u) => u.userId === guest.id)).toMatchObject({ solvedCount: 0 });

  const visibleTo = async (user: typeof moved) => {
    const { items } = await callerFor(user).getSubmissions({ contestId });
    return items.map((item) => item.id);
  };
  expect(await visibleTo(moved)).toEqual([id]); // 自分の提出
  expect(await visibleTo(blue.user)).toEqual([]);
  expect(await visibleTo(redMember)).toEqual([id]);

  // 所属を外しても、チームとして提出した人は順位表に残る
  await prisma.user.update({ where: { id: red.user.id }, data: { teams: { set: [] } } });
  const { userStandings: after } = await callerFor(redMember).getStandings({ contestId });
  expect(after.find((u) => u.userId === red.user.id)).toMatchObject({
    teamName: 'red',
    totalScore: 7,
  });
});

test('チームを書かない前の版の提出にも、受け付けたときのチームを記録する', async () => {
  const { contest, python, problem, red } = await createContestFixture();
  const second = await prisma.team.create({ data: { color: '#0f0', contestId: contest.id } });
  const insert = async (userId: string) => {
    const [{ teamId }] = await prisma.$queryRaw<{ teamId: number | null }[]>`
      INSERT INTO "Submission" (code, "codeLength", "submittedAt", "userId", "languageId", "problemId")
      VALUES ('', 0, now(), ${userId}, ${python.id}, ${problem.id}) RETURNING "teamId"`;
    return teamId;
  };
  expect(await insert(red.user.id)).toBe(red.team.id);
  expect(await insert((await createUser('guest')).id)).toBeNull();
  const both = await createUser('both', [red.team.id, second.id]);
  expect(await insert(both.id)).toBeNull();
});
