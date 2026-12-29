import { beforeEach, expect, test } from 'vitest';

import { prisma } from '@esolang-battle/db';

import {
  createContestFixture,
  createUser,
  resetDatabase,
} from '../../../packages/db/test/fixtures';

/** 前の版が使う表での所属 */
const legacyTeamsOf = async (userId: string) => {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    include: { legacyTeams: { orderBy: { id: 'asc' } } },
  });
  return user.legacyTeams.map((team) => team.id);
};
const teamsOf = async (userId: string) => {
  const members = await prisma.teamMember.findMany({
    where: { userId },
    orderBy: { teamId: 'asc' },
  });
  return members.map((member) => member.teamId);
};

let fixture: Awaited<ReturnType<typeof createContestFixture>>;
beforeEach(async () => {
  await resetDatabase();
  fixture = await createContestFixture();
});

test('前の版と新しい版のどちらで所属を変えても、両方の表が同じになる', async () => {
  const { red, blue, contest } = fixture;
  const { id } = await createUser('newcomer');
  const expectTeams = async (teamIds: number[]) => {
    expect(await teamsOf(id)).toEqual(teamIds);
    expect(await legacyTeamsOf(id)).toEqual(teamIds);
  };
  const connect = (teamId: number) =>
    prisma.user.update({ where: { id }, data: { legacyTeams: { connect: { id: teamId } } } });

  await connect(red.team.id);
  await expectTeams([red.team.id]);
  await prisma.user.update({
    where: { id },
    data: { legacyTeams: { disconnect: { id: red.team.id } } },
  });
  await expectTeams([]);

  await prisma.teamMember.create({
    data: { userId: id, teamId: blue.team.id, contestId: contest.id },
  });
  await expectTeams([blue.team.id]);
  await prisma.teamMember.deleteMany({ where: { userId: id } });
  await expectTeams([]);

  await connect(blue.team.id);
  await prisma.team.delete({ where: { id: blue.team.id } });
  await expectTeams([]);
});

test('2 つのチームや、別のコンテストのチームとしての所属は、DB が拒む', async () => {
  const { red, blue, contest } = fixture;
  const other = await createContestFixture();
  const create = (teamId: number, contestId: number, userId: string) =>
    prisma.teamMember.create({ data: { teamId, contestId, userId } });

  await expect(create(blue.team.id, contest.id, red.user.id)).rejects.toThrow();
  const { id } = await createUser('newcomer');
  await expect(create(red.team.id, other.contest.id, id)).rejects.toThrow();
  await create(red.team.id, contest.id, id);
  await create(other.red.team.id, other.contest.id, id);
});
