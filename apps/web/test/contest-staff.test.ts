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

type Options = Parameters<typeof createContestFixture>[0];

/** Root が Contest Admin を任命したコンテスト */
async function createScene(options?: Options) {
  const fixture = await createContestFixture(options);
  const contestId = fixture.contest.id;
  const root = await createUser('root', [], true);
  const admin = await createUser('admin');
  await callerFor(root).adminAppointContestStaff({ contestId, userId: admin.id, role: 'ADMIN' });
  return { ...fixture, contestId, root, admin };
}

test('Contest Admin は Tester だけを任命し、外せる', async () => {
  const { contestId, root, admin } = await createScene();
  const [tester, second] = [await createUser('tester'), await createUser('second')];
  const caller = callerFor(admin);
  const target = { contestId, userId: tester.id };
  const forbidden = { code: 'FORBIDDEN' };

  await caller.adminAppointContestStaff({ ...target, role: 'TESTER' });
  await expect(caller.adminAppointContestStaff({ ...target, role: 'ADMIN' })).rejects.toMatchObject(
    forbidden
  );
  // ほかの Contest Admin と自分は、降格も解任もできない
  await callerFor(root).adminAppointContestStaff({ contestId, userId: second.id, role: 'ADMIN' });
  for (const userId of [second.id, admin.id]) {
    await expect(
      caller.adminAppointContestStaff({ contestId, userId, role: 'TESTER' })
    ).rejects.toMatchObject(forbidden);
    await expect(caller.adminRevokeContestStaff({ contestId, userId })).rejects.toMatchObject(
      forbidden
    );
  }

  await caller.adminRevokeContestStaff(target);
  await callerFor(root).adminRevokeContestStaff({ contestId, userId: second.id });
  const staff = await caller.adminGetContestStaff({ contestId });
  expect(staff.map((row) => [row.user.name, row.role, row.revokedAt !== null])).toEqual([
    ['admin', 'ADMIN', false],
    ['second', 'ADMIN', true],
    ['tester', 'TESTER', true],
  ]);
  // 外した後は、ログインし直さなくてもすぐに使えない
  await expect(callerFor(tester).adminGetContest({ id: contestId })).rejects.toMatchObject(
    forbidden
  );
  // 一度外した Contest Admin も、Tester には戻せる
  await caller.adminAppointContestStaff({ contestId, userId: second.id, role: 'TESTER' });
});

test('スタッフとチームのメンバーは、どちらを先にしても兼ねられない', async () => {
  const { contestId, root, admin, red } = await createScene();
  const caller = callerFor(admin);
  const refused = { code: 'BAD_REQUEST' };
  const setRed = (userIds: string[]) =>
    caller.adminUpsertTeam({ id: red.team.id, contestId, color: red.team.color, userIds });

  await expect(
    caller.adminAppointContestStaff({ contestId, userId: red.user.id, role: 'TESTER' })
  ).rejects.toMatchObject(refused);

  const tester = await createUser('tester');
  const target = { contestId, userId: tester.id };
  await caller.adminAppointContestStaff({ ...target, role: 'TESTER' });
  await expect(setRed([red.user.id, tester.id])).rejects.toMatchObject(refused);
  await expect(
    callerFor(root).adminUpdateUserTeam({ userId: tester.id, teamIds: [red.team.id] })
  ).rejects.toMatchObject(refused);
  // 外した後も入れない。Root が任命の記録を消すと入れる
  await caller.adminRevokeContestStaff(target);
  await expect(setRed([red.user.id, tester.id])).rejects.toMatchObject(refused);
  await callerFor(root).adminDeleteContestStaff(target);
  await setRed([red.user.id, tester.id]);
  expect(await prisma.user.count({ where: { teams: { some: { id: red.team.id } } } })).toBe(2);

  // ほかのコンテストには参加できる
  const other = await createContestFixture();
  await callerFor(root).adminUpdateUserTeam({ userId: admin.id, teamIds: [other.red.team.id] });
});

test('全体の管理者は、終了していないコンテストの参加者を兼ねられない', async () => {
  const { contestId, root, red } = await createScene();
  const caller = callerFor(root);
  const refused = { code: 'BAD_REQUEST' };
  await expect(
    caller.adminUpsertTeam({
      id: red.team.id,
      contestId,
      color: red.team.color,
      userIds: [red.user.id, root.id],
    })
  ).rejects.toMatchObject(refused);
  await expect(caller.adminUpdateUser({ id: red.user.id, isAdmin: true })).rejects.toMatchObject(
    refused
  );

  await prisma.contest.update({ where: { id: contestId }, data: { endAt: new Date(0) } });
  await caller.adminUpdateUser({ id: red.user.id, isAdmin: true });
});

