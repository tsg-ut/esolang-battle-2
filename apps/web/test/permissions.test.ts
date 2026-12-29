import { afterAll, beforeEach, describe, expect, test } from 'vitest';

import { prisma } from '@esolang-battle/db';

import {
  type ContestPeriod,
  createContestFixture,
  createUser,
  resetDatabase,
} from '../../../packages/db/test/fixtures';
import {
  boardUpdateQueue,
  connection,
  submissionQueue,
  testQueue,
  testQueueEvents,
} from '../src/server/queue';
import { appRouter } from '../src/server/routers/_app';
import { callerFor } from './caller';

beforeEach(async () => {
  await connection.flushdb();
  await resetDatabase();
});

afterAll(async () => {
  await Promise.all([
    submissionQueue.close(),
    testQueue.close(),
    boardUpdateQueue.close(),
    testQueueEvents.close(),
  ]);
  connection.disconnect();
});

type Caller = ReturnType<typeof callerFor>;

/** 結果を ok かエラーの種類にする */
const outcome = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'ok';
  } catch (err) {
    return (err as { code?: string }).code ?? String(err);
  }
};

/**
 * 呼ぶために必要な権限。API を追加したら、ここにも追加する。
 * コンテストの中身を返す public と login の API は、下の表にも追加する
 */
const REQUIRED_LEVEL = {
  public: [
    'getBoard',
    'getContest',
    'getContests',
    'getLanguage',
    'getLanguages',
    'getManagementRole',
    'getProblem',
    'getStandings',
    'getTeams',
    'getUserProfile',
    'listProblems',
    'me',
    'register',
  ],
  login: [
    'getMeFull',
    'getSubmissionDetail',
    'getSubmissions',
    'getSubmissionsRest',
    'getSubmittableLanguageIdsForTeam',
    'revertToProviderImage',
    'submitCode',
    'testCode',
    'updateMe',
    'updatePassword',
  ],
  root: [
    'adminCreateApiToken',
    'adminCreateContest',
    'adminCreateUser',
    'adminDeleteApiToken',
    'adminDeleteApiTokens',
    'adminDeleteLanguage',
    'adminDeleteLanguages',
    'adminDeleteUser',
    'adminDeleteUsers',
    'adminGetApiTokens',
    'adminGetLanguage',
    'adminGetLanguages',
    'adminGetUser',
    'adminGetUsers',
    'adminUpdateUser',
    'adminUpdateUserTeam',
    'adminUpsertLanguage',
  ],
};

type Fixture = Awaited<ReturnType<typeof createManagementScene>>;

/** 管理画面の一覧。管理できるコンテストの分だけを返す */
const MANAGED_LISTS: Record<string, unknown> = {
  adminGetBoards: undefined,
  adminGetContests: undefined,
  adminGetProblems: undefined,
  adminGetSubmissions: undefined,
  adminGetTeams: undefined,
  adminGetTestCases: {},
  adminGetLogs: { page: 1, pageSize: 10 },
};

type Level = 'tester' | 'admin' | 'root';

