import { TRPCError } from '@trpc/server';
import { createHash, randomBytes } from 'node:crypto';

import type { PrismaClient, TransactionClient } from '@esolang-battle/db';

import type { Actor } from './contest';
import { joinTeam, lockUsers } from './membership';
import { getContestPhase } from './policy';
import { lockContestOfTeam, requireTeamForUpdate } from './team';

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

const invalid = () =>
  new TRPCError({
    code: 'NOT_FOUND',
    message:
      '招待リンクが無効です。取り消されたか、発行し直されたか、コンテストが開始した可能性があります',
  });

/** 招待リンクを発行する。前のリンクは使えなくなる。トークンは DB に残らないため、後から表示できない */
export async function createInvitation(
  prisma: PrismaClient,
  user: NonNullable<Actor>,
  teamId: number
): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const data = { tokenHash: hashToken(token), createdById: user.id, createdAt: new Date() };
  await prisma.$transaction(async (tx) => {
    await requireTeamForUpdate(tx, user, teamId, 'invite');
    await tx.teamInvitation.upsert({
      where: { teamId },
      create: { teamId, ...data },
      update: data,
    });
  });
  return token;
}

/** 有効な招待リンクのチームを返す。無効ならエラーを投げる */
export async function requireInvitation(prisma: TransactionClient, token: string) {
  const invitation = await prisma.teamInvitation.findUnique({
    where: { tokenHash: hashToken(token) },
    select: {
      team: {
        select: {
          id: true,
          name: true,
          contestId: true,
          contest: { select: { name: true, startAt: true, endAt: true } },
        },
      },
    },
  });
  if (!invitation || getContestPhase(invitation.team.contest) !== 'BEFORE') throw invalid();
  return invitation.team;
}

/** 招待リンクからチームに入る。すでに入っていれば何もしない */
export async function acceptInvitation(prisma: PrismaClient, userId: string, token: string) {
  const { id } = await requireInvitation(prisma, token);
  return await prisma.$transaction(async (tx) => {
    await lockContestOfTeam(tx, id);
    await lockUsers(tx, [userId]);
    // 待っている間に、取り消しか除名でリンクが無効になることがあるため、もう一度確かめる
    const team = await requireInvitation(tx, token);
    await joinTeam(tx, userId, team);
    return team;
  });
}
