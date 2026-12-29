import { getAvatarUrl } from '@/utils/user';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import type { TransactionClient } from '@esolang-battle/db';

import { type Actor, findManagementRole, requireContest } from '../authorization/contest';
import { appointStaff } from '../authorization/membership';
import { contestProcedure, publicProcedure, router } from '../trpc';

const targetSchema = z.object({ contestId: z.number(), userId: z.string() });
const contestOf = (_prisma: unknown, input: { contestId: number }) => [input.contestId];

/** 今の Contest Admin を外すか別の役割にするには、任命と同じ権限が必要 */
async function requireAppointer(
  tx: TransactionClient,
  user: Actor,
  { contestId, userId }: z.infer<typeof targetSchema>,
  role?: 'ADMIN' | 'TESTER'
) {
  // 確かめている間に、別の人が役割を変えられないようにする
  await tx.$queryRaw`SELECT id FROM "Contest" WHERE id = ${contestId} FOR NO KEY UPDATE`;
  const current = await tx.contestStaff.findUnique({
    where: { contestId_userId: { contestId, userId } },
  });
  const isAdmin = current?.role === 'ADMIN' && current.revokedAt === null;
  if (isAdmin || role === 'ADMIN') await requireContest(tx, user, contestId, 'administer');
  return current;
}

export const contestStaffRouter = router({
  /** 担当するコンテストの中で最も強い役割。管理画面のどこを表示するかを決めるために使う */
  getManagementRole: publicProcedure.query(async ({ ctx }) => ({
    role: await findManagementRole(ctx.prisma, ctx.user),
  })),

  adminGetContestStaff: contestProcedure(
    'viewManagement',
    z.object({ contestId: z.number() }),
    contestOf
  ).query(async ({ ctx, input }) => {
    const select = { select: { id: true, name: true } };
    return await ctx.prisma.contestStaff.findMany({
      where: { contestId: input.contestId },
      include: { user: select, grantedBy: select },
      orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
    });
  }),

  adminAppointContestStaff: contestProcedure(
    'manage',
    targetSchema.extend({ role: z.enum(['ADMIN', 'TESTER']) }),
    contestOf
  ).mutation(async ({ ctx, input }) => {
    await ctx.prisma.$transaction(async (tx) => {
      await requireAppointer(tx, ctx.user, input, input.role);
      await appointStaff(tx, { ...input, grantedById: ctx.user.id });
    });
    return { id: input.userId };
  }),

  /** 役割を外す。その後も、このコンテストのチームには入れない */
  adminRevokeContestStaff: contestProcedure('manage', targetSchema, contestOf).mutation(
    async ({ ctx, input }) => {
      await ctx.prisma.$transaction(async (tx) => {
        const current = await requireAppointer(tx, ctx.user, input);
        if (!current) throw new TRPCError({ code: 'NOT_FOUND' });
        await tx.contestStaff.update({
          where: { contestId_userId: input },
          data: { revokedAt: current.revokedAt ?? new Date() },
        });
      });
      return { id: input.userId };
    }
  ),

  /** 間違えて任命した人の記録を消し、チームに入れるようにする */
  adminDeleteContestStaff: contestProcedure('administer', targetSchema, contestOf).mutation(
    async ({ ctx, input }) => {
      await ctx.prisma.contestStaff.delete({ where: { contestId_userId: input } });
      return { id: input.userId };
    }
  ),

  /** 任命する人やチームに加える人を、名前で探す。メールアドレスは返さず、一覧にもしない */
  adminSearchUsers: contestProcedure(
    'manage',
    z.object({ contestId: z.number(), name: z.string().trim().min(1).max(100) }),
    contestOf
  ).query(async ({ ctx, input }) => {
    const users = await ctx.prisma.user.findMany({
      where: { name: { contains: input.name, mode: 'insensitive' } },
      select: { id: true, name: true, image: true },
      orderBy: { name: 'asc' },
      take: 20,
    });
    return users.map((user) => ({ ...user, image: getAvatarUrl(user.id, !!user.image) }));
  }),
});