/** コンテストごとの管理 API に必要な役割と、その入力。上から順に呼ぶため、削除は最後に置く */
const CONTEST_MANAGEMENT: Record<string, [Level, (fixture: Fixture) => unknown]> = {
  adminGetContest: ['tester', ({ contest }) => ({ id: contest.id })],
  adminGetTeam: ['tester', ({ red }) => ({ id: red.team.id })],
  adminGetProblem: ['tester', ({ problem }) => ({ id: problem.id })],
  adminGetTestCase: ['tester', ({ problem }) => ({ id: problem.testCases[0].id })],
  adminGetBoard: ['tester', ({ board }) => ({ id: board.id })],
  adminGetBoardByContestId: ['tester', ({ contest }) => ({ contestId: contest.id })],
  adminGetSubmission: ['tester', ({ submissionId }) => ({ id: submissionId })],
  adminGetContestStaff: ['tester', ({ contest }) => ({ contestId: contest.id })],
  adminSearchUsers: ['admin', ({ contest }) => ({ contestId: contest.id, name: 'red' })],
  adminUpdateContest: [
    'admin',
    ({ contest: { id, name, startAt, endAt, isPublic, scoreOrder } }) => ({
      id,
      name: `${name}!`,
      startAt,
      endAt,
      visibility: isPublic ? 'PUBLIC' : 'PRIVATE',
      scoreOrder,
    }),
  ],
  adminAppointContestStaff: [
    'admin',
    ({ contest, candidate }) => ({ contestId: contest.id, userId: candidate.id, role: 'TESTER' }),
  ],
  adminRevokeContestStaff: [
    'admin',
    ({ contest, candidate }) => ({ contestId: contest.id, userId: candidate.id }),
  ],
  adminDeleteContestStaff: [
    'root',
    ({ contest, candidate }) => ({ contestId: contest.id, userId: candidate.id }),
  ],
  adminUpsertTeam: [
    'admin',
    ({ contest, red }) => ({ id: red.team.id, contestId: contest.id, color: '#00ff00' }),
  ],
  adminUpsertProblem: [
    'admin',
    ({ contest, problem }) => ({
      id: problem.id,
      contestId: contest.id,
      title: 'new',
      problemStatement: 'new',
    }),
  ],
  adminUpdateProblemLanguages: [
    'admin',
    ({ problem, python }) => ({ problemId: problem.id, languageIds: [python.id] }),
  ],
  adminUpsertTestCase: [
    'admin',
    ({ problem }) => ({
      id: problem.testCases[0].id,
      problemId: problem.id,
      input: 'new',
      output: 'new',
      isSample: true,
    }),
  ],
  adminUpsertBoard: [
    'admin',
    ({ board, contest }) => ({
      id: board.id,
      contestId: contest.id,
      type: board.type,
      config: board.config,
    }),
  ],
  adminRecalculateBoard: ['admin', ({ board }) => ({ boardId: board.id })],
  adminRejudgeSubmissions: ['admin', ({ submissionId }) => ({ ids: [submissionId] })],
  adminUpdateSubmission: ['root', ({ submissionId }) => ({ id: submissionId, score: 1 })],
  adminDeleteSubmission: ['root', ({ submissionId }) => ({ id: submissionId })],
  adminDeleteSubmissions: ['root', ({ secondSubmissionId }) => ({ ids: [secondSubmissionId] })],
  adminDeleteTestCase: ['admin', ({ problem }) => ({ id: problem.testCases[0].id })],
  adminDeleteTestCases: ['admin', ({ problem }) => ({ ids: [problem.testCases[1].id] })],
  adminDeleteTeam: ['admin', ({ red }) => ({ id: red.team.id })],
  adminDeleteTeams: ['admin', ({ blue }) => ({ ids: [blue.team.id] })],
  adminDeleteProblem: ['admin', ({ problem }) => ({ id: problem.id })],
  adminDeleteProblems: ['admin', ({ secondProblem }) => ({ ids: [secondProblem.id] })],
  adminDeleteContests: ['root', ({ emptyContest }) => ({ ids: [emptyContest.id] })],
  adminDeleteContest: ['root', ({ contest }) => ({ id: contest.id })],
};

/** 2 つのコンテストの権限が必要な API。copy.test.ts で確かめる */
const COPY_APIS = ['adminCopyProblems', 'adminCopyTeams'];

const callByName = (caller: Caller, name: string, input?: unknown) =>
  outcome((caller as unknown as Record<string, (input: unknown) => Promise<unknown>>)[name](input));

test('すべての API に、決めたとおりの権限が必要', async () => {
  const { red } = await createContestFixture();
  const contestApis = Object.keys(CONTEST_MANAGEMENT);
  const managedLists = Object.keys(MANAGED_LISTS);

  // 入力なしで呼び、ログインと Root の権限が足りないことだけを見分ける。
  // コンテストの管理は、対象が分からないと判定できないため、次のテストで確かめる
  const actual: Record<keyof typeof REQUIRED_LEVEL, string[]> = { public: [], login: [], root: [] };
  for (const name of Object.keys(appRouter._def.procedures).sort()) {
    if ((await callByName(callerFor(null), name)) !== 'UNAUTHORIZED') actual.public.push(name);
    else if ((await callByName(callerFor(red.user), name)) !== 'FORBIDDEN') actual.login.push(name);
    else actual.root.push(name);
  }
  expect(actual).toEqual({
    public: REQUIRED_LEVEL.public,
    login: [...REQUIRED_LEVEL.login, ...contestApis, ...COPY_APIS].sort(),
    root: [...REQUIRED_LEVEL.root, ...managedLists].sort(),
  });
});

