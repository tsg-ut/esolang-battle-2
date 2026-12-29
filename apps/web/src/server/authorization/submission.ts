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
  if (abilities.viewAllSubmissions) return inContest;

  const own: Prisma.SubmissionWhereInput[] = [{ userId: user.id }];
  if (teamId !== undefined) own.push({ user: { teams: { some: { id: teamId } } } });
  return { ...inContest, OR: own };
}

/** コンテストを指定しない一覧で見られる提出の条件 */
export function visibleSubmissionsAcrossContests(user: LoggedInActor): Prisma.SubmissionWhereInput {
  return user.isAdmin ? {} : { userId: user.id };
}
