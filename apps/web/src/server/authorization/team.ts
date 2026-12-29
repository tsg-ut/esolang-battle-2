import { TRPCError } from '@trpc/server';

import type { TransactionClient } from '@esolang-battle/db';

import { type Actor, requireContest } from './contest';
import { type TeamAbilities, decideTeamAbilities, getContestPhase } from './policy';

/** チームで利用者ができることを調べ、ability が許されていなければエラーを投げる */
export async function requireTeam(
  prisma: TransactionClient,
  user: Actor,
  teamId: number,
  ability: keyof TeamAbilities
) {
  const notFound = new TRPCError({ code: 'NOT_FOUND', message: 'Team not found' });
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    include: { members: { where: { userId: user?.id ?? '' } } },
  });
  if (!team) throw notFound;
  const { members, ...rest } = team;
  const access = await requireContest(prisma, user, team.contestId, 'viewOverview');
  const phase = getContestPhase(access.contest);
  const abilities = decideTeamAbilities({
    contest: access.abilities,
    isMember: members.length > 0,
    isTeamAdmin: members.some((member) => member.isAdmin),
    phase,
  });
  if (!abilities.view) throw notFound;
  if (!abilities[ability]) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: phase === 'BEFORE' ? undefined : 'コンテストの開始後は、この操作はできません',
    });
  }
  return { team: rest, abilities };
}

/**
 * 変更と同じトランザクションの中で、権限と時刻を確かめる。
 * 終わるまで、開始時刻を変える処理を待たせる
 */
export async function requireTeamForUpdate(
  tx: TransactionClient,
  user: Actor,
  teamId: number,
  ability: keyof TeamAbilities
) {
  await lockContestOfTeam(tx, teamId);
  return await requireTeam(tx, user, teamId, ability);
}

export async function lockContestOfTeam(tx: TransactionClient, teamId: number) {
  await tx.$queryRaw`
    SELECT id FROM "Contest" WHERE id = (SELECT "contestId" FROM "Team" WHERE id = ${teamId})
    FOR SHARE`;
}
