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

test('管理者の変更だけを、成否と対象とともに記録する', async () => {
  const { contest, red } = await createContestFixture();
  const admin = await createUser('admin', [], true);
  const caller = callerFor(admin);

  await caller.adminGetUsers();
  const team = await caller.adminUpsertTeam({
    id: null,
    name: 'new',
    color: '#00ff00',
    contestId: contest.id,
  });
  await expect(caller.adminDeleteSubmission({ id: 999 })).rejects.toThrow();
  await expect(callerFor(red.user).adminDeleteTeam({ id: team.id })).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });

  // 操作した管理者を消しても、記録は残る
  const other = await createUser('other', [], true);
  await callerFor(other).adminDeleteUser({ id: admin.id });

  const { items, total } = await callerFor(other).adminGetLogs({ page: 1, pageSize: 2 });
  expect(total).toBe(3);
  expect(items).toMatchObject([
    { action: 'adminDeleteUser', adminName: 'other', resultId: admin.id, succeeded: true },
    { action: 'adminDeleteSubmission', adminName: 'admin', input: '{"id":999}', succeeded: false },
  ]);
  const [created] = (await callerFor(other).adminGetLogs({ page: 2, pageSize: 2 })).items;
  expect(created).toMatchObject({
    action: 'adminUpsertTeam',
    adminId: admin.id,
    resultId: String(team.id),
  });
  await expect(callerFor(red.user).adminGetLogs({ page: 1, pageSize: 2 })).rejects.toThrow();
});

test('パスワードとメールアドレスは記録せず、大きな値は省く', async () => {
  const { problem, contest } = await createContestFixture();
  const caller = callerFor(await createUser('admin', [], true));
  await caller.adminCreateUser({
    email: 'SECRET@example.com',
    name: 'new',
    password: 'SECRET-password',
    isAdmin: true,
  });
  await caller.adminUpsertProblem({
    id: problem.id,
    contestId: contest.id,
    title: 'long',
    problemStatement: 'x'.repeat(20_000),
  } as Parameters<typeof caller.adminUpsertProblem>[0]);

  const logs = await prisma.adminLog.findMany({ orderBy: { id: 'asc' } });
  expect(logs.map(({ input }) => input)).toEqual([
    { email: '***', name: 'new', password: '***', isAdmin: true },
    expect.objectContaining({ title: 'long', problemStatement: '(省略: 20002 文字)' }),
  ]);
});