/** 管理の対象と、別のコンテストのスタッフを含む利用者を作る */
async function createManagementScene(options: { isPublic: boolean; period: ContestPeriod }) {
  const fixture = await createContestFixture(options);
  const { contest, problem, python, red } = fixture;
  const other = await createContestFixture();

  const appoint = async (name: string, contestId: number, role: 'ADMIN' | 'TESTER') => {
    const user = await createUser(name);
    await prisma.contestStaff.create({ data: { contestId, userId: user.id, role } });
    return user;
  };
  const createSubmission = async () =>
    (
      await prisma.submission.create({
        data: {
          code: Buffer.from('1'),
          codeLength: 1,
          submittedAt: contest.startAt,
          userId: red.user.id,
          languageId: python.id,
          problemId: problem.id,
        },
      })
    ).id;
  return {
    ...fixture,
    other,
    candidate: await createUser('candidate'),
    submissionId: await createSubmission(),
    secondSubmissionId: await createSubmission(),
    secondProblem: await prisma.problem.create({
      data: { title: 'second', problemStatement: '', contestId: contest.id },
    }),
    emptyContest: await prisma.contest.create({
      data: { name: 'empty', startAt: contest.startAt, endAt: contest.endAt, isPublic: true },
    }),
    users: {
      participant: red.user,
      otherAdmin: await appoint('otherAdmin', other.contest.id, 'ADMIN'),
      tester: await appoint('tester', contest.id, 'TESTER'),
      admin: await appoint('admin', contest.id, 'ADMIN'),
      root: await createUser('root', [], true),
    },
  };
}

const readEverything = async () =>
  JSON.stringify([
    await prisma.contest.findMany({ orderBy: { id: 'asc' } }),
    await prisma.contestStaff.findMany({ orderBy: { userId: 'asc' } }),
    await prisma.team.findMany({ orderBy: { id: 'asc' }, include: { users: true } }),
    await prisma.problem.findMany({
      orderBy: { id: 'asc' },
      include: { testCases: true, acceptedLanguages: true },
    }),
    await prisma.board.findMany({ orderBy: { id: 'asc' } }),
    await prisma.submission.findMany({ orderBy: { id: 'asc' } }),
    await prisma.adminLog.findMany({ orderBy: { id: 'asc' } }),
  ]);

test.each([
  { isPublic: true, period: 'before', refused: 'FORBIDDEN' },
  { isPublic: true, period: 'running', refused: 'FORBIDDEN' },
  { isPublic: true, period: 'over', refused: 'FORBIDDEN' },
  { isPublic: false, period: 'before', refused: 'NOT_FOUND' },
] as const)(
  'コンテストの管理は、そのコンテストのスタッフだけができる (公開: $isPublic、時期: $period)',
  async ({ refused, ...options }) => {
    const scene = await createManagementScene(options);
    const { users } = scene;
    const apis = Object.entries(CONTEST_MANAGEMENT).map(
      ([name, [level, inputOf]]) => ({ name, level, input: inputOf(scene) }) as const
    );
    const expectRefused = async (user: keyof typeof users, name: string, input: unknown) => {
      const isStaff = user === 'tester' || user === 'admin';
      // 別のコンテスト (emptyContest) は公開しているため、いつも FORBIDDEN になる
      const expected = isStaff || name === 'adminDeleteContests' ? 'FORBIDDEN' : refused;
      const actual = await callByName(callerFor(users[user]), name, input);
      expect([user, name, actual]).toEqual([user, name, expected]);
    };

    // 拒んだ操作は、データにも記録にも残らない
    const before = await readEverything();
    for (const { name, level, input } of apis) {
      expect(await callByName(callerFor(null), name, input)).toBe('UNAUTHORIZED');
      await expectRefused('participant', name, input);
      await expectRefused('otherAdmin', name, input);
      if (level !== 'tester') await expectRefused('tester', name, input);
      if (level === 'root') await expectRefused('admin', name, input);
    }
    expect(await readEverything()).toBe(before);

    for (const { name, level, input } of apis) {
      if (level === 'tester') {
        expect([name, await callByName(callerFor(users.tester), name, input)]).toEqual([
          name,
          'ok',
        ]);
      }
      const user = level === 'root' ? users.root : users.admin;
      if (name === 'adminDeleteContest') {
        // 盤面があるコンテストは消せない
        expect(await callByName(callerFor(user), name, input)).toBe('BAD_REQUEST');
        await prisma.board.delete({ where: { id: scene.board.id } });
      }
      expect([name, await callByName(callerFor(user), name, input)]).toEqual([name, 'ok']);
    }
  }
);

