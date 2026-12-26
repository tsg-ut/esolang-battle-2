import type { CredentialsConfig } from 'next-auth/providers/credentials';

import { afterAll, beforeEach, expect, test } from 'vitest';

import {
  LOGIN_ATTEMPT_LIMIT,
  LOGIN_ATTEMPT_WINDOW_MS,
  LOGIN_BLOCKED_ERROR,
} from '@esolang-battle/common';
import { prisma } from '@esolang-battle/db';

import { createUser, resetDatabase } from '../../../packages/db/test/fixtures';
import { authOptions } from '../src/lib/auth';
import { getClientAddress } from '../src/server/function/loginLimit';
import { connection, submissionQueue, testQueue, testQueueEvents } from '../src/server/queue';
import { callerFor } from './caller';

const PASSWORD = 'long-password';

beforeEach(async () => {
  await connection.flushdb();
  await resetDatabase();
  for (const name of ['a', 'b']) {
    await callerFor(null).register({ email: `${name}@example.com`, name, password: PASSWORD });
  }
});

afterAll(async () => {
  await Promise.all([submissionQueue.close(), testQueue.close(), testQueueEvents.close()]);
  connection.disconnect();
});

const provider = authOptions.providers.find(({ id }) => id === 'credentials') as unknown as {
  options: CredentialsConfig;
};

const login = (email: string, password: string, ip = '203.0.113.1') =>
  provider.options.authorize(
    { email, password },
    { method: 'POST', headers: { 'x-forwarded-for': ip } }
  );

async function failLogins(count: number, email: string, ip?: string) {
  for (let i = 0; i < count; i++) expect(await login(email, 'wrong-password', ip)).toBeNull();
}

test('同じメールアドレスで失敗が続いたら、別の IP アドレスからでも止める', async () => {
  await failLogins(LOGIN_ATTEMPT_LIMIT, 'a@example.com');
  await expect(login('A@example.com', PASSWORD, '203.0.113.2')).rejects.toThrow(
    LOGIN_BLOCKED_ERROR
  );
  expect(await login('b@example.com', PASSWORD, '203.0.113.2')).toMatchObject({ name: 'b' });

  // 止めている間の試行で延びず、時間がたてば戻る
  const ttls = await Promise.all(
    (await connection.keys('login-attempts:*')).map((key) => connection.pttl(key))
  );
  for (const ttl of ttls) {
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(LOGIN_ATTEMPT_WINDOW_MS);
  }
});

test('同じ IP アドレスで失敗が続いたら、別のメールアドレスでも止める', async () => {
  for (let i = 0; i < LOGIN_ATTEMPT_LIMIT; i++) await failLogins(1, `unknown-${i}@example.com`);
  await expect(login('a@example.com', PASSWORD)).rejects.toThrow(LOGIN_BLOCKED_ERROR);
  expect(await login('a@example.com', PASSWORD, '203.0.113.2')).toMatchObject({ name: 'a' });
});

test('成功すると、メールアドレスの失敗は数え直し、IP アドレスの失敗は残す', async () => {
  await failLogins(LOGIN_ATTEMPT_LIMIT - 1, 'a@example.com');
  expect(await login('a@example.com', PASSWORD)).toMatchObject({ name: 'a' });
  await failLogins(1, 'a@example.com');
  await expect(login('b@example.com', PASSWORD)).rejects.toThrow(LOGIN_BLOCKED_ERROR);
  expect(await login('a@example.com', PASSWORD, '203.0.113.2')).toMatchObject({ name: 'a' });
});

test('同時に試しても、上限を超えてパスワードを確かめない', async () => {
  const results = await Promise.allSettled(
    Array.from({ length: LOGIN_ATTEMPT_LIMIT * 2 }, () => login('a@example.com', 'wrong-password'))
  );
  expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(LOGIN_ATTEMPT_LIMIT);
});

test.each([
  ['203.0.113.1', '203.0.113.1'],
  ['198.51.100.1, 203.0.113.1, 172.18.0.1', '203.0.113.1'],
  ['::ffff:203.0.113.1', '203.0.113.1'],
  ['2001:db8::1', '2001:db8::1'],
  ['172.18.0.1', null],
  ['::1', null],
  ['203.0.113.1, unknown', null],
  [undefined, null],
])('接続元のアドレス: %s → %s', (header, expected) => {
  expect(getClientAddress(header)).toBe(expected);
});

test('短いパスワードは新しく設定できない', async () => {
  const short = 'x'.repeat(9);
  const admin = await createUser('admin', [], true);
  const user = await createUser('user');
  const { id } = user;
  const input = { email: 'c@example.com', name: 'c', password: short };
  await expect(callerFor(null).register(input)).rejects.toThrow();
  await expect(callerFor(user).updatePassword({ newPassword: short })).rejects.toThrow();
  await expect(callerFor(admin).adminUpdateUser({ id, password: short })).rejects.toThrow();
  await expect(callerFor(admin).adminCreateUser({ ...input, isAdmin: false })).rejects.toThrow();
  await callerFor(user).updatePassword({ newPassword: `${short}x` });
  expect(await prisma.user.count({ where: { email: 'c@example.com' } })).toBe(0);
});
