import { Queue } from 'bullmq';
import { ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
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

  // 所属を変えてから計算し直しても、提出したときのチームのまま
  await prisma.user.update({
    where: { id: blue.user.id },
    data: { teams: { set: [{ id: red.team.id }] } },
  });
  await prisma.board.update({
    where: { id: board.id },
    data: { state: {}, lastProcessedSubmissionId: null },
  });
  await submissionQueue.add('evaluate', { submissionId: shorter });
  await waitForBoard(board.id, shorter);
  const recalculated = await prisma.board.findUniqueOrThrow({ where: { id: board.id } });
  expect(recalculated.state).toEqual(updated.state);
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

const runCommand = (name: string, ...options: string[]) =>
  spawnSync('node', [`dist/${name}.js`, ...options], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
  });

const imageOf = async (id: number) =>
  (await prisma.language.findUniqueOrThrow({ where: { id } })).dockerImageId;

test('言語のイメージの版を固定し、固定した版で判定する', async () => {
  const { red, python, ...fixture } = await createContestFixture();
  const missing = await prisma.language.create({
    data: { name: 'missing', description: '', dockerImageId: 'esolang/no-such-image' },
  });

  // --apply がなければ、表示するだけ
  expect(runCommand('pin-images').stdout).toMatch(
    /変更する: .*: esolang\/python3 -> esolang\/python3@sha256:/
  );
  expect(await imageOf(python.id)).toBe('esolang/python3');

  // 見つからないイメージがあっても、ほかの言語は固定する
  const applied = runCommand('pin-images', '--apply');
  expect(applied.status).toBe(1);
  expect(applied.stdout).toContain(`失敗: ${missing.id} (missing)`);
  expect(await imageOf(python.id)).toMatch(/^esolang\/python3@sha256:[0-9a-f]{64}$/);
  expect(await imageOf(missing.id)).toBe('esolang/no-such-image');

  const id = await submit({ red, python, ...fixture }, red.user.id, ECHO);
  await waitForJudge([id]);
  expect(await statusOf(id)).toBe('AC');
});

test('言語を指定して、版を上げる、指定した版にする、前の版に戻す', async () => {
  const { python } = await createContestFixture();
  const other = await prisma.language.create({
    data: { name: 'C++ (gcc)', description: '', dockerImageId: 'esolang/cpp-gcc' },
  });
  const pin = (...options: string[]) => {
    const { status, stdout, stderr } = runCommand('pin-images', ...options);
    expect(status, stdout + stderr).toBe(0);
    return stdout;
  };

  // 記録がなければ、戻せない
  expect(runCommand('pin-images', '--revert', 'python3', '--apply').status).toBe(1);

  pin('--to', '2.5.0', 'python3', '--apply');
  const old = await imageOf(python.id);
  // 固定済みの言語は、--update を付けたときだけ上げる
  expect(pin('python3', '--apply')).toContain('変更なし');
  pin('--update', String(python.id), '--apply');
  const latest = await imageOf(python.id);
  expect(latest).toMatch(/^esolang\/python3@sha256:[0-9a-f]{64}$/);
  expect(latest).not.toBe(old);

  // --apply がなければ戻さない。続けて戻すと、戻す前の版になる
  expect(pin('--revert', 'python3')).toContain(`${latest} -> ${old}`);
  expect(await imageOf(python.id)).toBe(latest);
  pin('--revert', 'python3', '--apply');
  expect(await imageOf(python.id)).toBe(old);
  pin('--revert', 'python3', '--apply');
  expect(await imageOf(python.id)).toBe(latest);
  expect(pin('--history', String(python.id)).match(/ -> /g)).toHaveLength(4);

  // 管理画面での変更からも戻せる
  await prisma.language.update({ where: { id: python.id }, data: { dockerImageId: 'broken' } });
  await prisma.adminLog.create({
    data: {
      adminId: 'admin',
      action: 'adminUpsertLanguage',
      input: { id: python.id, name: 'python', dockerImageId: 'broken' },
      resultId: String(python.id),
      succeeded: true,
    },
  });
  pin('--revert', String(python.id), '--apply');
  expect(await imageOf(python.id)).toBe(latest);

  expect(pin('--tags', 'python3')).toContain('2.5.0');
  expect(pin('--list')).toContain(`${python.id}\tpython\t${latest}\n`);
  // 指定していない言語は変えない。指定に誤りがあれば、何も変えない
  expect(await imageOf(other.id)).toBe('esolang/cpp-gcc');
  for (const options of [
    ['--update', 'c++ (gcc)', 'typo'],
    ['--to', '2.5.0'],
    ['--to', 'no-such-tag', 'cpp-gcc'],
    ['--revert'],
    ['--update', '--revert', 'cpp-gcc'],
  ]) {
    expect(runCommand('pin-images', ...options, '--apply').status, options.join(' ')).toBe(1);
  }
  expect(await imageOf(other.id)).toBe('esolang/cpp-gcc');
});

