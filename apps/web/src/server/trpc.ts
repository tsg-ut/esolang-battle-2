import { getServerSession } from 'next-auth';

import { authOptions } from '@/lib/auth';
import { TRPCError, initTRPC } from '@trpc/server';
import { OpenApiMeta } from 'trpc-to-openapi';

import { prisma } from '@esolang-battle/db';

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

export const adminProcedure = protectedProcedure
  .use(({ ctx, next }) => {
    if (!ctx.user.isAdmin) {
      throw new TRPCError({ code: 'FORBIDDEN' });
    }
    return next();
  })
  .use(async ({ ctx, type, path, getRawInput, next }) => {
    if (type !== 'mutation') return next();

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
