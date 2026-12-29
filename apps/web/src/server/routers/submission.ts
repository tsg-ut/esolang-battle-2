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

import { requireContest } from '../authorization/contest';
import { visibleSubmissions, visibleSubmissionsAcrossContests } from '../authorization/submission';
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
  const visible = input.contestId
    ? visibleSubmissions(
        ctx.user,
        await requireContest(ctx.prisma, ctx.user, input.contestId, 'viewContent')
      )
    : visibleSubmissionsAcrossContests(ctx.user);

  const { items, total } = await findSubmissions(ctx.prisma, visible, input);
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
      const target = await ctx.prisma.submission.findUnique({
        where: { id: input.submissionId },
        select: { problem: { select: { contestId: true } } },
      });
      if (!target) return null;

      const access = await requireContest(
        ctx.prisma,
        ctx.user,
        target.problem.contestId,
        'viewContent'
      );
      const submission = await findSubmissionDetail(
        ctx.prisma,
        visibleSubmissions(ctx.user, access),
        input.submissionId
      );
      if (!submission) return null;

      const result = {
        id: submission.id,
        user: {
          id: submission.user.id,
          name: submission.user.name,
          image: getAvatarUrl(submission.user.id, !!submission.user.image),
        },
        codeText: submission.codeText,
        codeBase64: submission.codeBase64,
        isBinary: submission.isBinary,
        codeLength: submission.codeLength,
        score: submission.score,
        status: submission.status,
        message: submission.message,
        submittedAt: submission.submittedAt,
        inTime: isInContestTime(access.contest, submission.submittedAt),
        language: {
          id: submission.language.id,
          name: submission.language.name,
          description: submission.language.description,
        },
        problem: {
          id: submission.problem.id,
          title: submission.problem.title,
        },
        executions: submission.executions.map((e) => {
          // サンプル以外のケースは、開催中は結果と実行時間だけを返す。出力やチェッカーの
          // メッセージからも、入力や期待する出力が分かるため含めない
          const isHidden = !access.abilities.viewHiddenCases && !e.testcase.isSample;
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
      await requireContest(ctx.prisma, ctx.user, input.contestId, 'viewContent');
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
    // 見られない・開始前のコンテストには提出できない (スタッフはテストのため許可)。終了後の提出と、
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
    await requireContest(ctx.prisma, ctx.user, problem.contest.id, 'submit');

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