// 時間切れになる提出を 4 回実行するため、Modal では既定の 90 秒に収まらない
test('同じ提出を再判定しても、同じ結果になる', async () => {
  const fixture = await createContestFixture();
  const user = fixture.red.user.id;
  const ids: number[] = [];
  for (const code of [
    ECHO,
    'print("sample")',
    'import sys;sys.exit(1)',
    `x=input();print(x)\nwhile x=="hidden":pass`,
  ]) {
    ids.push(await submit(fixture, user, code));
  }
  await waitForJudge(ids);

  const results = () =>
    prisma.submission.findMany({
      orderBy: { id: 'asc' },
      select: {
        status: true,
        score: true,
        message: true,
        executions: {
          orderBy: { testcaseId: 'asc' },
          select: { testcaseId: true, status: true, stdout: true, stderr: true, message: true },
        },
      },
    });
  const before = await results();
  expect(before.map(({ status }) => status)).toEqual(['AC', 'WA', 'RE', 'TLE']);

  const same = runCommand('check-judge');
  expect(same.stdout).toContain('同じ 4 件、違い 0 件、時間切れによる違い 0 件');
  expect(same.status).toBe(0);
  expect(runCommand('check-judge', 'typo').status).toBe(1);
  expect(await results()).toEqual(before);

  await prisma.submission.updateMany({ data: { status: 'WJ', score: null } });
  for (const id of ids) await submissionQueue.add('evaluate', { submissionId: id });
  await waitForJudge(ids);
  expect(await results()).toEqual(before);

  // 記録と違う結果になる提出を見つける
  await prisma.execution.updateMany({ where: { submissionId: ids[1] }, data: { status: 'AC' } });
  await prisma.execution.updateMany({ where: { submissionId: ids[3] }, data: { status: 'AC' } });
  const different = runCommand('check-judge');
  expect(different.stdout).toContain(`\n違い: 提出 ${ids[1]} `);
  expect(different.stdout).toContain(`時間切れによる違い: 提出 ${ids[3]} `);
  expect(different.stdout).toContain('同じ 2 件、違い 1 件、時間切れによる違い 1 件');
  expect(different.status).toBe(1);
}, 240_000);

const containerIds = (...options: string[]) =>
  execFileSync('docker', [
    'ps',
    '--quiet',
    '--filter',
    'label=com.esolang-battle.container-type=worker-task',
    ...options,
  ])
    .toString()
    .split('\n')
    .filter(Boolean);

const runningContainers = () => containerIds().length;

test('終了の指示を受けたら、判定を終えてから止まる', async () => {
  const fixture = await createContestFixture();
  worker.kill('SIGKILL');
  const stopping = await startWorker();
  const running = await submit(fixture, fixture.red.user.id, `import time;time.sleep(2);${ECHO}`);
  await expect.poll(runningContainers, { timeout: 10_000 }).toBeGreaterThan(0);

  const exited = once(stopping, 'exit');
  stopping.kill('SIGTERM');
  const waiting = await submit(fixture, fixture.blue.user.id, ECHO);
  expect(await exited).toEqual([0, null]);

  expect(await statusOf(running)).toBe('AC');
  // 終了の指示の後に来た提出は受け取らず、次の worker に残す
  expect(await statusOf(waiting)).toBe('WJ');
  expect(await prisma.executionMetric.count({ where: { submissionId: running } })).toBe(1);

  worker = await startWorker();
  await waitForJudge([waiting]);
  await waitForBoard(fixture.board.id, waiting);
});

