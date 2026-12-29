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

type Role = 'ADMIN' | 'TESTER' | null;

/** 元のコンテストと、空の先のコンテストを作る */
async function createScene() {
  const source = await createContestFixture({ period: 'over' });
  const target = await prisma.contest.create({
    data: { name: 'target', startAt: new Date(), endAt: new Date(), isPublic: false },
  });
  const createStaff = async (sourceRole: Role, targetRole: Role) => {
    const user = await createUser(`${sourceRole}-${targetRole}`);
    for (const [contestId, role] of [
      [source.contest.id, sourceRole],
      [target.id, targetRole],
    ] as const) {
      if (role) await prisma.contestStaff.create({ data: { contestId, userId: user.id, role } });
    }
    return user;
  };
  return { ...source, target, createStaff };
}

const teamsOf = async (contestId: number) => {
  const teams = await prisma.team.findMany({
    where: { contestId },
    orderBy: { id: 'asc' },
    include: { members: { include: { user: true }, orderBy: { user: { name: 'asc' } } } },
  });
  return teams.map(({ name, color, members }) => ({
    name,
    color,
    users: members.map(({ user }) => user.name),
  }));
};

test('元と先の両方を管理する人だけが複製できる', async () => {
  const { target, problem, red, createStaff } = await createScene();
  const problems = { ids: [problem.id], contestId: target.id };
  const teams = { ids: [red.team.id], contestId: target.id };

  for (const [user, options, code] of [
    [null, {}, 'UNAUTHORIZED'],
    [red.user, {}, 'FORBIDDEN'],
    [await createStaff('ADMIN', null), {}, 'NOT_FOUND'],
    [await createStaff(null, 'ADMIN'), {}, 'FORBIDDEN'],
    [await createStaff('ADMIN', 'TESTER'), {}, 'FORBIDDEN'],
    [await createStaff('TESTER', 'ADMIN'), {}, 'FORBIDDEN'],
    [await createStaff('ADMIN', 'ADMIN'), { isApiToken: true }, 'FORBIDDEN'],
  ] as const) {
    const caller = callerFor(user, options);
    await expect(caller.adminCopyProblems(problems)).rejects.toMatchObject({ code });
    await expect(caller.adminCopyTeams(teams)).rejects.toMatchObject({ code });
  }
  expect(await prisma.problem.count({ where: { contestId: target.id } })).toBe(0);
  expect(await prisma.team.count({ where: { contestId: target.id } })).toBe(0);
  expect(await prisma.adminLog.count()).toBe(0);

  const admin = callerFor(await createStaff('ADMIN', 'ADMIN'));
  await admin.adminCopyProblems(problems);
  await admin.adminCopyTeams(teams);
  await callerFor(await createUser('root', [], true)).adminCopyProblems(problems);
  // 操作は、先のコンテストの記録に残す
  expect((await prisma.adminLog.findMany()).map((log) => log.contestId)).toEqual(
    Array(3).fill(target.id)
  );
});

test('問題を、判定の設定、言語、すべてのテストケースと一緒に複製する', async () => {
  const { target, problem, python, red, createStaff } = await createScene();
  await prisma.problem.update({
    where: { id: problem.id },
    data: {
      checkerType: 'CUSTOM',
      checkerScript: 'check',
      checkerConfig: { a: 1 },
      checkerLanguageId: python.id,
      aggregatorName: 'other',
      aggregatorScript: 'aggregate',
      aggregatorConfig: { b: [2] },
      aggregatorLanguageId: python.id,
    },
  });
  await prisma.testCase.update({
    where: { id: problem.testCases[1].id },
    data: { input: Buffer.from([0, 255]), checkerScript: 'case', checkerLanguageId: python.id },
  });
  await callerFor(red.user).submitCode({
    code: '1',
    languageId: python.id,
    problemId: problem.id,
  });

  const read = async (contestId: number) => {
    const rows = await prisma.problem.findMany({
      where: { contestId },
      include: {
        acceptedLanguages: true,
        testCases: { orderBy: { id: 'asc' } },
        _count: { select: { submissions: true } },
      },
    });
    return rows.map(({ id: _id, contestId: _contestId, _count, testCases, ...row }) => ({
      submissions: _count.submissions,
      ...row,
      testCases: testCases.map(({ id: _caseId, problemId: _problemId, ...rest }) => rest),
    }));
  };
  const before = await read(problem.contestId);
  const admin = callerFor(await createStaff('ADMIN', 'ADMIN'));
  await admin.adminCopyProblems({ ids: [problem.id], contestId: target.id });
  expect(await read(target.id)).toEqual([{ ...before[0], submissions: 0 }]);
  expect(await read(problem.contestId)).toEqual(before);

  // 1 つでも見つからなければ、何も複製しない
  await expect(
    admin.adminCopyProblems({ ids: [problem.id, 999_999], contestId: target.id })
  ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  expect(await read(target.id)).toHaveLength(1);
});

test('チームをメンバーと一緒に複製し、先でチームに入れない人は外して伝える', async () => {
  const { contest, target, red, blue, createStaff } = await createScene();
  const mate = await createUser('mate', [red.team.id]);
  await createUser('root', [blue.team.id], true);
  await prisma.contestStaff.create({
    data: { contestId: target.id, userId: mate.id, role: 'TESTER', revokedAt: new Date() },
  });
  const before = await teamsOf(contest.id);

  const admin = callerFor(await createStaff('ADMIN', 'ADMIN'));
  const input = { ids: [red.team.id, blue.team.id], contestId: target.id };
  const { count, skipped } = await admin.adminCopyTeams(input);
  expect(count).toBe(2);
  expect(skipped).toEqual([
    expect.stringMatching(/^mate .*スタッフ/),
    expect.stringMatching(/^root .*管理者/),
  ]);
  const copied = [
    { name: red.team.name, color: red.team.color, users: ['red'] },
    { name: blue.team.name, color: blue.team.color, users: ['blue'] },
  ];
  expect(await teamsOf(target.id)).toEqual(copied);
  expect(await teamsOf(contest.id)).toEqual(before);

  // もう一度複製すると、メンバーはすでに先のチームにいるため、空のチームになる
  expect((await admin.adminCopyTeams(input)).skipped).toHaveLength(4);
  expect(await teamsOf(target.id)).toEqual([
    ...copied,
    ...copied.map((team) => ({ ...team, users: [] })),
  ]);
});

test('複製先に選べるコンテストが分かる', async () => {
  const { contest, target, createStaff } = await createScene();
  const contests = await callerFor(await createStaff('TESTER', 'ADMIN')).adminGetContests();
  expect(contests.map(({ id, canManage }) => [id, canManage])).toEqual([
    [contest.id, false],
    [target.id, true],
  ]);
});
