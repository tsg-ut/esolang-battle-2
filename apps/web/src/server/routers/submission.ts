import { getAvatarUrl } from '@/utils/user';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import {
  MAX_CODE_SIZE,
  isInContestTime,
  restSubmissionFilterSchema,
  submissionFilterSchema,
  submissionIdSchema,
  submissionSummarySchema,
  submitCodeSchema,
  submittableLanguageSchema,
  testCodeSchema,
} from '@esolang-battle/common';
import {
  createSubmission,
  findAllLanguages,
  findSubmissionDetail,
  findSubmissions,
} from '@esolang-battle/db';

import { ensureContestAccess } from '../function/contest';
import { acquireExecutionSlot, releaseExecutionSlot } from '../function/executionSlot';
import { getSubmittableLanguageIdsForTeam } from '../function/getSubmittableLanguages';
import { submissionQueue, testQueue, testQueueEvents } from '../queue';
import { Context, protectedProcedure, publicProcedure, router } from '../trpc';

const submissionListSchema = z.object({
  items: z.array(submissionSummarySchema),
  total: z.number(),
});

/** 閲覧できる範囲に絞って提出の一覧を返す (画面用と REST API 用で共通) */
async function listSubmissions(
  ctx: Context & { user: NonNullable<Context['user']> },
  input: z.infer<typeof submissionFilterSchema>
) {
  const contestId = input?.contestId;

  // 1. アクセス制限の適用
  if (contestId) {
    await ensureContestAccess(ctx.prisma, contestId, ctx.user);
  } else if (!ctx.user.isAdmin) {
    // コンテストIDがない場合、一般ユーザーは自分の提出のみに制限
    input = { ...input, userId: ctx.user.id };
  }

  // 2. フィルタの構築
  const filter = { ...input };

  if (contestId) {
    const contest = await ctx.prisma.contest.findUnique({
      where: { id: contestId },
    });
    const isOver = contest ? new Date() > new Date(contest.endAt) : false;
    const isAdmin = !!ctx.user.isAdmin;

    if (!isAdmin && !isOver) {
      // コンテスト中は自チームの提出のみ表示。チームに所属していない人には自分の提出だけを見せる
      const myTeam = ctx.user.teams.find((t: any) => t.contestId === contestId);

      if (myTeam && (filter.teamId || !filter.userId)) {
        filter.teamId = myTeam.id;
      } else {
        filter.teamId = undefined;
        filter.userId = ctx.user.id;
      }
    }
  }

  // 3. 取得とアバター変換
  const { items, total } = await findSubmissions(ctx.prisma, filter);
  return {
    items: items.map((s) => ({
      ...s,
      inTime: isInContestTime(s.problem.contest, s.submittedAt),
      submittedAt: s.submittedAt.toISOString(),
      user: {
        ...s.user,
        image: getAvatarUrl(s.user.id, !!s.user.image),
      },
    })),
    total,
  };
}

