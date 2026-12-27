import { MAX_TIMED_OUT_CASES } from '@esolang-battle/common';

import { ExecutionResult, SKIPPED_RESULT, TestCaseWithIO } from './execution';

// 提出 1 件が同時に実行するケースの数
const MAX_PARALLEL_CASES = 8;

/**
 * ケースを並列に実行する。MAX_TIMED_OUT_CASES 件が時間切れになったら、それより後のケースは実行しなかったものとする。
 *
 * 終わった順ではなくケースの順で数える。どのケースが先に終わっても、結果が変わらないようにするため
 */
export async function runCasesInParallel(
  testCases: TestCaseWithIO[],
  run: (testCase: TestCaseWithIO) => Promise<ExecutionResult>
): Promise<Record<number, ExecutionResult>> {
  const results: ExecutionResult[] = [];
  let nextIndex = 0;
  let failed = false;

  const shouldSkip = (index: number) =>
    results.slice(0, index).filter((result) => result?.timedOut).length >= MAX_TIMED_OUT_CASES;

  const work = async () => {
    while (!failed && nextIndex < testCases.length) {
      const index = nextIndex++;
      if (shouldSkip(index)) return;
      try {
        results[index] = await run(testCases[index]);
      } catch (err) {
        // 残りのケースを始めない
        failed = true;
        throw err;
      }
    }
  };
  const outcomes = await Promise.allSettled(Array.from({ length: MAX_PARALLEL_CASES }, work));
  for (const outcome of outcomes) {
    if (outcome.status === 'rejected') throw outcome.reason;
  }

  return Object.fromEntries(
    testCases.map(({ id }, index) => [id, shouldSkip(index) ? SKIPPED_RESULT : results[index]])
  );
}
