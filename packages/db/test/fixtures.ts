import { prisma } from '../src/index';

/** 誤って開発用や本番の DB を消さないように、テスト用の DB 以外では動かさない */
export async function resetDatabase() {
  const [{ name }] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  if (name !== 'esolang_test') throw new Error(`Refusing to reset the database: ${name}`);

  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
  `;
  const list = tables.map(({ tablename }) => `"${tablename}"`).join(', ');
  // 前のテストの worker がまだ書き込んでいると、デッドロックで失敗することがある
  for (let attempt = 1; ; attempt++) {
    try {
      await prisma.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
      return;
    } catch (err) {
      if (attempt >= 5 || !String(err).includes('40P01')) throw err;
    }
  }
}

const HOUR_MS = 60 * 60 * 1000;

export type ContestPeriod = 'before' | 'running' | 'over';

/** 1x2 の盤面と 2 チーム、サンプル 1 件と非公開 1 件のテストケースを持つコンテストを作る */
export async function createContestFixture({
  period = 'running',
  isPublic = true,
}: { period?: ContestPeriod; isPublic?: boolean } = {}) {
  const offset = { before: HOUR_MS, running: -HOUR_MS, over: -3 * HOUR_MS }[period];
  const startAt = new Date(Date.now() + offset);
  const endAt = new Date(startAt.getTime() + 2 * HOUR_MS);

  const contest = await prisma.contest.create({
    data: { name: 'test', startAt, endAt, isPublic, scoreOrder: 'ASC' },
  });
  const [python, other] = await Promise.all(
    ['python', 'other'].map((name) =>
      prisma.language.create({
        data: { name, description: name, dockerImageId: 'esolang/python3' },
      })
    )
  );
  const problem = await prisma.problem.create({
    data: {
      title: 'echo',
      problemStatement: 'print the input',
      checkerName: 'TRIM',
      contestId: contest.id,
      acceptedLanguages: { connect: { id: python.id } },
      testCases: {
        create: [
          { input: Buffer.from('sample'), output: Buffer.from('sample'), isSample: true },
          { input: Buffer.from('hidden'), output: Buffer.from('hidden'), isSample: false },
        ],
      },
    },
    include: { testCases: { orderBy: { id: 'asc' } } },
  });

  const createMember = async (name: string, color: string) => {
    const team = await prisma.team.create({ data: { name, color, contestId: contest.id } });
    const user = await createUser(name, [team.id]);
    return { team, user };
  };
  const red = await createMember('red', '#ff0000');
  const blue = await createMember('blue', '#0000ff');

  const board = await prisma.board.create({
    data: {
      contestId: contest.id,
      type: 'GRID',
      config: {
        width: 2,
        height: 1,
        mapping: { [python.id]: '1_0' },
        cellInfo: { '0_0': { label: 'start' }, '1_0': { label: 'python', languageId: python.id } },
        startingPositions: { [red.team.id]: ['0_0'], [blue.team.id]: ['0_0'] },
      },
      state: {},
    },
  });

  return { contest, python, other, problem, red, blue, board };
}

let userCount = 0;

export async function createUser(name: string, teamIds: number[] = [], isAdmin = false) {
  const user = await prisma.user.create({
    data: {
      name,
      email: `${name}-${++userCount}@example.com`,
      isAdmin,
    },
  });
  return await setTeams(user.id, teamIds);
}

/** 1 人の所属をすべて置き換える。判定を通さずに書き込む */
export async function setTeams(userId: string, teamIds: number[]) {
  await prisma.teamMember.deleteMany({ where: { userId } });
  const teams = await prisma.team.findMany({ where: { id: { in: teamIds } } });
  await prisma.teamMember.createMany({
    data: teams.map((team) => ({ userId, teamId: team.id, contestId: team.contestId })),
  });
  return { ...(await prisma.user.findUniqueOrThrow({ where: { id: userId } })), teams };
}
