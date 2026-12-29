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
