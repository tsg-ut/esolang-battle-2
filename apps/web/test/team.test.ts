import { afterAll, beforeEach, expect, test } from 'vitest';

import { INVITATION_LIMIT } from '@esolang-battle/common';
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

type Period = 'before' | 'running' | 'over';

/** red の leader は Team Admin、red.user は普通のメンバー */
async function createScene(period: Period = 'before') {
  const fixture = await createContestFixture({ period, isPublic: false });
  const { contest, red } = fixture;
  const leader = await createUser('leader', [red.team.id]);
  await prisma.teamMember.updateMany({ where: { userId: leader.id }, data: { isAdmin: true } });
  const createStaff = async (role: 'ADMIN' | 'TESTER') => {
    const user = await createUser(role);
    await prisma.contestStaff.create({ data: { contestId: contest.id, userId: user.id, role } });
    return user;
  };
  const users = {
    guest: await createUser('guest'),
    blue: fixture.blue.user,
    member: red.user,
    leader,
    tester: await createStaff('TESTER'),
    admin: await createStaff('ADMIN'),
    root: await createUser('root', [], true),
  };
  const start = () =>
    prisma.contest.update({ where: { id: contest.id }, data: { startAt: new Date() } });
  return { ...fixture, teamId: red.team.id, leader, users, start };
}

const codeOf = (call: Promise<unknown>) =>
  call.then(
    () => 'ok',
    (error) => error.code as string
  );
const membersOf = async (teamId: number) => {
  const members = await prisma.teamMember.findMany({
    where: { teamId },
    include: { user: true },
    orderBy: { user: { name: 'asc' } },
  });
  return members.map((member) => member.user.name);
};

const NOT_FOUND = 'NOT_FOUND';
const FORBIDDEN = 'FORBIDDEN';
const NOBODY = {
  guest: NOT_FOUND,
  blue: NOT_FOUND,
  member: FORBIDDEN,
  leader: FORBIDDEN,
  tester: FORBIDDEN,
  admin: FORBIDDEN,
  root: FORBIDDEN,
};
const VIEWERS = { ...NOBODY, member: 'ok', leader: 'ok', tester: 'ok', admin: 'ok', root: 'ok' };
const CONTEST_ADMINS = { ...NOBODY, admin: 'ok', root: 'ok' };
const MANAGERS = { ...CONTEST_ADMINS, leader: 'ok' };
const MEMBERS = { ...NOBODY, member: 'ok', leader: 'ok' };

test.each([
  { period: 'before', manage: MANAGERS, invite: MANAGERS, leave: MEMBERS },
  { period: 'running', manage: CONTEST_ADMINS, invite: NOBODY, leave: NOBODY },
  { period: 'over', manage: CONTEST_ADMINS, invite: NOBODY, leave: NOBODY },
] as const)(
  'チームの管理は、仕様の表のとおりの人だけができる ($period)',
  async ({ period, ...expected }) => {
    const { teamId, users, leader } = await createScene(period);
    const target = await createUser('target', [teamId]);
    const member = { teamId, userId: target.id };

    const outcomes = async (
      call: (caller: ReturnType<typeof callerFor>) => Promise<unknown>,
      restore?: () => Promise<void>
    ) => {
      const result: Record<string, string> = {};
      for (const [name, user] of Object.entries(users)) {
        const logs = await prisma.adminLog.count();
        result[name] = await codeOf(call(callerFor(user)));
        // 拒んだ操作は記録にも残らない
        if (result[name] !== 'ok') expect(await prisma.adminLog.count()).toBe(logs);
        await restore?.();
      }
      return result;
    };
    const restoreTeam = async () => {
      await prisma.teamMember.deleteMany({ where: { teamId } });
      const { contestId } = await prisma.team.findUniqueOrThrow({ where: { id: teamId } });
      await prisma.teamMember.createMany({
        data: [target, users.member, leader].map(({ id }) => ({
          teamId,
          contestId,
          userId: id,
          isAdmin: id === leader.id,
        })),
      });
    };

    expect(await outcomes((c) => c.getTeam({ teamId }))).toEqual(VIEWERS);
    expect(await outcomes((c) => c.updateTeam({ teamId, name: 'new', color: '#123456' }))).toEqual(
      expected.manage
    );
    expect(await outcomes((c) => c.setTeamAdmin({ ...member, isAdmin: true }))).toEqual(
      expected.manage
    );
    expect(await outcomes((c) => c.removeTeamMember(member), restoreTeam)).toEqual(expected.manage);
    expect(await outcomes((c) => c.createTeamInvitation({ teamId }))).toEqual(expected.invite);
    expect(await outcomes((c) => c.revokeTeamInvitation({ teamId }))).toEqual(expected.invite);
    expect(await outcomes((c) => c.leaveTeam({ teamId }), restoreTeam)).toEqual(expected.leave);
    expect(await codeOf(callerFor(null).getTeam({ teamId }))).toBe('UNAUTHORIZED');
  }
);

