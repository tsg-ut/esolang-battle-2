import { TRPCError } from '@trpc/server';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

import {
  BoardConfig,
  BoardConfigSchemas,
  BoardState,
  BoardType,
  MAX_CODE_SIZE,
  contestSettingsSchema,
  listInContestSchema,
  listProblemsSchema,
  newPasswordSchema,
  updateUserTeamSchema,
  upsertLanguageSchema,
  upsertProblemSchema,
  upsertTeamSchema,
  upsertTestCaseSchema,
} from '@esolang-battle/common';
import { Prisma, deleteProblem, deleteTestCase, upsertTestCase } from '@esolang-battle/db';

import { manageableContests, requireContest } from '../authorization/contest';
import {
  assertCanBecomeRoot,
  copyTeams,
  saveTeam,
  setUserTeams,
} from '../authorization/membership';
import {
  findRestrictedScheduleChange,
  getContestVisibility,
  toVisibilityColumns,
} from '../authorization/policy';
import {
  boardContests,
  problemContests,
  submissionContests,
  teamContests,
  testCaseContests,
} from '../authorization/targets';
import { getBoardReferences } from '../function/boardConfig';
import { copyProblems } from '../function/copyProblems';
import { submissionQueue } from '../queue';
import { contestProcedure, managedListProcedure, rootProcedure, router } from '../trpc';

const toContestColumns = ({ visibility, ...data }: z.infer<typeof contestSettingsSchema>) => ({
  ...data,
  ...toVisibilityColumns(visibility),
});

/** 複製元の問題かチームの ID と、複製先のコンテストの ID。元と先の両方で管理する権限が必要 */
const copySchema = z.object({
  ids: z.array(z.number()).min(1).max(100),
  contestId: z.number(),
});

/** 問題やチームを別のコンテストに移すと、提出や権限の範囲が変わるため、受け付けない */
function assertSameContest(contestIds: number[]) {
  if (contestIds.length > 1) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: '別のコンテストには移せません。複製してください',
    });
  }
}

/** ほかのデータから参照されていて消せないときに、理由の分かるエラーにする */
async function refuseIfInUse<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: '提出、テストケース、チームなどのデータが残っているため、削除できません',
      });
    }
    throw err;
  }
}