export const submissionRouter = router({
  getSubmissions: protectedProcedure
    .input(submissionFilterSchema)
    .output(submissionListSchema)
    .query(({ ctx, input }) => listSubmissions(ctx, input)),
  getSubmissionsRest: protectedProcedure
    .meta({
      openapi: {
        method: 'GET',
        path: '/submissions',
        summary: '提出一覧の取得',
        description: 'フィルタ条件に一致する提出の一覧を取得します。',
        protect: true,
      },
    })
    .input(restSubmissionFilterSchema)
    .output(submissionListSchema)
    .query(({ ctx, input }) => listSubmissions(ctx, input)),
  getLanguages: publicProcedure.query(async ({ ctx }) => {
    return await findAllLanguages(ctx.prisma);
  }),
  getLanguage: publicProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
    return await ctx.prisma.language.findUnique({
      where: { id: input.id },
    });
  }),
  getSubmissionDetail: protectedProcedure
    .input(submissionIdSchema)
    .query(async ({ ctx, input }) => {
      const submission = (await findSubmissionDetail(ctx.prisma, input.submissionId)) as any;
      if (!submission) return null;

      const contestId = submission.problem?.contestId;
      if (contestId) {
        await ensureContestAccess(ctx.prisma, contestId, ctx.user);
      }

      const contest = submission.problem?.contest;
      const isOver = contest ? new Date() > new Date(contest.endAt) : false;
      const isAdmin = !!ctx.user.isAdmin;
      const isOwner = submission.userId === ctx.user.id;

      const submitterTeam = submission.user?.teams?.find((t: any) => t.contestId === contestId);
      const myTeam = ctx.user.teams?.find((t: any) => t.contestId === contestId);
      const isTeammate = !!(submitterTeam && myTeam && submitterTeam.id === myTeam.id);

      if (!isAdmin && !isOver && !isOwner && !isTeammate) return null;

      // 1. 基本情報の構築
      const result = {
        id: submission.id,
        user: {
          id: submission.user.id,
          name: submission.user.name,
          image: getAvatarUrl(submission.user.id, !!submission.user.image),
        },
        codeText: submission.codeText as string | null,
        codeBase64: submission.codeBase64 as string,
        isBinary: !!submission.isBinary,
        codeLength: submission.codeLength,
        score: submission.score,
        status: submission.status,
        message: submission.message,
        submittedAt: submission.submittedAt,
        inTime: contest ? isInContestTime(contest, submission.submittedAt) : true,
        language: {
          id: submission.language.id,
          name: submission.language.name,
          description: submission.language.description,
        },
        problem: {
          id: submission.problem.id,
          title: submission.problem.title,
        },
        executions: submission.executions.map((e: any) => {
          // サンプル以外のケースは、開催中は結果と実行時間だけを返す。出力やチェッカーの
          // メッセージからも、入力や期待する出力が分かるため含めない
          const isHidden = !isAdmin && !isOver && !e.testcase.isSample;
          const text = (bytes: Uint8Array | null) =>
            isHidden || !bytes ? '' : Buffer.from(bytes).toString('utf8');

          return {
            testcaseId: e.testcaseId,
            status: e.status,
            isHidden,
            stdout: text(e.stdout),
            stderr: text(e.stderr),
            message: isHidden ? null : e.message,
            executionTime: e.executionTime,
            executedAt: e.executedAt,
            testcase: {
              id: e.testcase.id,
              input: text(e.testcase.input),
              output: text(e.testcase.output),
              isSample: e.testcase.isSample,
            },
          };
        }),
      };

      return result;
    }),
  testCode: protectedProcedure.input(testCodeSchema).mutation(async ({ ctx, input }) => {
    // 1. サイズ制限のチェック
    const codeBuffer = input.isBase64 ? Buffer.from(input.code, 'base64') : Buffer.from(input.code);
    if (codeBuffer.length > MAX_CODE_SIZE) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Code size exceeds limit of ${MAX_CODE_SIZE / 1024 / 1024}MB`,
      });
    }

    const slotId = await acquireExecutionSlot('test', ctx.user.id);
    try {
      const job = await testQueue.add('runTest', input);
      const result = (await job.waitUntilFinished(testQueueEvents)) as any;

      return {
        ...result,
        stdout: result.stdout ? Buffer.from(result.stdout).toString('utf8') : '',
        stderr: result.stderr ? Buffer.from(result.stderr).toString('utf8') : '',
      };
    } finally {
      await releaseExecutionSlot('test', ctx.user.id, slotId);
    }
  }),
  getSubmittableLanguageIdsForTeam: protectedProcedure
    .input(submittableLanguageSchema)
    .query(async ({ ctx, input }) => {
      // 盤面の言語構成が分かるため、開始前は管理者以外に返さない
      await ensureContestAccess(ctx.prisma, input.contestId, ctx.user);
      return await getSubmittableLanguageIdsForTeam(ctx.prisma, input.teamId, input.contestId);
    }),
  submitCode: protectedProcedure.input(submitCodeSchema).mutation(async ({ ctx, input }) => {
    // 1. サイズ制限のチェック
    const codeBuffer = input.isBase64 ? Buffer.from(input.code, 'base64') : Buffer.from(input.code);
    if (codeBuffer.length > MAX_CODE_SIZE) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Code size exceeds limit of ${MAX_CODE_SIZE / 1024 / 1024}MB`,
      });
    }

    // 2. 提出できる条件のチェック
    // 非公開・開始前のコンテストには提出できない (管理者はテストのため許可)。終了後の提出と、
    // チームに所属していない人の提出は受け付けるが、盤面・順位表には反映されない
    const problem = await ctx.prisma.problem.findUnique({
      where: { id: input.problemId },
      select: {
        contest: { select: { id: true, startAt: true, endAt: true } },
        acceptedLanguages: { select: { id: true } },
      },
    });
    if (!problem) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Problem not found' });
    }
    await ensureContestAccess(ctx.prisma, problem.contest.id, ctx.user);

    // 言語を指定していない問題では、すべての言語を使える
    const { acceptedLanguages } = problem;
    const isAcceptedLanguage =
      acceptedLanguages.length > 0
        ? acceptedLanguages.some(({ id }) => id === input.languageId)
        : (await ctx.prisma.language.count({ where: { id: input.languageId } })) > 0;
    if (!isAcceptedLanguage) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'この問題では選択した言語を使えません',
      });
    }

    const slotId = await acquireExecutionSlot('submission', ctx.user.id);
    try {
      const submission = await createSubmission(ctx.prisma, {
        ...input,
        userId: ctx.user.id,
      });
      // 実行枠は判定の完了後にワーカーが解放する
      await submissionQueue.add('evaluate', {
        submissionId: submission.id,
        userId: ctx.user.id,
        slotId,
      });
      return {
        ...submission,
        inTime: isInContestTime(problem.contest, submission.submittedAt),
        contestEndAt: problem.contest.endAt.toISOString(),
      };
    } catch (err) {
      await releaseExecutionSlot('submission', ctx.user.id, slotId);
      throw err;
    }
  }),
});
