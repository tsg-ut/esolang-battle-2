import { contestIdSchema, problemIdSchema } from '@esolang-battle/common';
import { findAllProblems, findProblemById } from '@esolang-battle/db';

import { requireContest } from '../authorization/contest';
import { publicProcedure, router } from '../trpc';

export const problemRouter = router({
  getProblem: publicProcedure.input(problemIdSchema).query(async ({ ctx, input }) => {
    const problem = await findProblemById(ctx.prisma, input.problemId);
    if (!problem) return null;

    await requireContest(ctx.prisma, ctx.user, problem.contestId, 'viewContent');

    let languages = problem.acceptedLanguages;
    if (languages.length === 0) {
      const { findAllLanguages } = await import('@esolang-battle/db');
      languages = await findAllLanguages(ctx.prisma);
    }

    return {
      id: problem.id,
      title: problem.title,
      problemStatement: problem.problemStatement,
      contestId: problem.contestId,
      testCases: problem.testCases
        .filter((tc) => tc.isSample)
        .map((tc) => ({
          id: tc.id,
          input: tc.input ? Buffer.from(tc.input).toString('utf8') : '',
          output: tc.output ? Buffer.from(tc.output).toString('utf8') : '',
        })),
      acceptedLanguages: languages.map((lang) => ({
        id: lang.id,
        name: lang.name,
        description: lang.description,
        dockerImageId: lang.dockerImageId,
      })),
    };
  }),
  // contestId を省略できると、見られない・開始前のコンテストの問題まで返してしまうため必須にする
  listProblems: publicProcedure.input(contestIdSchema).query(async ({ ctx, input }) => {
    await requireContest(ctx.prisma, ctx.user, input.contestId, 'viewContent');
    const problems = await findAllProblems(ctx.prisma, input.contestId);
    return problems.map((p) => ({
      id: p.id,
      contestId: p.contestId,
      title: p.title,
      problemStatement: p.problemStatement,
    }));
  }),
});
