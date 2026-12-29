import type { PrismaClient } from '../client';

/** 利用者と一緒に、所属するチームを読む。結果から toTeams でチームを取り出す */
export const withTeams = {
  memberships: { orderBy: { teamId: 'asc' }, include: { team: true } },
} as const;

export function toTeams<Team>(user: { memberships: { team: Team }[] }): Team[] {
  return user.memberships.map((membership) => membership.team);
}

export async function findUserByIdWithTeams(prisma: PrismaClient, id: string) {
  const user = await prisma.user.findUnique({ where: { id }, include: withTeams });
  if (!user) return null;
  const { memberships: _, ...rest } = user;
  return { ...rest, teams: toTeams(user) };
}
