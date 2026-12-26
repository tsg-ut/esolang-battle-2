import type { PrismaClient } from '../client';

export async function findAllUsersWithTeams(prisma: PrismaClient) {
  return await prisma.user.findMany({
    orderBy: { id: 'asc' },
    include: { teams: true },
  });
}

export async function findUserByIdWithTeams(prisma: PrismaClient, id: string) {
  return await prisma.user.findUnique({
    where: { id },
    include: { teams: true },
  });
}

export async function updateUserTeam(prisma: PrismaClient, userId: string, teamId: number | null) {
  return await prisma.user.update({
    where: { id: userId },
    data: {
      teams: {
        set: teamId ? [{ id: teamId }] : [],
      },
    },
    include: {
      teams: true,
    },
  });
}
