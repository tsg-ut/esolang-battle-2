import { expect, test } from 'vitest';

import { type ContestAbilities, decideContestAbilities, getContestPhase } from './policy';

const ALL: (keyof ContestAbilities)[] = [
  'viewOverview',
  'viewContent',
  'submit',
  'viewAllSubmissions',
  'viewHiddenCases',
  'viewManagement',
  'manage',
];
const PARTICIPANT_ALL = ALL.filter((name) => name !== 'viewManagement' && name !== 'manage');

// 仕様の表と照らし合わせられるように、計算せずに書く
test.each([
  [null, 'PUBLIC', 'BEFORE', ['viewOverview']],
  [null, 'PUBLIC', 'RUNNING', ['viewOverview', 'viewContent', 'submit']],
  [null, 'PUBLIC', 'AFTER', PARTICIPANT_ALL],
  [null, 'PRIVATE', 'BEFORE', []],
  [null, 'PRIVATE', 'RUNNING', []],
  [null, 'PRIVATE', 'AFTER', []],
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