test('実行先のサービスに接続できない間は提出を待たせ、復旧したら判定する', async () => {
  const fixture = await createContestFixture();
  worker.kill('SIGKILL');
  const disconnected = await startWorker({
    EXECUTION_BACKEND: 'modal',
    MODAL_TOKEN_ID: 'ak-test',
    MODAL_TOKEN_SECRET: 'as-test',
    MODAL_SERVER_URL: 'http://127.0.0.1:1',
  });
  const first = await submit(fixture, fixture.red.user.id, ECHO);
  const second = await submit(fixture, fixture.blue.user.id, ECHO);
  await expect
    .poll(() => prisma.executionMetric.count({ where: { failed: true } }), { timeout: 40_000 })
    .toBeGreaterThan(0);
  await expect.poll(async () => (await submissionQueue.getJobCounts('wait')).wait).toBe(2);
  expect([await statusOf(first), await statusOf(second)]).toEqual(['WJ', 'WJ']);
  // 待っている間は、試行回数を使わない
  const jobs = await submissionQueue.getJobs(['wait']);
  expect(jobs.map((job) => job.attemptsMade)).toEqual([0, 0]);
  disconnected.kill('SIGKILL');

  worker = await startWorker();
  await waitForJudge([first, second]);
  expect([await statusOf(first), await statusOf(second)]).toEqual(['AC', 'AC']);
  await waitForBoard(fixture.board.id, second);
});

test('worker が起動しても、ほかの worker の判定を止めない', async () => {
  const fixture = await createContestFixture();
  const id = await submit(fixture, fixture.red.user.id, `import time;time.sleep(2);${ECHO}`);
  await expect.poll(runningContainers, { timeout: 10_000 }).toBeGreaterThan(0);
  const another = await startWorker();
  await waitForJudge([id]);
  another.kill('SIGKILL');

  expect(await statusOf(id)).toBe('AC');
  // やり直していないこと
  expect(await prisma.executionMetric.count({ where: { submissionId: id } })).toBe(1);
});

test('worker が強制終了したら、判定を自動でやり直す', async () => {
  const fixture = await createContestFixture();
  const id = await submit(fixture, fixture.red.user.id, `import time;time.sleep(3);${ECHO}`);
  await expect.poll(runningContainers, { timeout: 10_000 }).toBeGreaterThan(0);
  const abandoned = containerIds('--all');
  worker.kill('SIGKILL');
  worker = await startWorker();
  await waitForJudge([id]);
  expect(await statusOf(id)).toBe('AC');
  execFileSync('docker', ['rm', '--force', ...abandoned], { stdio: 'ignore' });
});

test('ほかのケースの入力と、前のケースが残したものは見えない', async () => {
  const fixture = await createContestFixture();
  // 2 件目のケースで、前のケースのファイルが見えるか、ほかの入力が置かれていれば WA になる
  const code = `import os,subprocess
x=input()
seen=os.path.exists('/tmp/left') or os.path.exists('/root/left')
others=[f for f in os.listdir('/tmp') if f not in ('solution.src','IN','OUT','ERR','TIME')]
open('/tmp/left','w').close();open('/root/left','w').close()
os.makedirs('/tmp/dir',exist_ok=True);open('/tmp/dir/OUT','w').write('fake')
subprocess.Popen(['sleep','60'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
print('leaked' if seen or others else x)`;
  const id = await submit(fixture, fixture.red.user.id, code);
  await waitForJudge([id]);
  const executions = await prisma.execution.findMany({ where: { submissionId: id } });
  expect(executions.map((e) => Buffer.from(e.stdout ?? []).toString())).toEqual([
    'sample\n',
    'hidden\n',
  ]);
  expect(await statusOf(id)).toBe('AC');
});

test('カスタムチェッカーで判定し、スクリプトの不備は IE にする', async () => {
  const fixture = await createContestFixture();
  const { problem, python, red } = fixture;
  const setChecker = (checkerScript: string) =>
    prisma.problem.update({
      where: { id: problem.id },
      data: { checkerType: 'CUSTOM', checkerScript, checkerLanguageId: python.id },
    });

  await setChecker(`import json,sys
d=json.load(sys.stdin)
ok=d['execution']['stdout']=='custom\\n'
print(json.dumps({'status':'AC' if ok else 'WA','score':1,'message':None}))`);
  const accepted = await submit(fixture, red.user.id, 'print("custom")');
  const wrong = await submit(fixture, red.user.id, ECHO);
  await waitForJudge([accepted, wrong]);
  expect(await statusOf(accepted)).toBe('AC');
  expect(await statusOf(wrong)).toBe('WA');

  await setChecker('raise Exception("bug")');
  const broken = await submit(fixture, red.user.id, 'print("custom")');
  await waitForJudge([broken]);
  expect(await statusOf(broken)).toBe('IE');

  // 判定中のまま終わらせる結果は受け付けない
  await setChecker('print(\'{"status":"WJ","score":0}\')');
  const pending = await submit(fixture, red.user.id, 'print("custom")');
  await waitForJudge([pending]);
  expect(await statusOf(pending)).toBe('IE');
});