test('任命、チームへの追加、Root への変更が同時でも、1 つだけが成功する', async () => {
  const { contestId, root, admin, red } = await createScene();
  const asRoot = callerFor(root);
  const asAdmin = callerFor(admin);
  const appoint = (userId: string) =>
    asAdmin.adminAppointContestStaff({ contestId, userId, role: 'TESTER' });
  const joinByTeam = (userId: string) =>
    asAdmin.adminUpsertTeam({
      id: red.team.id,
      contestId,
      color: red.team.color,
      userIds: [red.user.id, userId],
    });
  const joinByUser = (userId: string) =>
    asRoot.adminUpdateUserTeam({ userId, teamIds: [red.team.id] });
  const promote = (userId: string) => asRoot.adminUpdateUser({ id: userId, isAdmin: true });

  const pairs = [
    [appoint, joinByTeam],
    [appoint, joinByUser],
    [promote, joinByUser],
    [promote, joinByTeam],
  ];
  for (let i = 0; i < 20; i++) {
    const user = await createUser(`user-${i}`);
    const results = await Promise.allSettled(pairs[i % 4].map((run) => run(user.id)));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  }
});

test('Contest Admin は、複数のコンテストのものを 1 回で操作できない', async () => {
  const { root, admin, red } = await createScene();
  const other = await createContestFixture();
  await callerFor(root).adminAppointContestStaff({
    contestId: other.contest.id,
    userId: admin.id,
    role: 'ADMIN',
  });
  const ids = [red.team.id, other.red.team.id];
  await expect(callerFor(admin).adminDeleteTeams({ ids })).rejects.toMatchObject({
    code: 'BAD_REQUEST',
  });
  await callerFor(root).adminDeleteTeams({ ids });
});

test('1 人は同じコンテストの 1 つのチームにだけ入れ、同じ色のチームは作れない', async () => {
  const { contestId, root, admin, red, blue } = await createScene();
  const caller = callerFor(admin);
  const refused = { code: 'BAD_REQUEST' };
  await expect(
    caller.adminUpsertTeam({
      id: red.team.id,
      contestId,
      color: red.team.color,
      userIds: [red.user.id, blue.user.id],
    })
  ).rejects.toMatchObject(refused);
  await expect(
    callerFor(root).adminUpdateUserTeam({
      userId: red.user.id,
      teamIds: [red.team.id, blue.team.id],
    })
  ).rejects.toMatchObject(refused);
  // 移動は 1 回でできる
  await callerFor(root).adminUpdateUserTeam({ userId: red.user.id, teamIds: [blue.team.id] });

  await expect(
    caller.adminUpsertTeam({ id: null, contestId, color: '#FF0000' })
  ).rejects.toMatchObject(refused);
  await caller.adminUpsertTeam({ id: null, contestId, color: '#00ff00' });
});

test('提出があるチームは削除できず、理由を返す', async () => {
  const { admin, red, python, problem } = await createScene();
  await callerFor(red.user).submitCode({
    code: '1',
    languageId: python.id,
    problemId: problem.id,
  });
  await expect(callerFor(admin).adminDeleteTeam({ id: red.team.id })).rejects.toMatchObject({
    code: 'BAD_REQUEST',
    message: expect.stringContaining('残っている'),
  });
});

test('開催中の短縮と、公開をやめることは、Root だけができる', async () => {
  const { contest, root, admin } = await createScene();
  const { id, name, startAt, endAt, scoreOrder } = contest;
  const settings = { id, name, startAt, endAt, visibility: 'PUBLIC' as const, scoreOrder };
  const shorter = { ...settings, endAt: new Date(endAt.getTime() - 60_000) };
  const forbidden = { code: 'FORBIDDEN' };
  await expect(callerFor(admin).adminUpdateContest(shorter)).rejects.toMatchObject(forbidden);
  await expect(
    callerFor(admin).adminUpdateContest({ ...settings, visibility: 'LIMITED' })
  ).rejects.toMatchObject(forbidden);
  expect(await prisma.contest.findUnique({ where: { id } })).toEqual(contest);

  await callerFor(admin).adminUpdateContest({ ...settings, name: 'renamed' });
  await callerFor(root).adminUpdateContest(shorter);
});

