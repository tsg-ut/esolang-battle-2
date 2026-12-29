import bcrypt from 'bcryptjs';

import type { UserInfo } from '@esolang-battle/common';

import type { PrismaClient } from './client';
import { toTeams, withTeams } from './services/user';

export async function verifyUserLogin(
  prisma: PrismaClient,
  email: string,
  password: string
): Promise<UserInfo | null> {
  const user = await prisma.user.findUnique({
    where: { email },
    include: withTeams,
    omit: { password: false },
  });

  if (!user || !user.password) return null;

  const ok = await bcrypt.compare(password, user.password);
  if (!ok) return null;

  return {
    id: user.id,
    name: user.name || '',
    isAdmin: Boolean(user.isAdmin),
    teams: toTeams(user).map((t) => ({ id: t.id, color: t.color, contestId: t.contestId })),
  };
}

export async function registerUser(
  prisma: PrismaClient,
  email: string,
  name: string,
  password: string
): Promise<UserInfo> {
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    throw new Error('このメールアドレスは既に登録されています');
  }

  const hashed = await bcrypt.hash(password, 10);

  const created = await prisma.user.create({
    data: {
      email,
      name,
      password: hashed,
    },
  });

  return {
    id: created.id,
    name: created.name || '',
    isAdmin: Boolean(created.isAdmin),
    teams: [],
  };
}

export async function getUserInfo(prisma: PrismaClient, userId: string): Promise<UserInfo | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: withTeams,
  });

  if (!user) return null;

  return {
    id: user.id,
    name: user.name || '',
    isAdmin: Boolean(user.isAdmin),
    teams: toTeams(user).map((t) => ({ id: t.id, color: t.color, contestId: t.contestId })),
  };
}
