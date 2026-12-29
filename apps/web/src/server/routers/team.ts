import { getAvatarUrl } from '@/utils/user';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { INVITATION_LIMIT, INVITATION_WINDOW_MS, teamProfileSchema } from '@esolang-battle/common';

import { acceptInvitation, createInvitation, requireInvitation } from '../authorization/invitation';
import { removeMembers } from '../authorization/membership';
import { requireTeamForUpdate } from '../authorization/team';
import { limitRate } from '../function/rateLimit';
import { protectedProcedure, publicProcedure, router, teamProcedure } from '../trpc';

const teamSchema = z.object({ teamId: z.number() });
const memberSchema = teamSchema.extend({ userId: z.string() });
const tokenSchema = z.object({ token: z.string().max(100) });

/** チームのメンバーが自分のチームを見る、管理する API。Contest Admin も使える */
export const teamRouter = router({
  getTeam: teamProcedure('view', teamSchema).query(async ({ ctx, input }) => {
    const { teamId } = input;
    const [members, invitation] = await Promise.all([
      ctx.prisma.teamMember.findMany({
        where: { teamId },
        select: { isAdmin: true, user: { select: { id: true, name: true, image: true } } },
        orderBy: [{ isAdmin: 'desc' }, { createdAt: 'asc' }, { userId: 'asc' }],
      }),
      ctx.prisma.teamInvitation.findUnique({
        where: { teamId },
        select: { createdAt: true, createdBy: { select: { name: true } } },
      }),
    ]);
    const { abilities, team } = ctx.teamAccess;
    return {
      ...team,
      members: members.map(({ isAdmin, user }) => ({
        id: user.id,
        name: user.name,
        image: getAvatarUrl(user.id, !!user.image),
        isAdmin,
      })),
      invitation: abilities.invite ? invitation : null,
      abilities,
    };
  }),

  updateTeam: teamProcedure('manage', teamSchema.extend(teamProfileSchema.shape)).mutation(
    async ({ ctx, input }) => {
      const { teamId, name, color } = input;
      await ctx.prisma.$transaction(async (tx) => {
        await requireTeamForUpdate(tx, ctx.user, teamId, 'manage');
        await tx.team.update({ where: { id: teamId }, data: { name, color } });
      });
      return { id: teamId };
    }
  ),

  setTeamAdmin: teamProcedure('manage', memberSchema.extend({ isAdmin: z.boolean() })).mutation(
    async ({ ctx, input }) => {
      const { teamId, userId, isAdmin } = input;
      await ctx.prisma.$transaction(async (tx) => {
        await requireTeamForUpdate(tx, ctx.user, teamId, 'manage');
        const { count } = await tx.teamMember.updateMany({
          where: { teamId, userId },
          data: { isAdmin },
        });
        if (count === 0) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'チームのメンバーではありません' });
        }
      });
      return { id: userId };
    }
  ),

  removeTeamMember: teamProcedure('manage', memberSchema).mutation(async ({ ctx, input }) => {
    const { teamId, userId } = input;
    await ctx.prisma.$transaction(async (tx) => {
      await requireTeamForUpdate(tx, ctx.user, teamId, 'manage');
      await removeMembers(tx, teamId, [userId]);
    });
    return { id: userId };
  }),

  leaveTeam: teamProcedure('leave', teamSchema).mutation(async ({ ctx, input }) => {
    const { teamId } = input;
    await ctx.prisma.$transaction(async (tx) => {
      await requireTeamForUpdate(tx, ctx.user, teamId, 'leave');
      await tx.teamMember.deleteMany({ where: { teamId, userId: ctx.user.id } });
    });
    return { id: teamId };
  }),

  createTeamInvitation: teamProcedure('invite', teamSchema).mutation(async ({ ctx, input }) => {
    await limitRate('invitation-create', ctx.user.id, INVITATION_LIMIT, INVITATION_WINDOW_MS);
    return { token: await createInvitation(ctx.prisma, ctx.user, input.teamId) };
  }),

  revokeTeamInvitation: teamProcedure('invite', teamSchema).mutation(async ({ ctx, input }) => {
    await ctx.prisma.teamInvitation.deleteMany({ where: input });
    return { id: input.teamId };
  }),

  /** 招待リンクを開いた人に見せるもの。限定公開のコンテストでも、名前だけを返す */
  getInvitation: publicProcedure.input(tokenSchema).query(async ({ ctx, input }) => {
    const team = await requireInvitation(ctx.prisma, input.token);
    return { teamName: team.name, contestName: team.contest.name };
  }),

  acceptInvitation: protectedProcedure.input(tokenSchema).mutation(async ({ ctx, input }) => {
    if (ctx.isApiToken) {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'API トークンでは招待を承諾できません' });
    }
    await limitRate('invitation-accept', ctx.user.id, INVITATION_LIMIT, INVITATION_WINDOW_MS);
    const { contestId } = await acceptInvitation(ctx.prisma, ctx.user.id, input.token);
    return { contestId };
  }),
});