test('盤面の状態の編集は Root だけができ、別のコンテストのチームは設定できない', async () => {
  const { contestId, root, admin, board, red } = await createScene();
  const input = { id: board.id, contestId, type: board.type, config: board.config as object };
  const state = { '0_0': { ownerTeamIds: [red.team.id], submissionIds: [], score: null } };

  await expect(callerFor(admin).adminUpsertBoard({ ...input, state })).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  await callerFor(root).adminUpsertBoard({ ...input, state });
  // 今の状態をそのまま送るか省略すれば、設定を変えられる
  await callerFor(admin).adminUpsertBoard({ ...input, state });
  await callerFor(admin).adminUpsertBoard(input);
  expect((await prisma.board.findUniqueOrThrow({ where: { id: board.id } })).state).toEqual(state);

  const other = await createContestFixture();
  await expect(
    callerFor(admin).adminUpsertBoard({
      ...input,
      config: { ...input.config, startingPositions: { [other.red.team.id]: ['0_0'] } },
    })
  ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
});

test('問題を別のコンテストに移せない', async () => {
  const { root, problem } = await createScene();
  const other = await createContestFixture();
  await expect(
    callerFor(root).adminUpsertProblem({
      id: problem.id,
      contestId: other.contest.id,
      title: problem.title,
      problemStatement: '',
    })
  ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
});

test('API トークンでは、任された管理操作を変更できない', async () => {
  const { contestId, admin, root, board } = await createScene();
  const caller = callerFor(admin, { isApiToken: true });
  await expect(caller.adminRecalculateBoard({ boardId: board.id })).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  await caller.adminGetContest({ id: contestId });
  await callerFor(root, { isApiToken: true }).adminRecalculateBoard({ boardId: board.id });
});

test('Tester は開始前に提出でき、その提出は終了後も参加者に見せない', async () => {
  const { contestId, admin, red, python, problem } = await createScene({
    period: 'before',
    isPublic: false,
  });
  const tester = await createUser('tester');
  await callerFor(admin).adminAppointContestStaff({ contestId, userId: tester.id, role: 'TESTER' });
  expect((await callerFor(tester).getContests()).map((c) => c.id)).toEqual([contestId]);
  await callerFor(tester).getProblem({ problemId: problem.id });
  const { id } = await callerFor(tester).submitCode({
    code: 'answer',
    languageId: python.id,
    problemId: problem.id,
  });

  await prisma.contest.update({
    where: { id: contestId },
    data: { isPublic: true, startAt: new Date(), endAt: new Date() },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const visibleTo = async (user: typeof tester) => {
    const { items } = await callerFor(user).getSubmissions({ contestId });
    const detail = await callerFor(user).getSubmissionDetail({ submissionId: id });
    return [items.map((item) => item.id), detail?.codeText];
  };
  expect(await visibleTo(red.user)).toEqual([[], undefined]);
  expect(await visibleTo(admin)).toEqual([[id], 'answer']);
  await callerFor(admin).adminRevokeContestStaff({ contestId, userId: tester.id });
  expect(await visibleTo(tester)).toEqual([[id], 'answer']);

  // 外した人には、非公開にすると、自分の提出も見せない
  expect((await callerFor(tester).getSubmissions({})).total).toBe(1);
  await prisma.contest.update({ where: { id: contestId }, data: { isPublic: false } });
  expect((await callerFor(tester).getSubmissions({})).total).toBe(0);
});

test('利用者の検索は、担当するスタッフにだけ、メールアドレスを除いて返す', async () => {
  const { contestId, admin, red } = await createScene();
  const input = { contestId, name: 'RED' };
  const found = await callerFor(admin).adminSearchUsers(input);
  expect(found).toEqual([{ id: red.user.id, name: 'red', image: undefined }]);
  await expect(callerFor(admin).adminSearchUsers({ contestId, name: ' ' })).rejects.toThrow();
});

test('画面に使う役割は、担当するコンテストの中で最も強いものを返す', async () => {
  const { contestId, root, admin, red } = await createScene();
  const other = await createContestFixture();
  await callerFor(root).adminAppointContestStaff({
    contestId: other.contest.id,
    userId: admin.id,
    role: 'TESTER',
  });
  const roleOf = async (user: Parameters<typeof callerFor>[0]) =>
    (await callerFor(user).getManagementRole()).role;
  expect(await roleOf(null)).toBeNull();
  expect(await roleOf(red.user)).toBeNull();
  expect(await roleOf(admin)).toBe('ADMIN');
  expect(await roleOf(root)).toBe('ROOT');
  await callerFor(root).adminRevokeContestStaff({ contestId, userId: admin.id });
  expect(await roleOf(admin)).toBe('TESTER');
});

test('提出の一覧に、ほかのコンテストのチームを含めない', async () => {
  const { contestId, root, red, python, problem } = await createScene();
  const hidden = await createContestFixture({ isPublic: false });
  await callerFor(root).adminUpdateUserTeam({
    userId: red.user.id,
    teamIds: [red.team.id, hidden.red.team.id],
  });
  await callerFor(red.user).submitCode({
    code: '1',
    languageId: python.id,
    problemId: problem.id,
  });
  const { items } = await callerFor(root).getSubmissions({ contestId });
  expect(items[0].user.teams.map((team) => team.id)).toEqual([red.team.id]);
});

test('公開状態を、限定公開と準備中を含めて変えられる', async () => {
  const { contest, admin, red } = await createScene({ period: 'before', isPublic: false });
  const { id, name, startAt, endAt, scoreOrder } = contest;
  const guest = await createUser('guest');
  const seenBy = async (user: typeof guest) =>
    (await callerFor(user).getContests()).map((row) => row.visibility);
  const visible = {
    LIMITED: { member: ['LIMITED'], guest: [] },
    PUBLIC: { member: ['PUBLIC'], guest: ['PUBLIC'] },
    PRIVATE: { member: [], guest: [] },
  } as const;
  for (const visibility of ['LIMITED', 'PUBLIC', 'LIMITED', 'PRIVATE'] as const) {
    await callerFor(admin).adminUpdateContest({ id, name, startAt, endAt, visibility, scoreOrder });
    expect((await callerFor(admin).adminGetContest({ id })).visibility).toBe(visibility);
    expect({ member: await seenBy(red.user), guest: await seenBy(guest) }).toEqual(
      visible[visibility]
    );
  }
});