test('管理画面の一覧と操作の記録には、担当するコンテストの分だけが出る', async () => {
  const scene = await createManagementScene({ isPublic: false, period: 'running' });
  const { users, contest, other } = scene;
  for (const [name, input] of Object.entries(MANAGED_LISTS)) {
    expect([name, await callByName(callerFor(users.participant), name, input)]).toEqual([
      name,
      'FORBIDDEN',
    ]);
  }

  const contestIdsFor = async (user: typeof users.tester) => {
    const caller = callerFor(user);
    const ids = {
      contests: (await caller.adminGetContests()).map((row) => row.id),
      teams: (await caller.adminGetTeams()).map((row) => row.contestId),
      problems: (await caller.adminGetProblems()).map((row) => row.contestId),
      boards: (await caller.adminGetBoards()).map((row) => row.contestId),
      submissions: (await caller.adminGetSubmissions()).map((row) => row.problem.contest.id),
    };
    const testCases = await caller.adminGetTestCases({});
    const problems = await prisma.problem.findMany({
      where: { testCases: { some: { id: { in: testCases.map((row) => row.id) } } } },
    });
    return {
      ...Object.fromEntries(Object.entries(ids).map(([name, list]) => [name, [...new Set(list)]])),
      testCases: problems.map((row) => row.contestId),
    };
  };
  const only = (id: number, submissions: number[]) => ({
    contests: [id],
    teams: [id],
    problems: [id],
    boards: [id],
    submissions,
    testCases: [id],
  });
  expect(await contestIdsFor(users.tester)).toEqual(only(contest.id, [contest.id]));
  expect(await contestIdsFor(users.admin)).toEqual(only(contest.id, [contest.id]));
  expect(await contestIdsFor(users.otherAdmin)).toEqual(only(other.contest.id, []));
  // 担当外のコンテストを指定しても出ない
  expect(await callerFor(users.otherAdmin).adminGetTeams({ contestId: contest.id })).toEqual([]);

  await callerFor(users.root).adminRecalculateBoard({ boardId: scene.board.id });
  await callerFor(users.root).adminCreateUser({
    email: 'new@example.com',
    name: 'new',
    password: 'long-password',
    isAdmin: false,
  });
  const logsFor = async (user: typeof users.tester) => {
    const { items, total } = await callerFor(user).adminGetLogs({ page: 1, pageSize: 10 });
    expect(total).toBe(items.length);
    return items.map((item) => item.action);
  };
  expect(await logsFor(users.root)).toEqual(['adminCreateUser', 'adminRecalculateBoard']);
  expect(await logsFor(users.admin)).toEqual(['adminRecalculateBoard']);
  expect(await logsFor(users.otherAdmin)).toEqual([]);
  await expect(logsFor(users.tester)).rejects.toMatchObject({ code: 'FORBIDDEN' });
});