test('Team Admin は、API トークンやほかのチームでは管理できず、外すとすぐにできなくなる', async () => {
  const { teamId, blue, leader, users } = await createScene();
  const viaToken = callerFor(leader, { isApiToken: true });
  expect(await codeOf(viaToken.getTeam({ teamId }))).toBe('ok');
  expect(await codeOf(viaToken.createTeamInvitation({ teamId }))).toBe(FORBIDDEN);
  expect(await codeOf(viaToken.leaveTeam({ teamId }))).toBe(FORBIDDEN);

  const caller = callerFor(leader);
  const other = { teamId: blue.team.id, userId: blue.user.id };
  expect(await codeOf(caller.removeTeamMember(other))).toBe(NOT_FOUND);
  // 自分のチームを指定しても、ほかのチームの人には影響しない
  await caller.removeTeamMember({ ...other, teamId });
  expect(await membersOf(blue.team.id)).toEqual(['blue']);
  expect(await codeOf(caller.setTeamAdmin({ ...other, teamId, isAdmin: true }))).toBe(NOT_FOUND);

  await callerFor(users.admin).setTeamAdmin({ teamId, userId: leader.id, isAdmin: false });
  expect(await codeOf(caller.createTeamInvitation({ teamId }))).toBe(FORBIDDEN);
});

test('招待リンクから入れる。リンクは DB と記録に残さない', async () => {
  const { contest, teamId, leader, users } = await createScene();
  const { token } = await callerFor(leader).createTeamInvitation({ teamId });
  expect(token.length).toBeGreaterThanOrEqual(43);

  // 限定公開のコンテストでも、名前だけは見える
  const guest = callerFor(users.guest);
  expect(await codeOf(guest.getContest({ contestId: contest.id }))).toBe(NOT_FOUND);
  const preview = { contestName: contest.name, teamName: 'red' };
  expect(await callerFor(null).getInvitation({ token })).toEqual(preview);
  expect(await codeOf(callerFor(null).acceptInvitation({ token }))).toBe('UNAUTHORIZED');
  expect(
    await codeOf(callerFor(users.guest, { isApiToken: true }).acceptInvitation({ token }))
  ).toBe(FORBIDDEN);

  await guest.acceptInvitation({ token });
  await guest.acceptInvitation({ token });
  expect(await membersOf(teamId)).toEqual(['guest', 'leader', 'red']);
  const { members } = await callerFor(users.admin).getTeam({ teamId });
  expect(members.map(({ name, isAdmin }) => [name, isAdmin])).toEqual([
    ['leader', true],
    ['red', false],
    ['guest', false],
  ]);

  const stored = [await prisma.teamInvitation.findMany(), await prisma.adminLog.findMany()];
  expect(JSON.stringify(stored)).not.toContain(token);
  expect(await prisma.adminLog.findMany()).toMatchObject([
    { action: 'createTeamInvitation', adminId: leader.id, contestId: contest.id, succeeded: true },
  ]);
});

test('スタッフと、ほかのチームの人は、招待リンクでも入れない', async () => {
  const { teamId, leader, users } = await createScene();
  const { token } = await callerFor(leader).createTeamInvitation({ teamId });
  for (const user of [users.blue, users.tester, users.admin, users.root]) {
    expect([user.name, await codeOf(callerFor(user).acceptInvitation({ token }))]).toEqual([
      user.name,
      'BAD_REQUEST',
    ]);
  }
  expect(await membersOf(teamId)).toEqual(['leader', 'red']);
});

