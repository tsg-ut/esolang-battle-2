import type { PrismaClient } from '../client';

export async function findAllTeams(prisma: PrismaClient) {
  return await prisma.team.findMany({
    orderBy: { id: 'asc' },
  });
}

export async function findTeamById(prisma: PrismaClient, id: number) {
  return await prisma.team.findUnique({
    where: { id },
  });
}

export async function deleteTeam(prisma: PrismaClient, id: number) {
  return await prisma.team.delete({
    where: { id },
  });
}
