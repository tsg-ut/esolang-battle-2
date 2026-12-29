import { parseArgs } from 'node:util';

import { prisma } from '@esolang-battle/db';

import { findSubmissionToJudge, judge } from './jobs/submission';
import { executionBackend } from './lib/execution/runner';
import { findLanguages } from './lib/images/languages';

// scripts/check-judge.sh が worker のコンテナの中で実行する。
// 判定済みの提出をもう一度実行し、記録されている結果と同じになるかを調べる。DB は変更しない
const PARALLEL = 4;

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: { contest: { type: 'string' }, limit: { type: 'string', default: '200' } },
});
const contestId = options.contest === undefined ? undefined : Number(options.contest);
const limit = Number(options.limit);
if (Number.isNaN(contestId) || !(limit > 0)) throw new Error('Invalid --contest or --limit');

type Verdict = 'same' | 'different' | 'timing';
const counts: Record<Verdict, number> = { same: 0, different: 0, timing: 0 };

async function check(id: number): Promise<Verdict> {
  const submission = await findSubmissionToJudge(id);
  if (!submission) return 'same';
  const recorded = await prisma.execution.findMany({
    where: { submissionId: id },
    select: { testcaseId: true, status: true },
  });

  const differences: string[] = [];
  // 制限時間の境界にあるケースは、実行するたびに結果が変わりうる
  let timingCases = 0;
  let otherCases = 0;
  const compare = (name: string, before: unknown, after: unknown) => {
    if (before === after) return false;
    differences.push(`${name} ${before} -> ${after}`);
    return true;
  };
  try {
    const result = await judge(submission, (testCaseId, _, { status }) => {
      const before = recorded.find((execution) => execution.testcaseId === testCaseId)?.status;
      if (!compare(`ケース ${testCaseId}:`, before ?? 'なし', status)) return;
      if (before === 'TLE' || status === 'TLE') timingCases++;
      else otherCases++;
    });
    compare('結果', submission.status, result.status);
    compare('点数', submission.score, result.finalScore);
  } catch (err) {
    otherCases++;
    differences.push(`判定できない: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (differences.length === 0) return 'same';

  const timing = timingCases > 0 && otherCases === 0;
  console.log(
    `${timing ? '時間切れによる違い' : '違い'}: 提出 ${id} (${submission.language.name}): ${differences.join('、')}`
  );
  return timing ? 'timing' : 'different';
}

const languages = await findLanguages(positionals);
// 言語と結果の組み合わせごとに、最も新しい提出を 1 件ずつ選ぶ。言語を指定したときは、問題ごとにも選ぶ
const submissions = await prisma.submission.findMany({
  where: {
    status: { notIn: ['WJ', 'IE'] },
    problem: { contestId },
    languageId: { in: languages.map(({ id }) => id) },
  },
  distinct: ['languageId', 'status', ...(positionals.length > 0 ? (['problemId'] as const) : [])],
  orderBy: { id: 'desc' },
  take: limit,
  select: { id: true },
});
console.log(`${submissions.length} 件の提出を実行します (実行先: ${executionBackend})`);

const queue = submissions.map(({ id }) => id);
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) counts[await check(id)]++;
  })
);

console.log(
  `同じ ${counts.same} 件、違い ${counts.different} 件、時間切れによる違い ${counts.timing} 件`
);
await prisma.$disconnect();
process.exit(counts.different > 0 ? 1 : 0);
