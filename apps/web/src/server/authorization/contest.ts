import { TRPCError } from '@trpc/server';

import type { Prisma, TransactionClient } from '@esolang-battle/db';

import {
  type ContestAbilities,
  type ContestRole,
  decideContestAbilities,
  getContestPhase,
  getContestVisibility,
} from './policy';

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
  prisma: TransactionClient,
  user: Actor,
  contestId: number,
  ability: keyof ContestAbilities
): Promise<ContestAccess> {
  const contest = await prisma.contest.findUnique({
    where: { id: contestId },
    select: {
      id: true,
      startAt: true,
      endAt: true,
      isPublic: true,
      isLimited: true,
      staff: { where: { userId: user?.id ?? '', revokedAt: null }, select: { role: true } },
    },
  });
  const notFound = new TRPCError({ code: 'NOT_FOUND', message: 'Contest not found' });
  if (!contest) throw notFound;

  const teamId = user?.teams.find((team) => team.contestId === contestId)?.id;
  const phase = getContestPhase(contest);
  const abilities = decideContestAbilities({
    role: user?.isAdmin ? 'ROOT' : (contest.staff[0]?.role ?? null),
    isMember: teamId !== undefined,
    visibility: getContestVisibility(contest),
    phase,
  });
  if (!abilities.viewOverview) throw notFound;
  if (!abilities[ability]) {
    const isWaitingForStart = ability === 'viewContent' || ability === 'submit';
    throw isWaitingForStart && phase === 'BEFORE'
      ? new TRPCError({ code: 'NOT_FOUND', message: CONTEST_NOT_STARTED_MESSAGE })
      : new TRPCError({ code: 'FORBIDDEN' });
  }
  return {
    contest,
    abilities,
    teamId,
  };
}

/** 対象が属するすべてのコンテストで ability が許されていることを確かめる。1 つでも許されなければ拒む */
export async function requireContests(
  prisma: TransactionClient,
  user: Actor,
  contestIds: number[],
  ability: keyof ContestAbilities
) {
  if (contestIds.length === 0) throw new TRPCError({ code: 'NOT_FOUND' });
  for (const contestId of contestIds) {
    await requireContest(prisma, user, contestId, ability);
  }
}

const staffOf = (user: NonNullable<Actor>): Prisma.ContestWhereInput => ({
  staff: { some: { userId: user.id, revokedAt: null } },
});

/** 管理画面で見られるコンテストの条件。viewManagement を許すコンテストと同じにする */
export function viewableManagementContests(user: NonNullable<Actor>): Prisma.ContestWhereInput {
  return user.isAdmin ? {} : staffOf(user);
}

/** 管理できるコンテストの条件。manage を許すコンテストと同じにする */
export function manageableContests(user: NonNullable<Actor>): Prisma.ContestWhereInput {
  if (user.isAdmin) return {};
  return { staff: { some: { userId: user.id, revokedAt: null, role: 'ADMIN' } } };
}

/** 担当するコンテストの中で最も強い役割。画面の表示だけに使い、許可の判定には使わない */
export async function findManagementRole(
  prisma: TransactionClient,
  user: Actor
): Promise<ContestRole> {
  if (!user) return null;
  if (user.isAdmin) return 'ROOT';
  const staff = await prisma.contestStaff.findMany({
    where: { userId: user.id, revokedAt: null },
    select: { role: true },
  });
  return staff.find(({ role }) => role === 'ADMIN')?.role ?? staff[0]?.role ?? null;
}

/** 一覧に出すコンテストの条件。viewOverview を許すコンテストと同じにする */
export function visibleContests(user: Actor): Prisma.ContestWhereInput {
  if (user?.isAdmin) return {};
  if (!user) return { isPublic: true };
  const isMember = { teams: { some: { users: { some: { id: user.id } } } } };
  return { OR: [{ isPublic: true }, { isLimited: true, ...isMember }, staffOf(user)] };
}
