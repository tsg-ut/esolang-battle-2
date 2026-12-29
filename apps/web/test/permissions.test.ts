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
    'adminCreateUser',
    'adminDeleteApiToken',
    'adminDeleteApiTokens',
    'adminDeleteContest',
    'adminDeleteContests',
    'adminDeleteLanguage',
    'adminDeleteLanguages',
    'adminDeleteProblem',
    'adminDeleteProblems',
    'adminDeleteSubmission',
    'adminDeleteSubmissions',
    'adminDeleteTeam',
    'adminDeleteTeams',
    'adminDeleteTestCase',
    'adminDeleteTestCases',
    'adminDeleteUser',
    'adminDeleteUsers',
    'adminGetApiTokens',
    'adminGetBoard',
    'adminGetBoardByContestId',
    'adminGetBoards',
    'adminGetContest',
    'adminGetContests',
    'adminGetLanguage',
    'adminGetLanguages',
    'adminGetLogs',
    'adminGetProblem',
    'adminGetProblems',
    'adminGetSubmission',
    'adminGetSubmissions',
    'adminGetTeam',
    'adminGetTeams',
    'adminGetTestCase',
    'adminGetTestCases',
    'adminGetUser',
    'adminGetUsers',
    'adminRecalculateBoard',
    'adminRejudgeSubmissions',
    'adminUpdateProblemLanguages',
    'adminUpdateSubmission',
    'adminUpdateUser',
    'adminUpdateUserTeam',
    'adminUpsertBoard',
    'adminUpsertContest',
    'adminUpsertLanguage',
    'adminUpsertProblem',
    'adminUpsertTeam',
    'adminUpsertTestCase',
  ],
};

test('すべての API に、決めたとおりの権限が必要', async () => {
  const { red } = await createContestFixture();
  // 権限は入力の検証より先に確かめるため、入力なしで呼べば分かる
  const call = (caller: Caller, name: string) =>
    outcome((caller as unknown as Record<string, () => Promise<unknown>>)[name]());

  const actual: Record<keyof typeof REQUIRED_LEVEL, string[]> = { public: [], login: [], root: [] };
  for (const name of Object.keys(appRouter._def.procedures).sort()) {
    if ((await call(callerFor(null), name)) !== 'UNAUTHORIZED') actual.public.push(name);
    else if ((await call(callerFor(red.user), name)) !== 'FORBIDDEN') actual.login.push(name);
    else actual.root.push(name);
  }
  expect(actual).toEqual(REQUIRED_LEVEL);
});

// red と mate は同じチーム、blue は別のチーム、guest はチームに所属しない
const VIEWERS = ['anonymous', 'guest', 'red', 'mate', 'blue', 'admin'] as const;
type Viewer = (typeof VIEWERS)[number];

async function createScene(options: { period: ContestPeriod; isPublic: boolean }) {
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
const needsLogin = (outcomes: Outcomes): Outcomes => ({ ...outcomes, anonymous: 'UNAUTHORIZED' });

// overview: 名前、時刻、チーム。content: 問題、盤面、順位表。submit: 提出
const CONTEST_ACCESS = [
  { isPublic: true, period: 'before', overview: everyone, content: onlyAdmin },
  { isPublic: true, period: 'running', overview: everyone, content: everyone },
  { isPublic: true, period: 'over', overview: everyone, content: everyone },
  { isPublic: false, period: 'before', overview: onlyAdmin, content: onlyAdmin },
  { isPublic: false, period: 'running', overview: onlyAdmin, content: onlyAdmin },
  { isPublic: false, period: 'over', overview: onlyAdmin, content: onlyAdmin },
] as const;

describe.each(CONTEST_ACCESS)(
  'コンテスト (公開: $isPublic、時期: $period)',
  ({ isPublic, period, overview, content }) => {
    test('見られる人と提出できる人', async () => {
      const { contest, problem, python, red, users, callers } = await createScene({
        isPublic,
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
    period: 'before',
    list: { guest: nothing, red: nothing, mate: nothing, blue: nothing, admin: EVERY_SUBMISSION },
  },
  {
    isPublic: true,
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
    period: 'running',
    list: { guest: nothing, red: nothing, mate: nothing, blue: nothing, admin: EVERY_SUBMISSION },
  },
  {
    isPublic: false,
    period: 'over',
    list: { guest: nothing, red: nothing, mate: nothing, blue: nothing, admin: EVERY_SUBMISSION },
  },
] as const;

test.each(VISIBLE_SUBMISSIONS)(
  '見られる提出は、一覧、件数、REST API、詳細で同じ (公開: $isPublic、時期: $period)',
  async ({ isPublic, period, list }) => {
    const { contest, callers, users, blue, submissionIds } = await createScene({
      isPublic,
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
