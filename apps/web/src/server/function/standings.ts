import { getAvatarUrl } from '@/utils/user';

import type { PrismaClient } from '@esolang-battle/db';

interface ScoredSubmission {
  problemId: number;
  score: number | null;
}

/** 問題ごとの最良のスコアと、解いた数、合計 */
function summarize(problemIds: number[], submissions: ScoredSubmission[], isAsc: boolean) {
  const problemScores: Record<number, number | null> = Object.fromEntries(
    problemIds.map((id) => [id, null])
  );
  for (const { problemId, score } of submissions) {
    if (score === null) continue;
    const current = problemScores[problemId];
    if (current === null || (isAsc ? score < current : score > current)) {
      problemScores[problemId] = score;
    }
  }
  const solved = Object.values(problemScores).filter((score) => score !== null);
  return {
    problemScores,
    solvedCount: solved.length,
    totalScore: solved.reduce((sum, score) => sum + score, 0),
  };
}

/** 解いた数、合計の順に並べ、同率に同じ順位を付ける (1-2-2-4 方式) */
function rank<Row extends { solvedCount: number; totalScore: number }>(
  rows: Row[],
  isAsc: boolean
): (Row & { rank: number })[] {
  const sorted = [...rows].sort(
    (a, b) =>
      b.solvedCount - a.solvedCount ||
      (isAsc ? a.totalScore - b.totalScore : b.totalScore - a.totalScore)
  );
  const ranked: (Row & { rank: number })[] = [];
  sorted.forEach((row, i) => {
    const previous = ranked[i - 1];
    const isTied =
      previous?.solvedCount === row.solvedCount && previous.totalScore === row.totalScore;
    ranked.push({ ...row, rank: isTied ? previous.rank : i + 1 });
  });
  return ranked;
}

/** コンテストの個人とチームの順位表。提出したときのチーム (Submission.teamId) で集計する */
export async function getStandings(prisma: PrismaClient, contestId: number) {
  const contest = await prisma.contest.findUniqueOrThrow({
    where: { id: contestId },
    select: { scoreOrder: true, startAt: true, endAt: true },
  });
  const isAsc = contest.scoreOrder === 'ASC';

  const [problems, teams, submissions] = await Promise.all([
    prisma.problem.findMany({
      where: { contestId },
      select: { id: true, title: true },
      orderBy: { id: 'asc' },
    }),
    prisma.team.findMany({ where: { contestId }, orderBy: { id: 'asc' } }),
    // コンテスト時間内 (isInContestTime と同じ境界) で、チームとして提出した AC だけを数える
    prisma.submission.findMany({
      where: {
        problem: { contestId },
        teamId: { not: null },
        status: 'AC',
        score: { not: null },
        submittedAt: { gte: contest.startAt, lte: contest.endAt },
      },
      select: { userId: true, teamId: true, problemId: true, score: true },
      orderBy: { id: 'asc' },
    }),
  ]);
  // 今のメンバーと、所属が変わっていても、チームとして提出した人を載せる
  const users = await prisma.user.findMany({
    where: {
      OR: [
        { memberships: { some: { contestId } } },
        { id: { in: [...new Set(submissions.map((s) => s.userId))] } },
      ],
    },
    select: { id: true, name: true, image: true, memberships: { where: { contestId } } },
    orderBy: { id: 'asc' },
  });
  const problemIds = problems.map((problem) => problem.id);

  return {
    problems,
    userStandings: rank(
      users.map((user) => {
        const own = submissions.filter((s) => s.userId === user.id);
        const teamId = user.memberships[0]?.teamId ?? own.at(-1)?.teamId;
        const team = teams.find((t) => t.id === teamId);
        return {
          userId: user.id,
          userName: user.name,
          userImage: getAvatarUrl(user.id, !!user.image),
          teamName: team?.name || team?.color || 'None',
          ...summarize(problemIds, own, isAsc),
        };
      }),
      isAsc
    ),
    teamStandings: rank(
      teams.map((team) => ({
        teamId: team.id,
        teamName: team.name || team.color,
        teamColor: team.color,
        ...summarize(
          problemIds,
          submissions.filter((s) => s.teamId === team.id),
          isAsc
        ),
      })),
      isAsc
    ),
  };
}
