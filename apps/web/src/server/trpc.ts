import { getServerSession } from 'next-auth';

import { authOptions } from '@/lib/auth';
import { TRPCError, initTRPC } from '@trpc/server';
import { OpenApiMeta } from 'trpc-to-openapi';
import type { z } from 'zod';

import { prisma } from '@esolang-battle/db';

import { managedContests, requireContests } from './authorization/contest';
import { getResultId, toLoggedInput } from './function/adminLog';

export const createContext = async (opts: { req: Request }) => {
  // 1. Session based authentication (for browser)
  const session = await getServerSession(authOptions);
  if (session?.user) {
    return {
      prisma,
      user: session.user,
    };
  }

  // 2. Bearer token based authentication (for API)
  const authHeader = opts.req.headers.get('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.split(' ')[1];
    const apiToken = await prisma.apiToken.findUnique({
      where: { token },
      include: {
        user: {
          include: {
            teams: true,
          },
        },
      },
    });

    if (apiToken && (!apiToken.expiresAt || apiToken.expiresAt > new Date())) {
      return {
        prisma,
        user: {
          id: apiToken.user.id,
          name: apiToken.user.name,
          email: apiToken.user.email,
          image: apiToken.user.image,
          isAdmin: apiToken.user.isAdmin,
          teams: apiToken.user.teams.map((t) => ({
            id: t.id,
            name: t.name,
            color: t.color,
            contestId: t.contestId,
          })),
        },
      };
    }
  }

  return {
    prisma,
    user: undefined,
  };
};

export type Context = Awaited<ReturnType<typeof createContext>>;

const t = initTRPC.context<Context>().meta<OpenApiMeta>().create();

export const router = t.router;
export const publicProcedure = t.procedure;

export const protectedProcedure = t.procedure.use(({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({ code: 'UNAUTHORIZED' });
  }
  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});

/** 変更を操作の記録に残す。権限を確かめた後に置く */
const logMutation = t.middleware(async ({ ctx, type, path, getRawInput, next }) => {
  if (type !== 'mutation') return next();
  if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });

  // 記録のない操作が残らないように、実行する前に書き込む。書き込めなければ操作もしない
  const { id } = await ctx.prisma.adminLog.create({
    data: {
      adminId: ctx.user.id,
      adminName: ctx.user.name,
      action: path,
      input: toLoggedInput(await getRawInput()),
    },
  });
  const result = await next();
  await ctx.prisma.adminLog
    .update({
      where: { id },
      data: { succeeded: result.ok, resultId: result.ok ? getResultId(result.data) : null },
    })
    // 操作は終わっているため、失敗として返さない
    .catch((err) => console.error(`Failed to update admin log ${id}:`, err));
  return result;
});

/** Root だけが使える管理 API */
export const rootProcedure = protectedProcedure
  .use(({ ctx, next }) => {
    if (!ctx.user.isAdmin) {
      throw new TRPCError({ code: 'FORBIDDEN' });
    }
    return next();
  })
  .use(logMutation);

/**
 * コンテストごとの管理 API。contestIdsOf が返すすべてのコンテストで、ability が必要。
 * contestIdsOf では、対象の行からコンテストをたどる (authorization/targets.ts)
 */
export function contestProcedure<Schema extends z.ZodType>(
  ability: 'viewManagement' | 'manage',
  schema: Schema,
  contestIdsOf: (prisma: Context['prisma'], input: z.output<Schema>) => Promise<number[]> | number[]
) {
  return protectedProcedure
    .input(schema)
    .use(async ({ ctx, input, next }) => {
      const contestIds = await contestIdsOf(ctx.prisma, input as z.output<Schema>);
      await requireContests(ctx.prisma, ctx.user, contestIds, ability);
      return next();
    })
    .use(logMutation);
}

/** 管理画面の一覧。ctx.managedContests の条件に合うコンテストのものだけを返す */
export const managedListProcedure = protectedProcedure.use(({ ctx, next }) => {
  const contests = managedContests(ctx.user);
  if (!contests) throw new TRPCError({ code: 'FORBIDDEN' });
  return next({ ctx: { managedContests: contests } });
});
