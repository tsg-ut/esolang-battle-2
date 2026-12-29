import { getServerSession } from 'next-auth';

import { authOptions } from '@/lib/auth';
import { TRPCError, initTRPC } from '@trpc/server';
import { OpenApiMeta } from 'trpc-to-openapi';
import type { z } from 'zod';

import { prisma, toTeams, withTeams } from '@esolang-battle/db';

import { requireContests, viewableManagementContests } from './authorization/contest';
import type { TeamAbilities } from './authorization/policy';
import { requireTeam } from './authorization/team';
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
          include: withTeams,
        },
      },
    });

    if (apiToken && (!apiToken.expiresAt || apiToken.expiresAt > new Date())) {
      return {
        prisma,
        isApiToken: true,
        user: {
          id: apiToken.user.id,
          name: apiToken.user.name,
          email: apiToken.user.email,
          image: apiToken.user.image,
          isAdmin: apiToken.user.isAdmin,
          teams: toTeams(apiToken.user).map((t) => ({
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

export type Context = Omit<Awaited<ReturnType<typeof createContext>>, 'isApiToken'> & {
  /** API トークンでの利用か。外部に渡したトークンで、任された管理操作をできないようにする */
  isApiToken?: boolean;
  /** 操作の記録に残すコンテスト */
  loggedContestId?: number;
};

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
      contestId: ctx.loggedContestId,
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

function refuseApiToken(ctx: Context) {
  if (ctx.isApiToken) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'API トークンでは管理操作ができません' });
  }
}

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
 * contestIdsOf では、対象の行からコンテストをたどる (authorization/targets.ts)。
 * 処理では、確かめたコンテストを ctx.contestIds で使える
 */
export function contestProcedure<Schema extends z.ZodType>(
  ability: 'viewManagement' | 'manage' | 'administer',
  schema: Schema,
  contestIdsOf: (
    prisma: Context['prisma'],
    input: z.output<Schema>
  ) => Promise<number[]> | number[],
  /** 複数のコンテストにまたがる操作を許すときに、記録を残すコンテストを返す */
  loggedContestIdOf?: (input: z.output<Schema>) => number
) {
  return protectedProcedure
    .input(schema)
    .use(async ({ ctx, input, type, next }) => {
      const contestIds = [...new Set(await contestIdsOf(ctx.prisma, input as z.output<Schema>))];
      await requireContests(ctx.prisma, ctx.user, contestIds, ability);

      if (type === 'mutation' && !ctx.user.isAdmin) {
        refuseApiToken(ctx);
        // 操作の記録をコンテストごとに見せるため、1 回の操作は 1 つのコンテストに限る
        if (contestIds.length > 1 && !loggedContestIdOf) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: '複数のコンテストのものを、まとめて操作できません',
          });
        }
      }
      const onlyContestId = contestIds.length === 1 ? contestIds[0] : undefined;
      const loggedContestId = loggedContestIdOf?.(input as z.output<Schema>) ?? onlyContestId;
      return next({ ctx: { contestIds, loggedContestId } });
    })
    .use(logMutation);
}

/**
 * チームごとの API。変更する処理では、同じトランザクションの中で
 * requireTeamForUpdate を呼び、時刻と権限をもう一度確かめる
 */
export function teamProcedure<Schema extends z.ZodType<{ teamId: number }>>(
  ability: keyof TeamAbilities,
  schema: Schema
) {
  return protectedProcedure
    .input(schema)
    .use(async ({ ctx, input, type, next }) => {
      const { teamId } = input as z.output<Schema>;
      const teamAccess = await requireTeam(ctx.prisma, ctx.user, teamId, ability);
      if (type === 'mutation' && !ctx.user.isAdmin) refuseApiToken(ctx);
      return next({ ctx: { teamAccess, loggedContestId: teamAccess.team.contestId } });
    })
    .use(logMutation);
}

/** 管理画面の一覧。ctx.managedContests の条件に合うコンテストのものだけを返す */
export const managedListProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  const contests = viewableManagementContests(ctx.user);
  const isStaff = ctx.user.isAdmin || (await ctx.prisma.contest.count({ where: contests })) > 0;
  if (!isStaff) throw new TRPCError({ code: 'FORBIDDEN' });
  return next({ ctx: { managedContests: contests } });
});
