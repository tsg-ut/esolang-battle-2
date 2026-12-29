import { expect, test } from 'vitest';

import {
  type ContestAbilities,
  type ContestSchedule,
  decideContestAbilities,
  decideTeamAbilities,
  findExposures,
  findRestrictedScheduleChange,
  getContestPhase,
} from './policy';

const ALL: (keyof ContestAbilities)[] = [
  'viewOverview',
  'viewContent',
  'submit',
  'viewAllSubmissions',
  'viewHiddenCases',
  'viewManagement',
  'manage',
  'administer',
];
const PARTICIPANT_ALL = ALL.slice(0, 5);
const TESTER = ALL.slice(0, 6);
const ADMIN = ALL.slice(0, 7);

// 仕様の表と照らし合わせられるように、計算せずに書く
test.each([
  [null, 'PUBLIC', 'BEFORE', ['viewOverview']],
  [null, 'PUBLIC', 'RUNNING', ['viewOverview', 'viewContent', 'submit']],
  [null, 'PUBLIC', 'AFTER', PARTICIPANT_ALL],
  [null, 'LIMITED', 'BEFORE', []],
  [null, 'LIMITED', 'RUNNING', []],
  [null, 'LIMITED', 'AFTER', []],
  ['TESTER', 'PUBLIC', 'BEFORE', TESTER],
  ['TESTER', 'PUBLIC', 'RUNNING', TESTER],
  ['TESTER', 'PUBLIC', 'AFTER', TESTER],
  ['TESTER', 'LIMITED', 'BEFORE', TESTER],
  ['TESTER', 'LIMITED', 'RUNNING', TESTER],
  ['TESTER', 'LIMITED', 'AFTER', TESTER],
  ['ADMIN', 'PUBLIC', 'BEFORE', ADMIN],
  ['ADMIN', 'PUBLIC', 'RUNNING', ADMIN],
  ['ADMIN', 'PUBLIC', 'AFTER', ADMIN],
  ['ADMIN', 'LIMITED', 'BEFORE', ADMIN],
  ['ADMIN', 'LIMITED', 'RUNNING', ADMIN],
  ['ADMIN', 'LIMITED', 'AFTER', ADMIN],
  ['ROOT', 'PUBLIC', 'BEFORE', ALL],
  ['ROOT', 'PUBLIC', 'RUNNING', ALL],
  ['ROOT', 'PUBLIC', 'AFTER', ALL],
  ['ROOT', 'LIMITED', 'BEFORE', ALL],
  ['ROOT', 'LIMITED', 'RUNNING', ALL],
  ['ROOT', 'LIMITED', 'AFTER', ALL],
] as const)('ロール %s、公開状態 %s、時期 %s', (role, visibility, phase, expected) => {
  const abilities = decideContestAbilities({
    role,
    isMember: false,
    isPublic: visibility === 'PUBLIC',
    phase,
  });
  expect(Object.keys(abilities).sort()).toEqual([...ALL].sort());
  expect(ALL.filter((name) => abilities[name])).toEqual(expected);
});

test.each([
  ['PUBLIC', 'BEFORE', ['viewOverview']],
  ['PUBLIC', 'RUNNING', ['viewOverview', 'viewContent', 'submit']],
  ['PUBLIC', 'AFTER', PARTICIPANT_ALL],
  ['LIMITED', 'BEFORE', ['viewOverview']],
  ['LIMITED', 'RUNNING', ['viewOverview', 'viewContent', 'submit']],
  ['LIMITED', 'AFTER', PARTICIPANT_ALL],
] as const)('チームのメンバー、公開状態 %s、時期 %s', (visibility, phase, expected) => {
  const abilities = decideContestAbilities({
    role: null,
    isMember: true,
    isPublic: visibility === 'PUBLIC',
    phase,
  });
  expect(ALL.filter((name) => abilities[name])).toEqual(expected);
});

test('開始と終了の時刻ちょうどは、開催中に含める', () => {
  const contest = { startAt: new Date(1000), endAt: new Date(2000) };
  const phases = [999, 1000, 2000, 2001].map((time) => getContestPhase(contest, new Date(time)));
  expect(phases).toEqual(['BEFORE', 'RUNNING', 'RUNNING', 'AFTER']);
});

const HOUR = 60 * 60 * 1000;
const NOW = 1000 * HOUR;
const schedule = (
  start: number,
  end: number,
  visibility: 'PUBLIC' | 'LIMITED' = 'PUBLIC'
): ContestSchedule => ({
  startAt: new Date(NOW + start * HOUR),
  endAt: new Date(NOW + end * HOUR),
  isPublic: visibility === 'PUBLIC',
});

