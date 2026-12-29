import type { PrismaClient } from '@esolang-battle/db';

/**
 * 操作の対象が属するコンテストを調べる。入力のコンテスト ID は信用せず、対象の行からたどる。
 * 存在しない対象は無視する (操作しても何も起きないため)
 */
type FindContestIds = (prisma: PrismaClient, ids: number[]) => Promise<number[]>;

export const teamContests: FindContestIds = async (prisma, ids) => {
  const rows = await prisma.team.findMany({
    where: { id: { in: ids } },
    select: { contestId: true },
  });
  return rows.map((row) => row.contestId);
};

export const problemContests: FindContestIds = async (prisma, ids) => {
  const rows = await prisma.problem.findMany({
    where: { id: { in: ids } },
    select: { contestId: true },
  });
  return rows.map((row) => row.contestId);
};

export const testCaseContests: FindContestIds = async (prisma, ids) => {
  const rows = await prisma.testCase.findMany({
    where: { id: { in: ids } },
    select: { problem: { select: { contestId: true } } },
  });
  return rows.map((row) => row.problem.contestId);
};

export const boardContests: FindContestIds = async (prisma, ids) => {
  const rows = await prisma.board.findMany({
    where: { id: { in: ids } },
    select: { contestId: true },
  });
  return rows.map((row) => row.contestId);
};

export const submissionContests: FindContestIds = async (prisma, ids) => {
  const rows = await prisma.submission.findMany({
    where: { id: { in: ids } },
    select: { problem: { select: { contestId: true } } },
  });
  return rows.map((row) => row.problem.contestId);
};