export const adminRouter = router({
  // Logs
  adminGetLogs: managedListProcedure
    .input(z.object({ page: z.number().int().min(1), pageSize: z.number().int().min(1).max(100) }))
    .query(async ({ ctx, input }) => {
      // Tester は見られない。コンテストに属さない操作 (利用者の変更など) は Root だけが見られる
      const contests = await ctx.prisma.contest.findMany({
        where: manageableContests(ctx.user),
        select: { id: true },
      });
      if (!ctx.user.isAdmin && contests.length === 0) throw new TRPCError({ code: 'FORBIDDEN' });
      const where = ctx.user.isAdmin ? {} : { contestId: { in: contests.map(({ id }) => id) } };
      const [items, total] = await Promise.all([
        ctx.prisma.adminLog.findMany({
          where,
          orderBy: { id: 'desc' },
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
        }),
        ctx.prisma.adminLog.count({ where }),
      ]);
      return {
        items: items.map((item) => ({ ...item, input: JSON.stringify(item.input) })),
        total,
      };
    }),

  // Users
  adminGetUsers: rootProcedure.query(async ({ ctx }) => {
    return await ctx.prisma.user.findMany({
      orderBy: { id: 'asc' },
      select: { id: true, name: true, isAdmin: true, teams: true },
    });
  }),
  adminGetUser: rootProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
    const { findUserByIdWithTeams } = await import('@esolang-battle/db');
    const user = await findUserByIdWithTeams(ctx.prisma, input.id);
    if (!user) throw new Error('User not found');
    return {
      id: user.id,
      name: user.name || '',
      isAdmin: Boolean(user.isAdmin),
      teams: user.teams.map((t) => ({
        id: t.id,
        name: t.name,
        color: t.color,
        contestId: t.contestId,
      })),
      teamIds: user.teams.map((t) => t.id),
    };
  }),
  adminCreateUser: rootProcedure
    .input(
      z.object({
        email: z.email(),
        name: z.string(),
        password: newPasswordSchema,
        isAdmin: z.boolean(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { registerUser } = await import('@esolang-battle/db');
      const user = await registerUser(ctx.prisma, input.email, input.name, input.password);
      if (input.isAdmin) {
        await ctx.prisma.user.update({ where: { id: user.id }, data: { isAdmin: true } });
      }
      return user;
    }),
  adminUpdateUser: rootProcedure
    .input(
      z.object({
        id: z.string(),
        email: z.email().optional(),
        name: z.string().optional(),
        isAdmin: z.boolean().optional(),
        password: newPasswordSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, password, ...data } = input;
      let passwordHash = undefined;
      if (password) {
        const bcrypt = await import('bcryptjs');
        passwordHash = await bcrypt.hash(password, 10);
      }
      return await ctx.prisma.$transaction(async (tx) => {
        if (data.isAdmin) await assertCanBecomeRoot(tx, id);
        return await tx.user.update({
          where: { id },
          data: {
            ...data,
            password: passwordHash,
          },
          select: { id: true, name: true, isAdmin: true },
        });
      });
    }),
  adminUpdateUserTeam: rootProcedure
    .input(updateUserTeamSchema)
    .mutation(async ({ ctx, input }) => {
      await setUserTeams(ctx.prisma, input.userId, input.teamIds);
      return { success: true };
    }),
  adminDeleteUser: rootProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return await ctx.prisma.user.delete({
        where: { id: input.id },
        select: { id: true },
      });
    }),
  adminDeleteUsers: rootProcedure
    .input(z.object({ ids: z.array(z.string()) }))
    .mutation(async ({ ctx, input }) => {
      return await ctx.prisma.user.deleteMany({ where: { id: { in: input.ids } } });
    }),

  // Contests
  adminGetContests: managedListProcedure.query(async ({ ctx }) => {
    const [contests, manageable] = await Promise.all([
      ctx.prisma.contest.findMany({ where: ctx.managedContests, orderBy: { id: 'asc' } }),
      ctx.prisma.contest.findMany({ where: manageableContests(ctx.user), select: { id: true } }),
    ]);
    const manageableIds = new Set(manageable.map(({ id }) => id));
    return contests.map((contest) => ({
      ...contest,
      visibility: getContestVisibility(contest),
      canManage: manageableIds.has(contest.id),
    }));
  }),
  adminGetContest: contestProcedure(
    'viewManagement',
    z.object({ id: z.number() }),
    (_prisma, input) => [input.id]
  ).query(async ({ ctx, input }) => {
    const { abilities } = await requireContest(ctx.prisma, ctx.user, input.id, 'viewManagement');
    const contest = await ctx.prisma.contest.findUniqueOrThrow({ where: { id: input.id } });
    return { ...contest, visibility: getContestVisibility(contest), abilities };
  }),
  adminCreateContest: rootProcedure
    .input(contestSettingsSchema)
    .mutation(
      async ({ ctx, input }) => await ctx.prisma.contest.create({ data: toContestColumns(input) })
    ),
  adminUpdateContest: contestProcedure(
    'manage',
    contestSettingsSchema.extend({ id: z.number() }),
    (_prisma, input) => [input.id]
  ).mutation(async ({ ctx, input }) => {
    const { id, ...data } = input;
    return await ctx.prisma.$transaction(async (tx) => {
      // 確かめてから保存するまでの間に、別の変更が入らないようにする
      await tx.$queryRaw`SELECT id FROM "Contest" WHERE id = ${id} FOR UPDATE`;
      const { abilities } = await requireContest(tx, ctx.user, id, 'manage');
      if (!abilities.administer) {
        const before = await tx.contest.findUniqueOrThrow({ where: { id } });
        const reason = findRestrictedScheduleChange(
          { ...before, visibility: getContestVisibility(before) },
          data
        );
        if (reason) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: `次の変更は、全体の管理者だけができます: ${reason}`,
          });
        }
      }
      return await tx.contest.update({ where: { id }, data: toContestColumns(data) });
    });
  }),
  adminDeleteContest: contestProcedure(
    'administer',
    z.object({ id: z.number() }),
    (_prisma, input) => [input.id]
  ).mutation(
    async ({ ctx, input }) =>
      await refuseIfInUse(ctx.prisma.contest.delete({ where: { id: input.id } }))
  ),
  adminDeleteContests: contestProcedure(
    'administer',
    z.object({ ids: z.array(z.number()) }),
    (_prisma, input) => input.ids
  ).mutation(
    async ({ ctx, input }) =>
      await refuseIfInUse(ctx.prisma.contest.deleteMany({ where: { id: { in: input.ids } } }))
  ),

  // Teams
  adminGetTeams: managedListProcedure
    .input(listInContestSchema.optional())
    .query(async ({ ctx, input }) => {
      const teams = await ctx.prisma.team.findMany({
        where: { contestId: input?.contestId, contest: ctx.managedContests },
        orderBy: { id: 'asc' },
        include: { contest: true },
      });
      return teams.map((t) => ({
        ...t,
        contestName: t.contest.name,
      }));
    }),
  adminGetTeam: contestProcedure('viewManagement', z.object({ id: z.number() }), (prisma, input) =>
    teamContests(prisma, [input.id])
  ).query(async ({ ctx, input }) => {
    const team = await ctx.prisma.team.findUnique({
      where: { id: input.id },
      include: { contest: true, users: { select: { id: true, name: true } } },
    });
    if (!team) throw new Error('Team not found');
    return {
      ...team,
      contestName: team.contest.name,
      userIds: team.users.map((u) => u.id),
    };
  }),
  adminUpsertTeam: contestProcedure('manage', upsertTeamSchema, async (prisma, input) => [
    ...(input.id ? await teamContests(prisma, [input.id]) : []),
    input.contestId,
  ]).mutation(async ({ ctx, input }) => {
    assertSameContest(ctx.contestIds);
    const { id, ...data } = input;
    return await saveTeam(ctx.prisma, id, data);
  }),
  adminCopyTeams: contestProcedure(
    'manage',
    copySchema,
    async (prisma, input) => [...(await teamContests(prisma, input.ids)), input.contestId],
    (input) => input.contestId
  ).mutation(async ({ ctx, input }) => await copyTeams(ctx.prisma, input.ids, input.contestId)),
  adminDeleteTeam: contestProcedure('manage', z.object({ id: z.number() }), (prisma, input) =>
    teamContests(prisma, [input.id])
  ).mutation(async ({ ctx, input }) => {
    return await refuseIfInUse(ctx.prisma.team.delete({ where: { id: input.id } }));
  }),
  adminDeleteTeams: contestProcedure(
    'manage',
    z.object({ ids: z.array(z.number()) }),
    (prisma, input) => teamContests(prisma, input.ids)
  ).mutation(async ({ ctx, input }) => {
    return await refuseIfInUse(ctx.prisma.team.deleteMany({ where: { id: { in: input.ids } } }));
  }),

  // Languages
  adminGetLanguages: rootProcedure.query(async ({ ctx }) => {
    return await ctx.prisma.language.findMany({ orderBy: { id: 'asc' } });
  }),
  adminGetLanguage: rootProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ ctx, input }) => {
      return await ctx.prisma.language.findUnique({ where: { id: input.id } });
    }),
  adminUpsertLanguage: rootProcedure
    .input(upsertLanguageSchema)
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      if (id) {
        return await ctx.prisma.language.update({ where: { id }, data });
      } else {
        return await ctx.prisma.language.create({ data });
      }
    }),
  adminDeleteLanguage: rootProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      return await ctx.prisma.language.delete({ where: { id: input.id } });
    }),
  adminDeleteLanguages: rootProcedure
    .input(z.object({ ids: z.array(z.number()) }))
    .mutation(async ({ ctx, input }) => {
      return await ctx.prisma.language.deleteMany({ where: { id: { in: input.ids } } });
    }),

  // Problems
  adminGetProblems: managedListProcedure
    .input(listProblemsSchema.optional())
    .query(async ({ ctx, input }) => {
      const problems = await ctx.prisma.problem.findMany({
        where: { contestId: input?.contestId, contest: ctx.managedContests },
        orderBy: { id: 'asc' },
        include: { contest: true },
      });
      return problems.map((p) => ({
        id: p.id,
        contestId: p.contestId,
        contestName: p.contest.name,
        title: p.title,
        problemStatement: p.problemStatement,
      }));
    }),
  adminGetProblem: contestProcedure(
    'viewManagement',
    z.object({ id: z.number() }),
    (prisma, input) => problemContests(prisma, [input.id])
  ).query(async ({ ctx, input }) => {
    const problem = await ctx.prisma.problem.findUnique({
      where: { id: input.id },
      include: { contest: true, acceptedLanguages: true },
    });
    if (!problem) throw new Error('Problem not found');
    return {
      ...problem,
      checkerConfig: problem.checkerConfig as any,
      aggregatorConfig: problem.aggregatorConfig as any,
      contestName: problem.contest.name,
    };
  }),
  adminUpdateProblemLanguages: contestProcedure(
    'manage',
    z.object({ problemId: z.number(), languageIds: z.array(z.number()) }),
    (prisma, input) => problemContests(prisma, [input.problemId])
  ).mutation(async ({ ctx, input }) => {
    return await ctx.prisma.problem.update({
      where: { id: input.problemId },
      data: {
        acceptedLanguages: {
          set: input.languageIds.map((id) => ({ id })),
        },
      },
    });
  }),
  adminUpsertProblem: contestProcedure(
    'manage',
    upsertProblemSchema.extend({ languageIds: z.array(z.number()).optional() }),
    async (prisma, input) => [
      ...(input.id ? await problemContests(prisma, [input.id]) : []),
      input.contestId,
    ]
  ).mutation(async ({ ctx, input }) => {
    assertSameContest(ctx.contestIds);
    const { id, languageIds, ...data } = input;
    const problem = id
      ? await ctx.prisma.problem.update({
          where: { id },
          data: {
            ...data,
            acceptedLanguages: languageIds ? { set: languageIds.map((id) => ({ id })) } : undefined,
          },
        })
      : await ctx.prisma.problem.create({
          data: {
            ...data,
            acceptedLanguages: languageIds
              ? { connect: languageIds.map((id) => ({ id })) }
              : undefined,
          },
        });
    return problem;
  }),
  adminCopyProblems: contestProcedure(
    'manage',
    copySchema,
    async (prisma, input) => [...(await problemContests(prisma, input.ids)), input.contestId],
    (input) => input.contestId
  ).mutation(async ({ ctx, input }) => await copyProblems(ctx.prisma, input.ids, input.contestId)),
  adminDeleteProblem: contestProcedure('manage', z.object({ id: z.number() }), (prisma, input) =>
    problemContests(prisma, [input.id])
  ).mutation(async ({ ctx, input }) => {
    return await refuseIfInUse(deleteProblem(ctx.prisma, input.id));
  }),
  adminDeleteProblems: contestProcedure(
    'manage',
    z.object({ ids: z.array(z.number()) }),
    (prisma, input) => problemContests(prisma, input.ids)
  ).mutation(async ({ ctx, input }) => {
    return await refuseIfInUse(ctx.prisma.problem.deleteMany({ where: { id: { in: input.ids } } }));
  }),

  // TestCases
  adminGetTestCases: managedListProcedure
    .input(z.object({ problemId: z.number().optional() }))
    .query(async ({ ctx, input }) => {
      const testCases = await ctx.prisma.testCase.findMany({
        where: { problemId: input.problemId, problem: { contest: ctx.managedContests } },
        orderBy: { id: 'asc' },
      });

      return testCases.map((tc) => ({
        ...tc,
        input: tc.input ? Buffer.from(tc.input).toString('utf8') : '',
        output: tc.output ? Buffer.from(tc.output).toString('utf8') : '',
      }));
    }),
  adminGetTestCase: contestProcedure(
    'viewManagement',
    z.object({ id: z.number() }),
    (prisma, input) => testCaseContests(prisma, [input.id])
  ).query(async ({ ctx, input }) => {
    const { findTestCaseById } = await import('@esolang-battle/db');
    const testCase = await findTestCaseById(ctx.prisma, input.id);
    if (!testCase) throw new Error('TestCase not found');
    return {
      ...testCase,
      input: testCase.input ? Buffer.from(testCase.input).toString('utf8') : '',
      output: testCase.output ? Buffer.from(testCase.output).toString('utf8') : '',
    };
  }),
  adminUpsertTestCase: contestProcedure('manage', upsertTestCaseSchema, async (prisma, input) => [
    ...(input.id ? await testCaseContests(prisma, [input.id]) : []),
    ...(await problemContests(prisma, [input.problemId])),
  ]).mutation(async ({ ctx, input }) => {
    assertSameContest(ctx.contestIds);
    return await upsertTestCase(ctx.prisma, input);
  }),
  adminDeleteTestCase: contestProcedure('manage', z.object({ id: z.number() }), (prisma, input) =>
    testCaseContests(prisma, [input.id])
  ).mutation(async ({ ctx, input }) => {
    return await deleteTestCase(ctx.prisma, input.id);
  }),
  adminDeleteTestCases: contestProcedure(
    'manage',
    z.object({ ids: z.array(z.number()) }),
    (prisma, input) => testCaseContests(prisma, input.ids)
  ).mutation(async ({ ctx, input }) => {
    return await ctx.prisma.testCase.deleteMany({ where: { id: { in: input.ids } } });
  }),

  // Board
  adminGetBoards: managedListProcedure.query(async ({ ctx }) => {
    const boards = await ctx.prisma.board.findMany({
      where: { contest: ctx.managedContests },
      orderBy: { id: 'asc' },
      include: { contest: true },
    });
    return boards.map((b) => ({
      ...b,
      contestName: b.contest.name,
    }));
  }),
  adminGetBoardByContestId: contestProcedure(
    'viewManagement',
    z.object({ contestId: z.number() }),
    (_prisma, input) => [input.contestId]
  ).query(async ({ ctx, input }) => {
    const board = await ctx.prisma.board.findUnique({
      where: { contestId: input.contestId },
      include: { contest: true },
    });
    if (!board) return null;
    return {
      ...board,
      config: board.config as unknown as BoardConfig,
      state: board.state as unknown as BoardState,
      contestName: board.contest.name,
    };
  }),
  adminGetBoard: contestProcedure('viewManagement', z.object({ id: z.number() }), (prisma, input) =>
    boardContests(prisma, [input.id])
  ).query(async ({ ctx, input }) => {
    const board = await ctx.prisma.board.findUnique({
      where: { id: input.id },
      include: { contest: true },
    });
    if (!board) throw new Error('Board not found');
    return {
      ...board,
      config: board.config as unknown as BoardConfig,
      state: board.state as unknown as BoardState,
      contestName: board.contest.name,
    };
  }),
  adminUpsertBoard: contestProcedure(
    'manage',
    z.object({
      id: z.number().nullable(),
      contestId: z.number(),
      type: z.string(),
      config: z.any(),
      // 省略すると変えない。直接の編集は結果の書き換えになるため、Root だけができる
      state: z.any().optional(),
    }),
    async (prisma, input) => [
      ...(input.id ? await boardContests(prisma, [input.id]) : []),
      input.contestId,
    ]
  ).mutation(async ({ ctx, input }) => {
    assertSameContest(ctx.contestIds);
    const { id, contestId } = input;
    const data = { type: input.type, config: input.config };

    // ボード種別ごとのスキーマで config を検証する
    const boardType = BoardType.safeParse(data.type);
    if (!boardType.success) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: `Unknown board type: ${data.type}` });
    }
    const parsed = BoardConfigSchemas[boardType.data].safeParse(data.config);
    if (!parsed.success) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message:
          'Invalid board config:\n' +
          parsed.error.issues
            .map((issue) => `- ${issue.path.join('.') || '(root)'}: ${issue.message}`)
            .join('\n'),
      });
    }

    const references = getBoardReferences(boardType.data, parsed.data as BoardConfig);
    const [teams, problems] = await Promise.all([
      ctx.prisma.team.findMany({ where: { contestId }, select: { id: true } }),
      ctx.prisma.problem.findMany({ where: { contestId }, select: { id: true } }),
    ]);
    const findUnknown = (ids: number[], rows: { id: number }[]) =>
      [...new Set(ids)].filter((id) => !rows.some((row) => row.id === id));
    const unknownTeams = findUnknown(references.teamIds, teams);
    const unknownProblems = findUnknown(references.problemIds, problems);
    if (unknownTeams.length > 0 || unknownProblems.length > 0) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message:
          'このコンテストにないチームか問題を参照しています。' +
          `チーム: ${unknownTeams.join(', ') || 'なし'}、問題: ${unknownProblems.join(', ') || 'なし'}`,
      });
    }

    const before = id ? await ctx.prisma.board.findUniqueOrThrow({ where: { id } }) : null;
    const { state } = input;
    if (state !== undefined && !isDeepStrictEqual(state, before?.state ?? {})) {
      await requireContest(ctx.prisma, ctx.user, contestId, 'administer');
    }

    // state を変えないときは書かない。確かめている間に worker が更新した盤面を、古い内容に戻さないため
    return id
      ? await ctx.prisma.board.update({ where: { id }, data: { ...data, state } })
      : await ctx.prisma.board.create({ data: { ...data, contestId, state: state ?? {} } });
  }),
  adminRecalculateBoard: contestProcedure(
    'manage',
    z.object({ boardId: z.number() }),
    (prisma, input) => boardContests(prisma, [input.boardId])
  ).mutation(async ({ ctx, input }) => {
    const { recalculateBoardAction } = await import('../function/board');
    return await recalculateBoardAction(ctx.prisma, input.boardId);
  }),

  // Submissions
  adminGetSubmissions: managedListProcedure.query(async ({ ctx }) => {
    const subs = await ctx.prisma.submission.findMany({
      where: { problem: { contest: ctx.managedContests } },
      orderBy: { id: 'desc' },
      include: {
        problem: { include: { contest: true } },
        language: true,
        user: { select: { id: true, name: true } },
      },
    });
    return subs.map((s) => ({
      ...s,
      code: s.code ? Buffer.from(s.code).toString('utf8') : '',
      contestName: s.problem.contest.name,
      problemTitle: s.problem.title,
      languageName: s.language.name,
      userName: s.user.name,
    }));
  }),
  adminGetSubmission: contestProcedure(
    'viewManagement',
    z.object({ id: z.number() }),
    (prisma, input) => submissionContests(prisma, [input.id])
  ).query(async ({ ctx, input }) => {
    const sub = await ctx.prisma.submission.findUnique({
      where: { id: input.id },
      include: {
        problem: { include: { contest: true } },
        language: true,
        user: { select: { id: true, name: true } },
      },
    });
    if (!sub) throw new Error('Submission not found');
    return {
      ...sub,
      code: sub.code ? Buffer.from(sub.code).toString('utf8') : '',
      contestName: sub.problem.contest.name,
    };
  }),
  adminDeleteSubmission: contestProcedure(
    'administer',
    z.object({ id: z.number() }),
    (prisma, input) => submissionContests(prisma, [input.id])
  ).mutation(async ({ ctx, input }) => {
    // executions を先に削除
    await ctx.prisma.execution.deleteMany({ where: { submissionId: input.id } });
    return await ctx.prisma.submission.delete({
      where: { id: input.id },
    });
  }),
  adminDeleteSubmissions: contestProcedure(
    'administer',
    z.object({ ids: z.array(z.number()) }),
    (prisma, input) => submissionContests(prisma, input.ids)
  ).mutation(async ({ ctx, input }) => {
    await ctx.prisma.execution.deleteMany({ where: { submissionId: { in: input.ids } } });
    return await ctx.prisma.submission.deleteMany({
      where: { id: { in: input.ids } },
    });
  }),
  adminUpdateSubmission: contestProcedure(
    'administer',
    z.object({
      id: z.number(),
      userId: z.string().optional(),

      submittedAt: z.coerce.date().optional(),
      status: z.enum(['AC', 'WA', 'TLE', 'RE', 'WJ', 'IE']).optional(),
      score: z.number().nullable().optional(),
      code: z.string().optional(),
      languageId: z.number().optional(),
      problemId: z.number().optional(),
      teamId: z.number().nullable().optional(), // 提出したときのチーム
    }),
    async (prisma, input) => [
      ...(await submissionContests(prisma, [input.id])),
      ...(input.problemId ? await problemContests(prisma, [input.problemId]) : []),
    ]
  ).mutation(async ({ ctx, input }) => {
    const { id, code, ...data } = input;
    const codeBuffer = code !== undefined ? Buffer.from(code as string) : undefined;

    if (codeBuffer && codeBuffer.length > MAX_CODE_SIZE) {
      throw new Error(`Code size exceeds limit of ${MAX_CODE_SIZE / 1024 / 1024}MB`);
    }

    if (data.teamId) {
      const contest = await ctx.prisma.contest.findFirst({
        where: {
          teams: { some: { id: data.teamId } },
          problems: {
            some: data.problemId ? { id: data.problemId } : { submissions: { some: { id } } },
          },
        },
        select: { id: true },
      });
      if (!contest) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: '提出と同じコンテストのチームを指定してください',
        });
      }
    }

    return await ctx.prisma.submission.update({
      where: { id },
      data: {
        ...data,
        code: codeBuffer,
        codeLength: codeBuffer ? codeBuffer.length : undefined,
      },
    });
  }),
  adminRejudgeSubmissions: contestProcedure(
    'manage',
    z.object({ ids: z.array(z.number()) }),
    (prisma, input) => submissionContests(prisma, input.ids)
  ).mutation(async ({ ctx, input }) => {
    const submissions = await ctx.prisma.submission.findMany({
      where: { id: { in: input.ids } },
    });

    for (const sub of submissions) {
      await ctx.prisma.submission.update({
        where: { id: sub.id },
        data: { status: 'WJ', score: null },
      });
      await submissionQueue.add('evaluate', { submissionId: sub.id });
    }
    return { success: true, count: submissions.length };
  }),

  // API Tokens
  adminGetApiTokens: rootProcedure.query(async ({ ctx }) => {
    const tokens = await ctx.prisma.apiToken.findMany({
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { id: true, name: true } } },
    });
    // トークンの全体は、作成したときの応答でだけ返す
    return tokens.map(({ token, ...rest }) => ({
      ...rest,
      tokenPrefix: token.slice(0, 8),
      userName: rest.user.name,
    }));
  }),
  adminCreateApiToken: rootProcedure
    .input(
      z.object({
        userId: z.string(),
        name: z.string().optional(),
        expiresAt: z.coerce.date().nullable().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const crypto = await import('crypto');
      const token = crypto.randomBytes(32).toString('hex');
      return await ctx.prisma.apiToken.create({
        data: {
          token,
          userId: input.userId,
          name: input.name,
          expiresAt: input.expiresAt,
        },
      });
    }),
  adminDeleteApiToken: rootProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return await ctx.prisma.apiToken.delete({ where: { id: input.id }, select: { id: true } });
    }),
  adminDeleteApiTokens: rootProcedure
    .input(z.object({ ids: z.array(z.string()) }))
    .mutation(async ({ ctx, input }) => {
      return await ctx.prisma.apiToken.deleteMany({ where: { id: { in: input.ids } } });
    }),
});
