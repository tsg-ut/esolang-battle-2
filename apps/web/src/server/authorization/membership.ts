import { TRPCError } from '@trpc/server';

import type { PrismaClient, TransactionClient } from '@esolang-battle/db';

const refuse = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message });

/**
 * 利用者の行をロックする。チームの所属、スタッフの任命、Root の権限を変える処理は、
 * 互いの条件を確かめる前に必ず呼ぶ。提出の受け付け (createSubmission) とも順番が付く
 */
export async function lockUsers(tx: TransactionClient, userIds: string[]) {
  // 複数の処理が互いを待ち続けないように、いつも同じ順番でロックする
  for (const id of [...new Set(userIds)].sort()) {
    const rows = await tx.$queryRaw<unknown[]>`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`;
    if (rows.length === 0) throw refuse('利用者が見つかりません');
  }
}

const toMember = (team: { id: number; contestId: number }, userId: string) => ({
  teamId: team.id,
  contestId: team.contestId,
  userId,
});

/** チームに新しく加えられない理由を返す。加えられるなら null。lockUsers を呼んだ後に使う */
async function findJoinObstacle(
  tx: TransactionClient,
  userId: string,
  team: { id: number; contestId: number }
): Promise<string | null> {
  const user = await tx.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      name: true,
      isAdmin: true,
      staffOf: { where: { contestId: team.contestId }, select: { userId: true } },
      memberships: {
        where: { contestId: team.contestId, teamId: { not: team.id } },
        select: { team: { select: { id: true, name: true } } },
      },
    },
  });
  const name = user.name ?? userId;
  if (user.isAdmin) {
    return `${name} は全体の管理者のため、チームに入れません`;
  }
  if (user.staffOf.length > 0) {
    return `${name} はこのコンテストのスタッフか、スタッフだった人のため、チームに入れません`;
  }
  if (user.memberships.length > 0) {
    const other = user.memberships[0].team;
    return `${name} は同じコンテストの別のチーム (${other.name || `#${other.id}`}) に入っています`;
  }
  return null;
}

/** チームに入れる。すでに入っていれば何もしない。lockUsers を呼んだ後に使う */
export async function joinTeam(
  tx: TransactionClient,
  userId: string,
  team: { id: number; contestId: number }
) {
  if ((await tx.teamMember.count({ where: { teamId: team.id, userId } })) > 0) return;
  await assertCanJoin(tx, userId, team);
  await tx.teamMember.create({ data: toMember(team, userId) });
}

/** チームから外す。外された人が、持っている招待リンクで戻れないように、リンクも無効にする */
export async function removeMembers(tx: TransactionClient, teamId: number, userIds: string[]) {
  if (userIds.length === 0) return;
  await lockUsers(tx, userIds);
  await tx.teamMember.deleteMany({ where: { teamId, userId: { in: userIds } } });
  await tx.teamInvitation.deleteMany({ where: { teamId } });
}

async function assertCanJoin(...args: Parameters<typeof findJoinObstacle>) {
  const obstacle = await findJoinObstacle(...args);
  if (obstacle) throw refuse(obstacle);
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
    const team = id
      ? await tx.team.update({ where: { id }, data })
      : await tx.team.create({ data: { ...data, contestId } });
    if (!userIds) return team;

    const members = await tx.teamMember.findMany({ where: { teamId: team.id } });
    const current = new Set(members.map((member) => member.userId));
    const added = userIds.filter((userId) => !current.has(userId));
    const removed = [...current].filter((userId) => !userIds.includes(userId));
    await lockUsers(tx, [...added, ...removed]);
    for (const userId of added) await assertCanJoin(tx, userId, team);
    await removeMembers(tx, team.id, removed);
    await tx.teamMember.createMany({ data: added.map((userId) => toMember(team, userId)) });
    return team;
  });
}

/**
 * チームを、メンバーと一緒に別のコンテストへ複製する。
 * 先のコンテストでチームに入れない人は外し、その理由を返す
 */
export async function copyTeams(prisma: PrismaClient, ids: number[], contestId: number) {
  return await prisma.$transaction(async (tx) => {
    const sources = await tx.team.findMany({
      where: { id: { in: ids } },
      select: {
        name: true,
        color: true,
        members: { select: { userId: true, isAdmin: true }, orderBy: { userId: 'asc' } },
      },
      orderBy: { id: 'asc' },
    });
    if (sources.length !== new Set(ids).size) throw refuse('複製するチームが見つかりません');
    await lockUsers(
      tx,
      sources.flatMap((source) => source.members.map((member) => member.userId))
    );

    const skipped: string[] = [];
    for (const { name, color, members } of sources) {
      const team = await tx.team.create({ data: { name, color, contestId } });
      for (const { userId, isAdmin } of members) {
        const obstacle = await findJoinObstacle(tx, userId, team);
        if (obstacle) skipped.push(obstacle);
        else await tx.teamMember.create({ data: { ...toMember(team, userId), isAdmin } });
      }
    }
    return { count: sources.length, skipped };
  });
}

/** 1 人の、すべてのコンテストでの所属を置き換える */
export async function setUserTeams(prisma: PrismaClient, userId: string, teamIds: number[]) {
  await prisma.$transaction(async (tx) => {
    await lockUsers(tx, [userId]);
    const before = await tx.teamMember.findMany({ where: { userId } });
    const current = new Set(before.map((member) => member.teamId));
    // 先に抜けてから入る。同じコンテストでのチームの移動も、1 回でできる
    for (const id of current) {
      if (!teamIds.includes(id)) await removeMembers(tx, id, [userId]);
    }
    for (const id of new Set(teamIds)) {
      const team = await tx.team.findUnique({
        where: { id },
        select: { id: true, contestId: true },
      });
      if (!team) throw refuse('チームが見つかりません');
      await joinTeam(tx, userId, team);
    }
  });
}

/** 利用者を Root にする前に確かめる。参加中のコンテストの、全チームの提出が見えてしまうため */
export async function assertCanBecomeRoot(tx: TransactionClient, userId: string) {
  await lockUsers(tx, [userId]);
  const team = await tx.team.findFirst({
    where: { members: { some: { userId } }, contest: { endAt: { gte: new Date() } } },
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
  const isMember = await tx.teamMember.count({ where: { contestId, userId } });
  if (isMember > 0) {
    throw refuse('チームのメンバーはスタッフにできません。先にチームから外してください');
  }
  await tx.contestStaff.upsert({
    where: { contestId_userId: { contestId, userId } },
    create: { contestId, userId, role, grantedById },
    update: { role, grantedById, createdAt: new Date(), revokedAt: null },
  });
}
