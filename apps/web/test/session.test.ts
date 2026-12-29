import { afterAll, beforeEach, expect, test } from 'vitest';

import { prisma } from '@esolang-battle/db';

import { createUser, resetDatabase } from '../../../packages/db/test/fixtures';
import { authOptions } from '../src/lib/auth';
import { connection } from '../src/server/queue';

beforeEach(resetDatabase);

afterAll(() => connection.disconnect());

const jwt = authOptions.callbacks?.jwt;
if (!jwt) throw new Error('The jwt callback is not defined');
const refresh = async (token: object) => await jwt({ token } as Parameters<typeof jwt>[0]);

test('権限の変更と利用者の削除を、ログイン中のセッションにも反映する', async () => {
  const admin = await createUser('admin', [], true);
  const token = await refresh({ id: admin.id });
  expect(token.isAdmin).toBe(true);

  await prisma.user.update({ where: { id: admin.id }, data: { isAdmin: false } });
  expect((await refresh(token)).isAdmin).toBe(false);

  await prisma.user.delete({ where: { id: admin.id } });
  await expect(refresh(token)).rejects.toThrow();
});
