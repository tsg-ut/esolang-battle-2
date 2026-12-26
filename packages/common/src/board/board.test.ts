import { describe, expect, test } from 'vitest';

import { getBoardEngine } from './engines/registry';
import { BoardSubmission } from './types';

const submission = (
  id: number,
  teamId: number | null,
  languageId: number,
  score: number,
  problemId = 1
): BoardSubmission => ({
  id,
  problemId,
  languageId,
  userId: `user-${teamId}`,
  codeLength: score,
  score,
  user: { teams: teamId === null ? [] : [{ id: teamId, color: '', contestId: 1 }] },
});

const run = (type: string, config: any, submissions: BoardSubmission[]) => {
  const engine = getBoardEngine(type);
  return engine.recalculate(config, engine.createInitialState(config), submissions, 'ASC');
};

describe('GRID', () => {
  // 0_0 は赤 (1)、2_0 は青 (2) の拠点。言語 10 は間の 1_0
  const config = {
    width: 4,
    height: 1,
    mapping: { 10: '1_0', 11: '3_0' },
    cellInfo: {
      '0_0': { label: 'red' },
      '1_0': { label: 'a', languageId: 10 },
      '2_0': { label: 'blue' },
      '3_0': { label: 'b', languageId: 11 },
    },
    startingPositions: { 1: ['0_0'], 2: ['2_0'] },
  };

  test('短いコードで上書きし、同点なら先の提出を残す', () => {
    const state = run('GRID', config, [
      submission(1, 1, 10, 100),
      submission(2, 2, 10, 100),
      submission(3, 2, 10, 90),
      submission(4, 1, 10, 95),
    ]);
    expect(state['1_0']).toMatchObject({ ownerTeamIds: [2], submissionIds: [3], score: 90 });
  });

  test('隣接していないセルは取れない。隣を取った後なら取れる', () => {
    expect(run('GRID', config, [submission(1, 1, 11, 10)])['3_0'].ownerTeamIds).toEqual([]);
    expect(run('GRID', config, [submission(1, 2, 11, 10)])['3_0'].ownerTeamIds).toEqual([2]);
  });

  test('同点での複数所有を許可できる', () => {
    const state = run('GRID', { ...config, allowMultiOwner: true }, [
      submission(1, 1, 10, 100),
      submission(2, 2, 10, 100),
    ]);
    expect(state['1_0']).toMatchObject({ ownerTeamIds: [1, 2], submissionIds: [1, 2] });
  });
});

describe('TEAM_TARGET', () => {
  const config = {
    width: 2,
    height: 1,
    cells: { '0_0': { teamId: 1, languageId: 10 }, '1_0': { shared: true, problemId: 1 } },
  };

  test('自チームのセルと共有セルを獲得する', () => {
    const state = run('TEAM_TARGET', config, [submission(1, 1, 10, 5), submission(2, 2, 10, 5)]);
    expect(state['0_0']).toMatchObject({ ownerTeamIds: [1], submissionIds: [1] });
    expect(state['1_0']).toMatchObject({ ownerTeamIds: [1, 2], submissionIds: [1, 2] });
  });
});

describe('RANKING_TABLE', () => {
  const config = { teams: [{ teamId: 1 }, { teamId: 2 }] };

  test('チームごとに最良の提出を残し、順位を付ける', () => {
    const state = run('RANKING_TABLE', config, [
      submission(1, 1, 10, 100),
      submission(2, 2, 10, 80),
      submission(3, 1, 10, 90),
    ]);
    expect(state['1']).toMatchObject({ submissionIds: [3], rank: 2 });
    expect(state['2']).toMatchObject({ submissionIds: [2], rank: 1 });
  });
});

test.each([
  [
    'GRID',
    {
      width: 1,
      height: 1,
      mapping: { 10: '0_0' },
      cellInfo: { '0_0': { label: 'a', languageId: 10 } },
    },
  ],
  ['CROSS_GRID', { problemIds: [1], languageIds: [10], problemInfo: {}, languageInfo: {} }],
  ['TEAM_TARGET', { width: 1, height: 1, cells: { '0_0': { shared: true, problemId: 1 } } }],
  ['RANKING_TABLE', { teams: [{ teamId: 1 }] }],
])('%s: チームのない提出は盤面を変えない', (type, config) => {
  expect(run(type, config, [submission(1, null, 10, 5)])).toEqual(run(type, config, []));
});
