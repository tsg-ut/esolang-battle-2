import { expect, test } from 'vitest';

import {
  type ContestAbilities,
  type ContestSchedule,
  decideContestAbilities,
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
  [null, 'PRIVATE', 'BEFORE', []],
  [null, 'PRIVATE', 'RUNNING', []],
  [null, 'PRIVATE', 'AFTER', []],
  ['TESTER', 'PUBLIC', 'BEFORE', TESTER],
  ['TESTER', 'PUBLIC', 'RUNNING', TESTER],
  ['TESTER', 'PUBLIC', 'AFTER', TESTER],
  ['TESTER', 'PRIVATE', 'BEFORE', TESTER],
  ['TESTER', 'PRIVATE', 'RUNNING', TESTER],
  ['TESTER', 'PRIVATE', 'AFTER', TESTER],
  ['ADMIN', 'PUBLIC', 'BEFORE', ADMIN],
  ['ADMIN', 'PUBLIC', 'RUNNING', ADMIN],
  ['ADMIN', 'PUBLIC', 'AFTER', ADMIN],
  ['ADMIN', 'PRIVATE', 'BEFORE', ADMIN],
  ['ADMIN', 'PRIVATE', 'RUNNING', ADMIN],
  ['ADMIN', 'PRIVATE', 'AFTER', ADMIN],
  ['ROOT', 'PUBLIC', 'BEFORE', ALL],
  ['ROOT', 'PUBLIC', 'RUNNING', ALL],
  ['ROOT', 'PUBLIC', 'AFTER', ALL],
  ['ROOT', 'PRIVATE', 'BEFORE', ALL],
  ['ROOT', 'PRIVATE', 'RUNNING', ALL],
  ['ROOT', 'PRIVATE', 'AFTER', ALL],
] as const)('ロール %s、公開状態 %s、時期 %s', (role, visibility, phase, expected) => {
  const abilities = decideContestAbilities({ role, visibility, phase });
  expect(Object.keys(abilities).sort()).toEqual([...ALL].sort());
  expect(ALL.filter((name) => abilities[name])).toEqual(expected);
});

test('開始と終了の時刻ちょうどは、開催中に含める', () => {
  const contest = { startAt: new Date(1000), endAt: new Date(2000) };
  const phases = [999, 1000, 2000, 2001].map((time) => getContestPhase(contest, new Date(time)));
  expect(phases).toEqual(['BEFORE', 'RUNNING', 'RUNNING', 'AFTER']);
});

const HOUR = 60 * 60 * 1000;
const NOW = 1000 * HOUR;
const schedule = (start: number, end: number, isPublic = true): ContestSchedule => ({
  startAt: new Date(NOW + start * HOUR),
  endAt: new Date(NOW + end * HOUR),
  isPublic,
});

test.each([
  // 開始前
  ['開始を早める', schedule(5, 8), schedule(1, 8), true],
  ['開始と終了を遅らせる', schedule(5, 8), schedule(6, 9), true],
  ['公開をやめる', schedule(5, 8), schedule(5, 8, false), true],
  ['すぐに終わらせる', schedule(5, 8), schedule(-2, -1), false],
  // 開催中
  ['変えない', schedule(-1, 2), schedule(-1, 2), true],
  ['開始を変える', schedule(-1, 2), schedule(1, 2), false],
  ['延長する', schedule(-1, 2), schedule(-1, 3), true],
  ['短縮する', schedule(-1, 2), schedule(-1, 1), false],
  ['公開をやめる', schedule(-1, 2), schedule(-1, 2, false), false],
  ['公開する', schedule(-1, 2, false), schedule(-1, 2), true],
  // 終了後
  ['変えない', schedule(-3, -1), schedule(-3, -1), true],
  ['再開する', schedule(-3, -1), schedule(-3, 1), false],
  ['公開をやめる', schedule(-3, -1), schedule(-3, -1, false), false],
  ['公開する', schedule(-3, -1, false), schedule(-3, -1), true],
] as const)('Contest Admin による時刻と公開状態の変更: %s', (_name, before, after, allowed) => {
  expect(findRestrictedScheduleChange(before, after, new Date(NOW)) === null).toBe(allowed);
});