test('管理の対象は、入力のコンテストではなく、実際に属するコンテストで判定する', async () => {
  const visible = await createContestFixture();
  const hidden = await createContestFixture({ isPublic: false });
  const admin = await createUser('admin');
  await prisma.contestStaff.create({
    data: { contestId: visible.contest.id, userId: admin.id, role: 'ADMIN' },
  });
  const caller = callerFor(admin);

  // 担当するコンテストを入力しても、非公開のコンテストのものとして拒む
  const contestId = visible.contest.id;
  const problem = { contestId, title: 'new', problemStatement: 'new' };
  const testCase = { problemId: visible.problem.id, input: '', output: '', isSample: true };
  const { red, problem: hiddenProblem } = hidden;
  expect([
    await outcome(caller.adminUpsertTeam({ id: red.team.id, contestId, color: '#00ff00' })),
    await outcome(caller.adminUpsertProblem({ id: hiddenProblem.id, ...problem })),
    await outcome(caller.adminUpsertTestCase({ id: hiddenProblem.testCases[0].id, ...testCase })),
  ]).toEqual(['NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND']);
  expect(
    await outcome(caller.adminDeleteTeams({ ids: [hidden.red.team.id] })),
    '非公開のコンテストの対象は、存在も分からない'
  ).toBe('NOT_FOUND');
  expect(await outcome(caller.adminDeleteTeams({ ids: [999_999] }))).toBe('NOT_FOUND');
  // 1 つでも権限のない対象があれば、何もしない
  const mixed = [visible.red.team.id, hidden.red.team.id];
  expect(await outcome(caller.adminDeleteTeams({ ids: mixed }))).toBe('NOT_FOUND');
  expect(await prisma.team.count()).toBe(4);
});

// red と mate は同じチーム、blue は別のチーム、guest はチームに所属しない
const VIEWERS = ['anonymous', 'guest', 'red', 'mate', 'blue', 'admin'] as const;
type Viewer = (typeof VIEWERS)[number];

async function createScene(options: {
  period: ContestPeriod;
  isPublic: boolean;
  isLimited?: boolean;
}) {
  const fixture = await createContestFixture(options);
  const { contest, problem, python, red, blue } = fixture;
  const users = {
    guest: await createUser('guest'),
    red: red.user,
    mate: await createUser('mate', [red.team.id]),
    blue: blue.user,
    admin: await createUser('admin', [], true),
  };
  const callers: Record<Viewer, Caller> = {
    anonymous: callerFor(null),
    guest: callerFor(users.guest),
    red: callerFor(users.red),
    mate: callerFor(users.mate),
    blue: callerFor(users.blue),
    admin: callerFor(users.admin),
  };

  const submissionIds = new Map<number, string>();
  for (const [name, user] of Object.entries(users)) {
    const { id } = await prisma.submission.create({
      data: {
        code: Buffer.from('1'),
        codeLength: 1,
        submittedAt: contest.startAt,
        status: 'AC',
        score: 1,
        userId: user.id,
        languageId: python.id,
        problemId: problem.id,
      },
    });
    submissionIds.set(id, name);
  }
  return { ...fixture, users, callers, submissionIds };
}

type Outcomes = Record<Viewer, string>;
const all = (value: string): Outcomes => ({
  anonymous: value,
  guest: value,
  red: value,
  mate: value,
  blue: value,
  admin: value,
});
const everyone = all('ok');
const onlyAdmin: Outcomes = { ...all('NOT_FOUND'), admin: 'ok' };
const onlyMembers: Outcomes = { ...onlyAdmin, red: 'ok', mate: 'ok', blue: 'ok' };
const needsLogin = (outcomes: Outcomes): Outcomes => ({ ...outcomes, anonymous: 'UNAUTHORIZED' });

