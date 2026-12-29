import { afterAll, beforeEach, expect, test } from 'vitest';

import { prisma, verifyUserLogin } from '@esolang-battle/db';

import {
  createContestFixture,
  createUser,
  resetDatabase,
} from '../../../packages/db/test/fixtures';
import { connection, submissionQueue, testQueue, testQueueEvents } from '../src/server/queue';
import { callerFor } from './caller';

beforeEach(resetDatabase);

afterAll(async () => {
  await Promise.all([submissionQueue.close(), testQueue.close(), testQueueEvents.close()]);
  connection.disconnect();
});

test('API の応答に、パスワードのハッシュ、連携のトークン、他人のメールアドレスを含めない', async () => {
  const { contest, python, problem, red } = await createContestFixture();
  const admin = await createUser('admin', [], true);
  await prisma.user.update({
    where: { id: red.user.id },
    data: {
      password: 'SECRET-hash',
      email: 'SECRET-email@example.com',
      accounts: {
        create: {
          type: 'oauth',
          provider: 'slack',
          providerAccountId: 'SECRET-account',
          access_token: 'SECRET-access',
          refresh_token: 'SECRET-refresh',
          id_token: 'SECRET-id',
        },
      },
      apiTokens: { create: { token: 'token' } },
    },
  });
  const submission = await prisma.submission.create({
    data: {
      code: Buffer.from('1'),
      codeLength: 1,
      submittedAt: new Date(),
      userId: red.user.id,
      languageId: python.id,
      problemId: problem.id,
    },
  });

  const asAdmin = callerFor(admin);
  const asUser = callerFor(red.user);
  const id = red.user.id;
  const responses = await Promise.all([
    asAdmin.adminGetUsers(),
    asAdmin.adminGetUser({ id }),
    asAdmin.adminUpdateUser({ id, name: 'red' }),
    asAdmin.adminGetTeams(),
    asAdmin.adminGetTeam({ id: red.team.id }),
    asAdmin.adminGetSubmissions(),
    asAdmin.adminGetSubmission({ id: submission.id }),
    asAdmin.adminGetApiTokens(),
    asUser.updateMe({ name: 'red' }),
    asUser.getUserProfile({ id }),
    asUser.getSubmissions({ contestId: contest.id }),
    asUser.getSubmissionDetail({ submissionId: submission.id }),
    asUser.getStandings({ contestId: contest.id }),
  ]);
  expect(JSON.stringify(responses)).not.toContain('SECRET');

  const me = await asUser.getMeFull();
  expect(me).toMatchObject({
    email: 'SECRET-email@example.com',
    hasPassword: true,
    accounts: [{ provider: 'slack' }],
  });
  expect(JSON.stringify({ ...me, email: null })).not.toContain('SECRET');
});

test('API トークンの全体は、作成したときにだけ返す', async () => {
  const admin = callerFor(await createUser('admin', [], true));
  const user = await createUser('user', []);
  const { id, token } = await admin.adminCreateApiToken({ userId: user.id, name: 'app' });
  expect(token).toMatch(/^[0-9a-f]{64}$/);

  const list = await admin.adminGetApiTokens();
  expect(list).toMatchObject([{ id, name: 'app', tokenPrefix: token.slice(0, 8) }]);
  expect(JSON.stringify([list, await admin.adminDeleteApiToken({ id })])).not.toContain(token);
  expect(await admin.adminGetApiTokens()).toEqual([]);
});

test('登録したパスワードでログインできる', async () => {
  await callerFor(null).register({ email: 'a@example.com', name: 'a', password: 'long-password' });
  expect(await verifyUserLogin(prisma, 'a@example.com', 'long-password')).toMatchObject({
    name: 'a',
  });
  expect(await verifyUserLogin(prisma, 'a@example.com', 'wrong-password')).toBeNull();
});

test('プロフィールの限定公開のコンテストは、メンバーとスタッフにだけ出す', async () => {
  const { red } = await createContestFixture({ isPublic: false });
  const admin = await createUser('admin', [], true);
  const input = { id: red.user.id };
  expect((await callerFor(null).getUserProfile(input))?.teams).toEqual([]);
  expect((await callerFor(red.user).getUserProfile(input))?.teams).toHaveLength(1);
  expect((await callerFor(admin).getUserProfile(input))?.teams).toHaveLength(1);
});
