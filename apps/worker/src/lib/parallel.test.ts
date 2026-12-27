import { describe, expect, it, vi } from 'vitest';

import { ExecutionResult, SKIPPED_RESULT } from './execution';
import { runCasesInParallel } from './parallel';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const result = (timedOut = false): ExecutionResult => ({
  stdout: Buffer.from('out'),
  stderr: Buffer.alloc(0),
  exitCode: 0,
  durationMs: 1,
  timedOut,
  skipped: false,
});
const cases = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: index + 100, input: String(index) }));

describe('runCasesInParallel', () => {
  it('同時に実行する数を抑えて、すべてのケースの結果を返す', async () => {
    let running = 0;
    let max = 0;
    const results = await runCasesInParallel(cases(20), async () => {
      max = Math.max(max, ++running);
      await wait(2);
      running--;
      return result();
    });
    expect(max).toBe(8);
    expect(Object.keys(results)).toHaveLength(20);
    expect(Object.values(results).every(({ skipped }) => !skipped)).toBe(true);
  });

  it('時間切れが 3 件に達した後のケースは、先に終わっていても実行しなかったものとする', async () => {
    const run = vi.fn(async ({ input }: { input: string | Uint8Array }) => {
      const timedOut = Number(input) < 3;
      await wait(timedOut ? 20 : 1);
      return result(timedOut);
    });
    const results = await runCasesInParallel(cases(6), run);
    expect([100, 101, 102].map((id) => results[id].skipped)).toEqual([false, false, false]);
    expect([103, 104, 105].map((id) => results[id])).toEqual(Array(3).fill(SKIPPED_RESULT));
  });

  it('時間切れが続いたら、残りのケースを始めない', async () => {
    const run = vi.fn(async () => result(true));
    const results = await runCasesInParallel(cases(100), run);
    // 3 件目の時間切れが分かるまでに、2 件だけ追加で始まる
    expect(run.mock.calls.length).toBeLessThanOrEqual(10);
    expect(results[199]).toEqual(SKIPPED_RESULT);
  });

  it('1 つでも実行できなければ、残りを始めずに失敗する', async () => {
    const run = vi.fn(async () => {
      await wait(1);
      throw new Error('unavailable');
    });
    await expect(runCasesInParallel(cases(100), run)).rejects.toThrow('unavailable');
    expect(run).toHaveBeenCalledTimes(8);
  });

  it('ケースがなければ、空の結果を返す', async () => {
    expect(await runCasesInParallel([], async () => result())).toEqual({});
  });
});