// overview: 名前、時刻、チーム。content: 問題、盤面、順位表。submit: 提出
const CONTEST_ACCESS = [
  { isPublic: true, isLimited: false, period: 'before', overview: everyone, content: onlyAdmin },
  { isPublic: true, isLimited: false, period: 'running', overview: everyone, content: everyone },
  { isPublic: true, isLimited: false, period: 'over', overview: everyone, content: everyone },
  { isPublic: false, isLimited: false, period: 'before', overview: onlyAdmin, content: onlyAdmin },
  { isPublic: false, isLimited: false, period: 'running', overview: onlyAdmin, content: onlyAdmin },
  { isPublic: false, isLimited: false, period: 'over', overview: onlyAdmin, content: onlyAdmin },
  { isPublic: false, isLimited: true, period: 'before', overview: onlyMembers, content: onlyAdmin },
  {
    isPublic: false,
    isLimited: true,
    period: 'running',
    overview: onlyMembers,
    content: onlyMembers,
  },
  { isPublic: false, isLimited: true, period: 'over', overview: onlyMembers, content: onlyMembers },
] as const;

describe.each(CONTEST_ACCESS)(
  'コンテスト (公開: $isPublic、限定公開: $isLimited、時期: $period)',
  ({ isPublic, isLimited, period, overview, content }) => {
    test('見られる人と提出できる人', async () => {
      const { contest, problem, python, red, users, callers } = await createScene({
        isPublic,
        isLimited,
        period,
      });
      const contestId = contest.id;
      const outcomes = async (call: (caller: Caller) => Promise<unknown>) => {
        const entries = [];
        for (const viewer of VIEWERS) entries.push([viewer, await outcome(call(callers[viewer]))]);
        return Object.fromEntries(entries);
      };

      expect(await outcomes((c) => c.getContest({ contestId }))).toEqual(overview);
      expect(await outcomes((c) => c.getTeams({ contestId }))).toEqual(overview);

      expect(await outcomes((c) => c.listProblems({ contestId }))).toEqual(content);
      expect(await outcomes((c) => c.getProblem({ problemId: problem.id }))).toEqual(content);
      expect(await outcomes((c) => c.getBoard({ contestId }))).toEqual(content);
      expect(await outcomes((c) => c.getStandings({ contestId }))).toEqual(content);

      const loggedInContent = needsLogin(content);
      const teamId = red.team.id;
      expect(
        await outcomes((c) => c.getSubmittableLanguageIdsForTeam({ contestId, teamId }))
      ).toEqual(loggedInContent);
      expect(await outcomes((c) => c.getSubmissions({ contestId }))).toEqual(loggedInContent);
      expect(await outcomes((c) => c.getSubmissionsRest({ contestId }))).toEqual(loggedInContent);
      expect(
        await outcomes((c) =>
          c.submitCode({ code: '1', languageId: python.id, problemId: problem.id })
        )
      ).toEqual(loggedInContent);

      // 見られないコンテストは、一覧とプロフィールにも出さない
      for (const viewer of VIEWERS) {
        const contests = await callers[viewer].getContests();
        const profile = await callers[viewer].getUserProfile({ id: users.red.id });
        const count = overview[viewer] === 'ok' ? 1 : 0;
        expect([viewer, contests.length, profile?.teams.length]).toEqual([viewer, count, count]);
      }
    });
  }
);

const EVERY_SUBMISSION = ['guest', 'red', 'mate', 'blue', 'admin'];
const nothing: string[] = [];

// 見られる提出を、提出した人の名前で表す
const VISIBLE_SUBMISSIONS = [
  {
    isPublic: true,
    isLimited: false,
    period: 'before',
    list: { guest: nothing, red: nothing, mate: nothing, blue: nothing, admin: EVERY_SUBMISSION },
  },
  {
    isPublic: true,
    isLimited: false,
    period: 'running',
    list: {
      guest: ['guest'],
      red: ['red', 'mate'],
      mate: ['red', 'mate'],
      blue: ['blue'],
      admin: EVERY_SUBMISSION,
    },
  },
  {
    isPublic: true,
    isLimited: false,
    period: 'over',
    list: {
      guest: EVERY_SUBMISSION,
      red: EVERY_SUBMISSION,
      mate: EVERY_SUBMISSION,
      blue: EVERY_SUBMISSION,
      admin: EVERY_SUBMISSION,
    },
  },
  {
    isPublic: false,
    isLimited: false,
    period: 'running',
    list: { guest: nothing, red: nothing, mate: nothing, blue: nothing, admin: EVERY_SUBMISSION },
  },
  {
    isPublic: false,
    isLimited: false,
    period: 'over',
    list: { guest: nothing, red: nothing, mate: nothing, blue: nothing, admin: EVERY_SUBMISSION },
  },
  {
    isPublic: false,
    isLimited: true,
    period: 'running',
    list: {
      guest: nothing,
      red: ['red', 'mate'],
      mate: ['red', 'mate'],
      blue: ['blue'],
      admin: EVERY_SUBMISSION,
    },
  },
  {
    isPublic: false,
    isLimited: true,
    period: 'over',
    list: {
      guest: nothing,
      red: EVERY_SUBMISSION,
      mate: EVERY_SUBMISSION,
      blue: EVERY_SUBMISSION,
      admin: EVERY_SUBMISSION,
    },
  },
] as const;

