import { TRPCError } from '@trpc/server';

import type { Prisma, PrismaClient } from '@esolang-battle/db';

/** 問題を、テストケースと提出できる言語も含めて複製する。提出は複製しない */
export async function copyProblems(prisma: PrismaClient, ids: number[], contestId: number) {
  return await prisma.$transaction(
    async (tx) => {
      const sources = await tx.problem.findMany({
        where: { id: { in: ids } },
        include: {
          acceptedLanguages: { select: { id: true } },
          testCases: { orderBy: { id: 'asc' } },
        },
        orderBy: { id: 'asc' },
      });
      if (sources.length !== new Set(ids).size) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '複製する問題が見つかりません' });
      }
      for (const { id: _id, testCases, acceptedLanguages, ...problem } of sources) {
        const { id: problemId } = await tx.problem.create({
          data: {
            ...problem,
            contestId,
            checkerConfig: problem.checkerConfig as Prisma.InputJsonValue,
            aggregatorConfig: problem.aggregatorConfig as Prisma.InputJsonValue,
          },
        });
        await tx.problem.update({
          where: { id: problemId },
          data: { acceptedLanguages: { connect: acceptedLanguages } },
        });
        await tx.testCase.createMany({
          data: testCases.map(({ id: _testCaseId, ...testCase }) => ({ ...testCase, problemId })),
        });
      }
      return { count: sources.length };
    },
    // テストケースが大きいと、既定の 5 秒を超えることがある
    { timeout: 30_000 }
  );
}
