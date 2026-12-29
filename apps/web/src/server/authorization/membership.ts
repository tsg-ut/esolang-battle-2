import { TRPCError } from '@trpc/server';

import type { PrismaClient, TransactionClient } from '@esolang-battle/db';

const refuse = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message });

/**
 * 利用者の行をロックする。チームの所属、スタッフの任命、Root の権限を変える処理は、
 * 互いの条件を確かめる前に必ず呼ぶ。提出の受け付け (createSubmission) とも順番が付く
 */
async function lockUsers(tx: TransactionClient, userIds: string[]) {
  // 複数の処理が互いを待ち続けないように、いつも同じ順番でロックする
  for (const id of [...new Set(userIds)].sort()) {
    const rows = await tx.$queryRaw<unknown[]>`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`;
    if (rows.length === 0) throw refuse('利用者が見つかりません');
  }
}

/** チームに新しく加える人を確かめる。lockUsers を呼んだ後に使う */
async function assertCanJoin(
  tx: TransactionClient,
  userId: string,
  team: { id: number; contestId: number }
) {
  const user = await tx.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      name: true,
      isAdmin: true,
      staffOf: { where: { contestId: team.contestId }, select: { userId: true } },
      teams: {
        where: { contestId: team.contestId, id: { not: team.id } },
        select: { id: true, name: true },
      },
    },
  });
  const name = user.name ?? userId;
  if (user.isAdmin) {
    throw refuse(`${name} は全体の管理者のため、チームに入れません`);
  }
  if (user.staffOf.length > 0) {
    throw refuse(
      `${name} はこのコンテストのスタッフか、スタッフだった人のため、チームに入れません`
    );
  }
  if (user.teams.length > 0) {
    const other = user.teams[0].name || `#${user.teams[0].id}`;
    throw refuse(`${name} は同じコンテストの別のチーム (${other}) に入っています`);
  }
}

interface TeamInput {
  name?: string;
  color: string;
  contestId: number;
  userIds?: string[];
}

/** チームを作るか変更する。userIds を指定すると、メンバーをその人たちに置き換える */
export async function saveTeam(prisma: PrismaClient, id: number | null, input: TeamInput) {
  const { userIds, contestId, ...data } = input;
  return await prisma.$transaction(async (tx) => {
    // 同じ色のチームが同時に作られないようにする
    await tx.$queryRaw`SELECT id FROM "Contest" WHERE id = ${contestId} FOR NO KEY UPDATE`;
    const before = id
      ? await tx.team.findUniqueOrThrow({
          where: { id },
          select: { color: true, users: { select: { id: true } } },
        })
      : null;

    if (data.color.toLowerCase() !== before?.color.toLowerCase()) {
      const same = await tx.team.findFirst({
        where: {
          contestId,
          id: id ? { not: id } : undefined,
          color: { equals: data.color, mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (same) throw refuse('同じ色のチームがあります。盤面で見分けられる色にしてください');
    }

    const team = id
      ? await tx.team.update({ where: { id }, data })
      : await tx.team.create({ data: { ...data, contestId } });
    if (!userIds) return team;

    const current = new Set(before?.users.map((user) => user.id));
    const added = userIds.filter((userId) => !current.has(userId));
    const removed = [...current].filter((userId) => !userIds.includes(userId));
    await lockUsers(tx, [...added, ...removed]);
    for (const userId of added) await assertCanJoin(tx, userId, team);
    return await tx.team.update({
      where: { id: team.id },
      data: {
        users: {
          connect: added.map((userId) => ({ id: userId })),
          disconnect: removed.map((userId) => ({ id: userId })),
        },
      },
    });
  });
}

/** 1 人の、すべてのコンテストでの所属を置き換える */
export async function setUserTeams(prisma: PrismaClient, userId: string, teamIds: number[]) {
  await prisma.$transaction(async (tx) => {
    await lockUsers(tx, [userId]);
    const { teams: before } = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { teams: { select: { id: true } } },
    });
    const current = new Set(before.map((team) => team.id));
    // 先に抜けてから入る。同じコンテストでのチームの移動も、1 回でできる
    await tx.user.update({
      where: { id: userId },
      data: {
        teams: {
          disconnect: [...current].filter((id) => !teamIds.includes(id)).map((id) => ({ id })),
        },
      },
    });
    for (const id of new Set(teamIds)) {
      if (current.has(id)) continue;
      const team = await tx.team.findUnique({
        where: { id },
        select: { id: true, contestId: true },
      });
      if (!team) throw refuse('チームが見つかりません');
      await assertCanJoin(tx, userId, team);
      await tx.user.update({ where: { id: userId }, data: { teams: { connect: { id } } } });
    }
  });
}

/** 利用者を Root にする前に確かめる。参加中のコンテストの、全チームの提出が見えてしまうため */
export async function assertCanBecomeRoot(tx: TransactionClient, userId: string) {
  await lockUsers(tx, [userId]);
  const team = await tx.team.findFirst({
    where: { users: { some: { id: userId } }, contest: { endAt: { gte: new Date() } } },
    select: { contest: { select: { name: true } } },
  });
  if (team) {
    throw refuse(
      `終了していないコンテスト (${team.contest.name}) のチームに入っているため、管理者にできません`
    );
  }
}

/** スタッフに任命するか、役割を変える */
export async function appointStaff(
  tx: TransactionClient,
  input: { contestId: number; userId: string; role: 'ADMIN' | 'TESTER'; grantedById: string }
) {
  const { contestId, userId, role, grantedById } = input;
  await lockUsers(tx, [userId]);
  const isMember = await tx.team.count({ where: { contestId, users: { some: { id: userId } } } });
  if (isMember > 0) {
    throw refuse('チームのメンバーはスタッフにできません。先にチームから外してください');
  }
  await tx.contestStaff.upsert({
    where: { contestId_userId: { contestId, userId } },
    create: { contestId, userId, role, grantedById },
    update: { role, grantedById, createdAt: new Date(), revokedAt: null },
  });
}
