import { Queue } from 'bullmq';
import { ChildProcess, spawn } from 'node:child_process';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';

import { REDIS_CONFIG } from '@esolang-battle/common';
import { prisma } from '@esolang-battle/db';

import {
  createContestFixture,
  createUser,
  resetDatabase,
} from '../../../packages/db/test/fixtures';

const connection = { url: REDIS_CONFIG.url, ...REDIS_CONFIG.options };
const submissionQueue = new Queue('submission', { connection });

let worker: ChildProcess;

/** ビルドした worker を、本番と同じく別のプロセスとして動かす */
async function startWorker(env: Record<string, string> = {}) {
  const child = spawn('node', ['dist/index.js'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout?.on('data', (chunk) => String(chunk).includes('Worker started') && resolve());
    child.once('exit', (code) => reject(new Error(`Worker exited with ${code}`)));
  });
  return child;
}

async function submit(
  fixture: Awaited<ReturnType<typeof createContestFixture>>,
  userId: string,
  code: string
) {
  const submission = await prisma.submission.create({
    data: {
      code: Buffer.from(code),
      codeLength: code.length,
      submittedAt: new Date(),
      languageId: fixture.python.id,
      problemId: fixture.problem.id,
      userId,
    },
  });
  await submissionQueue.add('evaluate', { submissionId: submission.id });
  return submission.id;
}

const statusOf = async (id: number) =>
  (await prisma.submission.findUniqueOrThrow({ where: { id } })).status;

const waitForJudge = async (ids: number[]) => {
  for (const id of ids) {
    await expect.poll(() => statusOf(id), { timeout: 80_000, interval: 200 }).not.toBe('WJ');
  }
};

const waitForBoard = (boardId: number, submissionId: number) =>
  expect
    .poll(
      async () =>
        (await prisma.board.findUniqueOrThrow({ where: { id: boardId } }))
          .lastProcessedSubmissionId,
      { timeout: 20_000, interval: 200 }
    )
    .toBe(submissionId);

const ECHO = 'print(input())';

beforeAll(async () => {
  worker = await startWorker({ SUBMISSION_CONCURRENCY: '2' });
});

beforeEach(async () => {
  await submissionQueue.obliterate({ force: true });
  await resetDatabase();
});

afterAll(async () => {
  worker?.kill('SIGKILL');
  await submissionQueue.close();
});

test('提出の順番に盤面へ反映する', async () => {
  const fixture = await createContestFixture();
  const { red, blue, board } = fixture;
  // 後の提出が先に判定を終えても、先の提出から反映される。同点では先の提出が残る
  const slow = await submit(fixture, red.user.id, `import time;time.sleep(1);${ECHO}`);
  const same = await submit(fixture, blue.user.id, `import time;time.sleep(0);${ECHO}`);
  await waitForJudge([slow, same]);
  await waitForBoard(board.id, same);

  expect(await statusOf(slow)).toBe('AC');
  const { state } = await prisma.board.findUniqueOrThrow({ where: { id: board.id } });
  expect(state).toMatchObject({ '1_0': { ownerTeamIds: [red.team.id], submissionIds: [slow] } });

  const shorter = await submit(fixture, blue.user.id, ECHO);
  await waitForJudge([shorter]);
  await waitForBoard(board.id, shorter);
  const updated = await prisma.board.findUniqueOrThrow({ where: { id: board.id } });
  expect(updated.state).toMatchObject({
    '1_0': { ownerTeamIds: [blue.team.id], submissionIds: [shorter] },
  });
});

test('チームに所属しない提出は判定するが、盤面に反映しない', async () => {
  const fixture = await createContestFixture();
  const guest = await createUser('guest');
  const id = await submit(fixture, guest.id, ECHO);
  await waitForJudge([id]);
  await waitForBoard(fixture.board.id, id);

  expect(await statusOf(id)).toBe('AC');
  const { state } = await prisma.board.findUniqueOrThrow({ where: { id: fixture.board.id } });
  expect(state).toMatchObject({ '1_0': { ownerTeamIds: [], submissionIds: [] } });
});

test('失敗の種類ごとにステータスを分け、時間を記録する', async () => {
  const fixture = await createContestFixture();
  const user = fixture.red.user.id;
  const wrong = await submit(fixture, user, 'print("sample")');
  const error = await submit(fixture, user, 'import sys;sys.exit(1)');
  const loop = await submit(fixture, user, `x=input();print(x)\nwhile x=="hidden":pass`);
  await waitForJudge([wrong, error, loop]);

  expect(await statusOf(wrong)).toBe('WA');
  expect(await statusOf(error)).toBe('RE');
  expect(await statusOf(loop)).toBe('TLE');
  const executions = await prisma.execution.findMany({
    where: { submissionId: loop },
    orderBy: { testcaseId: 'asc' },
  });
  expect(executions.map((e) => e.status)).toEqual(['AC', 'TLE']);

  await expect
    .poll(() => prisma.executionMetric.findMany({ where: { submissionId: loop } }))
    .toMatchObject([{ kind: 'SUBMISSION', timedOut: true, failed: false }]);
});

test('イメージがない言語の提出は IE にし、後の提出の反映を止めない', async () => {
  const fixture = await createContestFixture();
  const { red, python, board } = fixture;
  await prisma.language.update({
    where: { id: python.id },
    data: { dockerImageId: 'esolang/no-such-image' },
  });
  const broken = await submit(fixture, red.user.id, ECHO);
  await waitForJudge([broken]);
  expect(await statusOf(broken)).toBe('IE');

  await prisma.language.update({
    where: { id: python.id },
    data: { dockerImageId: 'esolang/python3' },
  });
  const fixed = await submit(fixture, red.user.id, ECHO);
  await waitForJudge([fixed]);
  await waitForBoard(board.id, fixed);
  expect(await statusOf(fixed)).toBe('AC');
});
