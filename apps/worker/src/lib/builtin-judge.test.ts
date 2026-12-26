import { expect, test } from 'vitest';

import { runBuiltinAggregator, runBuiltinChecker } from './builtin-judge';

const check = (name: string, expectedOutput: string, stdout: string, config = {}, exitCode = 0) =>
  runBuiltinChecker(name, {
    testCase: { input: '', expectedOutput, isSample: false },
    execution: { stdout, stderr: '', exitCode, durationMs: 0, timedOut: false },
    config,
  }).status;

test.each([
  ['EXACT', 'a', 'a', 'AC'],
  ['EXACT', 'a', 'a\n', 'WA'],
  ['TRIM', 'a', ' a\n', 'AC'],
  ['TRIM', 'a b', 'a  b', 'WA'],
  ['WHITESPACE', 'a b', 'a \n b', 'AC'],
  ['IGNORE_CASE', 'Hello', 'hELLO', 'AC'],
  ['FLOAT', '1', '1.00000001', 'AC'],
  ['FLOAT', '1', '1.1', 'WA'],
  ['FLOAT', '1', 'x', 'WA'],
  ['CONTAINS', 'b', 'abc', 'AC'],
])('%s: 期待 %j、出力 %j は %s', (name, expected, actual, status) => {
  expect(check(name, expected, actual)).toBe(status);
});

test('存在しないチェッカーは、参加者の失敗にせず例外にする', () => {
  expect(() => check('NO_SUCH_CHECKER', 'a', 'a')).toThrow();
});

test('終了コードが 0 以外なら RE。ignoreExitCode なら出力で判定する', () => {
  expect(check('EXACT', 'a', 'a', {}, 1)).toBe('RE');
  expect(check('EXACT', 'a', 'a', { ignoreExitCode: true }, 1)).toBe('AC');
});

const aggregate = (...statuses: ('AC' | 'WA' | 'TLE' | 'RE')[]) =>
  runBuiltinAggregator('DEFAULT', {
    submission: { id: 1, codeLength: 42, languageId: 1 },
    results: statuses.map((status, i) => ({
      testCaseId: i,
      isSample: false,
      checkerResult: { status, score: 0 },
    })),
    config: {},
  });

test('全ケースが AC ならコード長、それ以外は 0 点にする', () => {
  expect(aggregate('AC', 'AC')).toMatchObject({ status: 'AC', finalScore: 42 });
  expect(aggregate('AC', 'WA')).toMatchObject({ status: 'WA', finalScore: 0 });
  expect(aggregate('WA', 'TLE', 'AC').status).toBe('TLE');
  expect(aggregate('RE', 'TLE').status).toBe('RE');
});