test.each(VISIBLE_SUBMISSIONS)(
  '見られる提出は、一覧、件数、REST API、詳細で同じ (公開: $isPublic、限定公開: $isLimited、時期: $period)',
  async ({ isPublic, isLimited, period, list }) => {
    const { contest, callers, users, blue, submissionIds } = await createScene({
      isPublic,
      isLimited,
      period,
    });
    const ids = [...submissionIds.keys()];
    const names = (items: { id: number }[]) =>
      items.map(({ id }) => submissionIds.get(id)).sort((a, b) => order(a) - order(b));
    const order = (name?: string) => EVERY_SUBMISSION.indexOf(name ?? '');

    for (const viewer of ['guest', 'red', 'mate', 'blue', 'admin'] as const) {
      const caller = callers[viewer];
      const visible = list[viewer];

      const details = [];
      for (const submissionId of ids) {
        const detail = await caller.getSubmissionDetail({ submissionId }).catch((err) => {
          if (err.code === 'NOT_FOUND') return null;
          throw err;
        });
        if (detail) details.push(detail);
      }
      expect([viewer, names(details)]).toEqual([viewer, visible]);

      if (visible.length === 0) continue; // 一覧は NOT_FOUND になる (上の表で確認している)
      const input = { contestId: contest.id };
      for (const result of [
        await caller.getSubmissions(input),
        await caller.getSubmissionsRest(input),
      ]) {
        expect([viewer, names(result.items), result.total]).toEqual([
          viewer,
          visible,
          visible.length,
        ]);
      }

      // 絞り込みの条件で、見られる範囲を広げられない
      for (const filter of [{ userId: users.blue.id }, { teamId: blue.team.id }]) {
        const { items } = await caller.getSubmissions({ ...input, ...filter });
        expect(visible).toEqual(expect.arrayContaining(names(items)));
      }
    }
    expect(await outcome(callers.anonymous.getSubmissionDetail({ submissionId: ids[0] }))).toBe(
      'UNAUTHORIZED'
    );
  }
);

test('コンテストを指定しない提出の一覧には、管理者以外は自分の提出だけが出る', async () => {
  const { callers, users, submissionIds } = await createScene({ isPublic: true, period: 'over' });
  const list = async (viewer: Viewer, filter = {}) => {
    const { items } = await callers[viewer].getSubmissions(filter);
    return items.map(({ id }) => submissionIds.get(id));
  };
  expect(await list('red')).toEqual(['red']);
  expect(await list('red', { userId: users.blue.id })).toEqual([]);
  expect(await list('admin')).toHaveLength(EVERY_SUBMISSION.length);
});

test('チームの提出は、同じコンテストで所属するチームのものだけが見られる', async () => {
  const other = await createContestFixture();
  const running = await createScene({ isPublic: true, period: 'running' });
  const contestId = running.contest.id;
  const list = async (user: Parameters<typeof callerFor>[0]) => {
    const { items } = await callerFor(user).getSubmissions({ contestId });
    return items.map(({ id }) => running.submissionIds.get(id));
  };
  expect(await list(other.red.user)).toEqual([]);
  // 両方のコンテストでチームに所属する人
  expect(await list(await createUser('both', [other.red.team.id, running.blue.team.id]))).toEqual([
    'blue',
  ]);
});