test('招待リンクは、発行し直し、取り消し、除名、開始で無効になる', async () => {
  const { teamId, leader, users, start } = await createScene();
  const caller = callerFor(leader);
  const guest = callerFor(users.guest);
  const issue = async () => (await caller.createTeamInvitation({ teamId })).token;
  const expectInvalid = async (token: string) => {
    expect(await codeOf(guest.getInvitation({ token }))).toBe(NOT_FOUND);
    expect(await codeOf(guest.acceptInvitation({ token }))).toBe(NOT_FOUND);
  };

  const first = await issue();
  const second = await issue();
  await expectInvalid(first);
  expect(await codeOf(guest.getInvitation({ token: second }))).toBe('ok');
  await caller.revokeTeamInvitation({ teamId });
  await expectInvalid(second);

  const third = await issue();
  await guest.acceptInvitation({ token: third });
  await caller.removeTeamMember({ teamId, userId: users.guest.id });
  await expectInvalid(third);

  // 管理画面で外したときも同じ
  const fourth = await issue();
  await guest.acceptInvitation({ token: fourth });
  await callerFor(users.root).adminUpdateUserTeam({ userId: users.guest.id, teamIds: [] });
  await expectInvalid(fourth);

  const fifth = await issue();
  await start();
  await expectInvalid(fifth);
  expect(await membersOf(teamId)).toEqual(['leader', 'red']);
});

test('招待の承諾が同時に行われても、1 つのチームにだけ入り、スタッフと兼ねない', async () => {
  const { contest, red, blue, users } = await createScene();
  const admin = callerFor(users.admin);
  const tokens = [];
  for (const { team } of [red, blue]) {
    tokens.push((await admin.createTeamInvitation({ teamId: team.id })).token);
  }
  for (let i = 0; i < 5; i++) {
    const user = await createUser(`user${i}`);
    const caller = callerFor(user);
    const results = await Promise.all([
      ...tokens.map((token) => codeOf(caller.acceptInvitation({ token }))),
      codeOf(
        admin.adminAppointContestStaff({ contestId: contest.id, userId: user.id, role: 'TESTER' })
      ),
    ]);
    expect(results.sort()).toEqual(['BAD_REQUEST', 'BAD_REQUEST', 'ok']);
  }
});

test('開始時刻を変えている間の承諾は、変更が終わるのを待ち、変えた後の時刻で決める', async () => {
  const { contest, teamId, leader, users } = await createScene();
  const { token } = await callerFor(leader).createTeamInvitation({ teamId });
  let accepting: Promise<string> | undefined;
  await prisma.$transaction(async (tx) => {
    await tx.contest.update({ where: { id: contest.id }, data: { startAt: new Date() } });
    accepting = codeOf(callerFor(users.guest).acceptInvitation({ token }));
    await new Promise((resolve) => setTimeout(resolve, 500));
  });
  expect(await accepting).toBe(NOT_FOUND);
  expect(await membersOf(teamId)).toEqual(['leader', 'red']);
});

test('招待リンクの発行と承諾の回数を、利用者ごとに制限する', async () => {
  const { teamId, leader, users } = await createScene();
  const accept = (user: typeof leader) =>
    codeOf(callerFor(user).acceptInvitation({ token: 'unknown' }));
  for (let i = 0; i < INVITATION_LIMIT; i++) {
    expect(await accept(users.guest)).toBe(NOT_FOUND);
    await callerFor(leader).createTeamInvitation({ teamId });
  }
  expect(await accept(users.guest)).toBe('TOO_MANY_REQUESTS');
  expect(await accept(leader)).toBe(NOT_FOUND);
  expect(await codeOf(callerFor(leader).createTeamInvitation({ teamId }))).toBe(
    'TOO_MANY_REQUESTS'
  );
});

test('チームを複製すると、Team Admin も引き継ぐ', async () => {
  const { teamId, users } = await createScene();
  const target = await createContestFixture({ period: 'before' });
  await callerFor(users.root).adminCopyTeams({ ids: [teamId], contestId: target.contest.id });
  const copied = await prisma.teamMember.findMany({
    where: { contestId: target.contest.id, user: { name: { in: ['leader', 'red'] } } },
    include: { user: true },
    orderBy: { isAdmin: 'desc' },
  });
  const inTarget = copied.filter((member) => member.teamId !== target.red.team.id);
  expect(inTarget.map((member) => [member.user.name, member.isAdmin])).toEqual([
    ['leader', true],
    ['red', false],
  ]);
});