test.each([
  // 開始前
  ['開始を早める', schedule(5, 8), schedule(1, 8), true],
  ['開始と終了を遅らせる', schedule(5, 8), schedule(6, 9), true],
  ['公開をやめる', schedule(5, 8), schedule(5, 8, 'LIMITED'), true],
  ['すぐに終わらせる', schedule(5, 8), schedule(-2, -1), false],
  // 開催中
  ['変えない', schedule(-1, 2), schedule(-1, 2), true],
  ['開始を変える', schedule(-1, 2), schedule(1, 2), false],
  ['延長する', schedule(-1, 2), schedule(-1, 3), true],
  ['短縮する', schedule(-1, 2), schedule(-1, 1), false],
  ['公開をやめる', schedule(-1, 2), schedule(-1, 2, 'LIMITED'), false],
  ['公開する', schedule(-1, 2, 'LIMITED'), schedule(-1, 2), true],
  // 終了後
  ['変えない', schedule(-3, -1), schedule(-3, -1), true],
  ['再開する', schedule(-3, -1), schedule(-3, 1), false],
  ['公開をやめる', schedule(-3, -1), schedule(-3, -1, 'LIMITED'), false],
  ['公開する', schedule(-3, -1, 'LIMITED'), schedule(-3, -1), true],
] as const)('Contest Admin による時刻と公開状態の変更: %s', (_name, before, after, allowed) => {
  expect(findRestrictedScheduleChange(before, after, new Date(NOW)) === null).toBe(allowed);
});

const CONTENT = '問題、盤面、順位表';
const RESULTS = '全チームの提出と、すべてのテストケースの入出力';
test.each([
  ['開始前に公開する', schedule(1, 2, 'LIMITED'), schedule(1, 2), []],
  ['開始前に作る', null, schedule(1, 2), []],
  ['開始前に限定公開で作る', null, schedule(1, 2, 'LIMITED'), []],
  ['開催中に限定公開で作る', null, schedule(-1, 1, 'LIMITED'), [`${CONTENT} (チームのメンバー)`]],
  ['名前だけを変える', schedule(-1, 1), schedule(-1, 1), []],
  ['開催中に作る', null, schedule(-1, 1), [`${CONTENT} (誰でも)`]],
  ['すぐに開始する', schedule(1, 2), schedule(-1, 2), [`${CONTENT} (誰でも)`]],
  [
    '開催中に限定公開から公開にする',
    schedule(-1, 1, 'LIMITED'),
    schedule(-1, 1),
    [`${CONTENT} (誰でも)`],
  ],
  ['すぐに終わらせる', schedule(-2, 1), schedule(-2, -1), [`${RESULTS} (ログインした全員)`]],
  [
    '限定公開をすぐに終わらせる',
    schedule(-2, 1, 'LIMITED'),
    schedule(-2, -1, 'LIMITED'),
    [`${RESULTS} (チームのメンバー)`],
  ],
  [
    '終わったコンテストを公開する',
    schedule(-2, -1, 'LIMITED'),
    schedule(-2, -1),
    [`${CONTENT} (誰でも)`, `${RESULTS} (ログインした全員)`],
  ],
] as const)('保存するとすぐに見えるもの: %s', (_name, before, after, expected) => {
  expect(findExposures(before, after, new Date(NOW))).toEqual(expected);
});

test.each([
  // 役割、所属 (admin は Team Admin)、開始前、開始後
  [null, null, [], []],
  [null, 'member', ['view', 'leave'], ['view']],
  [null, 'admin', ['view', 'manage', 'invite', 'leave'], ['view']],
  ['TESTER', null, ['view'], ['view']],
  ['ADMIN', null, ['view', 'manage', 'invite'], ['view', 'manage']],
  ['ROOT', null, ['view', 'manage', 'invite'], ['view', 'manage']],
] as const)('チームでできること (役割 %s、所属 %s)', (role, membership, before, started) => {
  for (const phase of ['BEFORE', 'RUNNING', 'AFTER'] as const) {
    const isMember = membership !== null;
    const contest = decideContestAbilities({ role, isMember, isPublic: true, phase });
    const isTeamAdmin = membership === 'admin';
    const abilities = decideTeamAbilities({ contest, isMember, isTeamAdmin, phase });
    const allowed = Object.entries(abilities).flatMap(([name, isAllowed]) =>
      isAllowed ? [name] : []
    );
    expect([phase, allowed]).toEqual([phase, phase === 'BEFORE' ? before : started]);
  }
});
