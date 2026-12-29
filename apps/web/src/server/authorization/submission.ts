import type { Prisma } from '@esolang-battle/db';

import type { Actor, ContestAccess } from './contest';

type LoggedInActor = NonNullable<Actor>;

/**
 * コンテストの提出のうち、利用者が見られるものの条件。
 * 一覧、件数、詳細のすべてで、利用者が選んだ絞り込みとは別に、必ず加える
 */
export function visibleSubmissions(
  user: LoggedInActor,
  { contest, abilities, teamId }: ContestAccess
): Prisma.SubmissionWhereInput {
  const inContest = { problem: { contestId: contest.id } };
  if (abilities.viewManagement) return inContest;

  const visible: Prisma.SubmissionWhereInput[] = [{ userId: user.id }];
  // 開始前の提出はスタッフのテストで、模範解答を含むことがあるため、終了後も見せない
  if (abilities.viewAllSubmissions) visible.push({ submittedAt: { gte: contest.startAt } });
  if (teamId !== undefined) visible.push({ teamId });
  return { ...inContest, OR: visible };
}

/** コンテストを指定しない一覧で見られる提出の条件 */
export function visibleSubmissionsAcrossContests(user: LoggedInActor): Prisma.SubmissionWhereInput {
  return user.isAdmin ? {} : { userId: user.id };
}
