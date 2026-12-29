import { z } from 'zod';

import { boardSummarySchema, contestIdSchema, contestSummarySchema } from '@esolang-battle/common';

import { requireContest, visibleContests } from '../authorization/contest';
import { getContestVisibility } from '../authorization/policy';
import { getBoard } from '../function/getBoard';
import { getStandings } from '../function/standings';
import { publicProcedure, router } from '../trpc';

export const contestRouter = router({
  getContests: publicProcedure
    .meta({
      openapi: {
        method: 'GET',
        path: '/contests',
        summary: 'コンテスト一覧の取得',
        description: '開催中および過去のコンテスト一覧を取得します。',
      },
    })
    .output(z.array(contestSummarySchema))
    .query(async ({ ctx }) => {
      const contests = await ctx.prisma.contest.findMany({
        where: visibleContests(ctx.user),
        orderBy: { startAt: 'desc' },
      });
      return contests.map((c) => ({
        id: c.id,
        name: c.name,
        startAt: c.startAt.toISOString(),
        endAt: c.endAt.toISOString(),
        isPublic: c.isPublic,
        visibility: getContestVisibility(c),
      }));
    }),
  getBoard: publicProcedure
    .meta({
      openapi: {
        method: 'GET',
        path: '/contest/{contestId}/board',
        summary: 'コンテストボード情報の取得',
        description: '特定のコンテストのボード設定と現在の状態を取得します。',
      },
    })
    .input(contestIdSchema)
    .output(boardSummarySchema.nullable())
    .query(async ({ ctx, input }) => {
      await requireContest(ctx.prisma, ctx.user, input.contestId, 'viewContent');
      return await getBoard(ctx.prisma, input.contestId);
    }),
  getContest: publicProcedure.input(contestIdSchema).query(async ({ ctx, input }) => {
    // コンテスト名・時刻は開始前でも表示する (コンテストページのヘッダーで「開始前」と表示するため)
    const { abilities } = await requireContest(
      ctx.prisma,
      ctx.user,
      input.contestId,
      'viewOverview'
    );
    const contest = await ctx.prisma.contest.findUnique({
      where: { id: input.contestId },
    });
    if (!contest) throw new Error('Contest not found');
    return {
      id: contest.id,
      name: contest.name,
      startAt: contest.startAt.toISOString(),
      endAt: contest.endAt.toISOString(),
      isPublic: contest.isPublic,
      visibility: getContestVisibility(contest),
      scoreOrder: contest.scoreOrder,
      /** 利用者ができること。画面に出す操作を選ぶために使う */
      abilities,
    };
  }),
  getTeams: publicProcedure.input(contestIdSchema).query(async ({ ctx, input }) => {
    // チーム名・色は開始前でも表示してよい
    await requireContest(ctx.prisma, ctx.user, input.contestId, 'viewOverview');
    return await ctx.prisma.team.findMany({
      where: { contestId: input.contestId },
      select: { id: true, name: true, color: true },
    });
  }),
  getStandings: publicProcedure.input(contestIdSchema).query(async ({ ctx, input }) => {
    const { contest } = await requireContest(ctx.prisma, ctx.user, input.contestId, 'viewContent');
    return await getStandings(ctx.prisma, contest.id);
  }),
});
