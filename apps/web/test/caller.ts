import { prisma } from '@esolang-battle/db';

import type { Team, User } from '../../../packages/db/prisma/generated/client/index';
import { appRouter } from '../src/server/routers/_app';

/** 指定した利用者として API を呼ぶ。null は未ログイン */
export function callerFor(
  user: (Omit<User, 'password'> & { teams: Team[] }) | null,
  { isApiToken = false } = {}
) {
  return appRouter.createCaller({
    prisma,
    isApiToken,
    user: user
      ? {
          id: user.id,
          name: user.name,
          email: user.email,
          image: user.image,
          isAdmin: user.isAdmin,
          teams: user.teams,
        }
      : undefined,
  });
}
