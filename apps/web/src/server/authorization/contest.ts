import { TRPCError } from '@trpc/server';

import type { Prisma, PrismaClient } from '@esolang-battle/db';

import { type ContestAbilities, decideContestAbilities, getContestPhase } from './policy';

/** リクエストごとに DB から読んだ利用者 (server/trpc.ts と lib/auth.ts)。未ログインなら undefined */
export type Actor =
  { id: string; isAdmin: boolean; teams: { id: number; contestId: number }[] } | undefined;

const CONTEST_NOT_STARTED_MESSAGE =
  'コンテストはまだ開始していません。開始時刻になると表示されます。';

export interface ContestAccess {
  contest: { id: number; startAt: Date; endAt: Date };
  abilities: ContestAbilities;
  /** 利用者がこのコンテストで所属するチーム */
  teamId: number | undefined;
}

/**
 * コンテストで利用者ができることを調べ、ability が許されていなければエラーを投げる。
 *
 * 見られないコンテストは、存在しないときと同じ NOT_FOUND にする
 * (外部クライアントは 404 を「まだ見られない」として扱える)
 */
export async function requireContest(
  prisma: PrismaClient,
  user: Actor,
  contestId: number,
  ability: keyof ContestAbilities
): Promise<ContestAccess> {
  const contest = await prisma.contest.findUnique({
    where: { id: contestId },
    select: { id: true, startAt: true, endAt: true, isPublic: true },
  });
  const notFound = new TRPCError({ code: 'NOT_FOUND', message: 'Contest not found' });
  if (!contest) throw notFound;

  const phase = getContestPhase(contest);
  const abilities = decideContestAbilities({
    role: user?.isAdmin ? 'ROOT' : null,
    visibility: contest.isPublic ? 'PUBLIC' : 'PRIVATE',
    phase,
  });
  if (!abilities.viewOverview) throw notFound;
  if (!abilities[ability]) {
    throw phase === 'BEFORE'
      ? new TRPCError({ code: 'NOT_FOUND', message: CONTEST_NOT_STARTED_MESSAGE })
      : new TRPCError({ code: 'FORBIDDEN' });
  }
  return {
    contest,
    abilities,
    teamId: user?.teams.find((team) => team.contestId === contestId)?.id,
  };
}

/** 一覧に出すコンテストの条件。viewOverview を許すコンテストと同じにする */
export function visibleContests(user: Actor): Prisma.ContestWhereInput {
  return user?.isAdmin ? {} : { isPublic: true };
}
