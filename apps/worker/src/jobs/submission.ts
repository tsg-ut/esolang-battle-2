import { UnrecoverableError } from 'bullmq';
import { z } from 'zod';

import {
  CASE_TIME_LIMIT_MS,
  CaseCheckerInput,
  CaseCheckerOutput,
  ScoreAggregatorInput,
  ScoreAggregatorOutput,
  TOTAL_TIME_LIMIT_MS,
  caseCheckerOutputSchema,
  isInContestTime,
  scoreAggregatorOutputSchema,
} from '@esolang-battle/common';
import { Prisma, prisma } from '@esolang-battle/db';

import { runAllTestCases, runJudgeScript } from '../lib/execution/runner';
import { ExecutionResult, JudgeScriptError } from '../lib/execution/types';
import { runBuiltinAggregator, runBuiltinChecker } from '../lib/judge/builtin-judge';
import { boardUpdateQueue } from '../queue.js';

const judgeInclude = {
  language: true,
  problem: {
    include: {
      testCases: { orderBy: { id: 'asc' }, include: { checkerLanguage: true } },
      contest: true,
      checkerLanguage: true,
      aggregatorLanguage: true,
    },
  },
} satisfies Prisma.SubmissionInclude;
type SubmissionWithProblem = Prisma.SubmissionGetPayload<{ include: typeof judgeInclude }>;

export async function findSubmissionToJudge(id: number): Promise<SubmissionWithProblem | null> {
  return await prisma.submission.findUnique({ where: { id }, include: judgeInclude });
}

export async function processSubmission(submissionId: number): Promise<{ timedOut: boolean }> {
  const submission = await findSubmissionToJudge(submissionId);

  if (!submission || !submission.problem) return { timedOut: false };

  // 0. 以前の実行結果があれば削除 (再実行用)
  await prisma.execution.deleteMany({
    where: { submissionId: submission.id },
  });

  const { problem } = submission;
  console.log(`[Judge] Processing submission ${submissionId} for problem ${problem.id}`);

  let timedOut = false;
  const finalResult = await judge(submission, async (testCaseId, execResult, checkerResult) => {
    timedOut ||= execResult.timedOut;
    // DBに実行詳細を保存
    await prisma.execution.create({
      data: {
        testcase: { connect: { id: testCaseId } },
        submission: { connect: { id: submission.id } },
        status: checkerResult.status,
        stdout: new Uint8Array(execResult.stdout),
        stderr: new Uint8Array(execResult.stderr),
        message: checkerResult.message,
        executionTime: execResult.durationMs,
        executedAt: new Date(),
      },
    });
  });

  // 最終結果の保存
  const reflected = await isReflectedOnBoard(submission, problem.contest);
  await prisma.submission.update({
    where: { id: submission.id },
    data: {
      score: finalResult.finalScore,
      status: finalResult.status,
      message: finalResult.summaryMessage,
    },
  });

  // 4. ボード更新ジョブをキューに積む
  await requestBoardSync(problem.contestId, reflected);

  return { timedOut };
}

/**
 * 提出を実行して判定する。DB には書き込まない
 */
export async function judge(
  submission: SubmissionWithProblem,
  onCaseJudged: (
    testCaseId: number,
    execResult: ExecutionResult,
    checkerResult: CaseCheckerOutput
  ) => Promise<void> | void
): Promise<ScoreAggregatorOutput> {
  const { problem } = submission;
  const image = submission.language.dockerImageId;
  // 再試行しても直らないため、すぐに失敗を確定させる
  if (!image) throw new UnrecoverableError(`Language ${submission.languageId} has no image`);

  // 1. 全テストケースの実行
  const execResults = await runAllTestCases(
    image,
    Buffer.from(submission.code),
    problem.testCases.map((testCase) => ({ id: testCase.id, input: testCase.input }))
  );

  // 2. 個別ケースの判定 (Case Checking)
  const checkerResults: ScoreAggregatorInput['results'] = [];
  for (const testCase of problem.testCases) {
    const execResult = execResults[testCase.id];
    const checkerResult = await checkCase(problem, testCase, execResult);

    checkerResults.push({
      testCaseId: testCase.id,
      isSample: testCase.isSample,
      checkerResult,
    });

    await onCaseJudged(testCase.id, execResult, checkerResult);
  }

  // 3. 提出全体の集計 (Aggregation)
  return await aggregate(problem, {
    submission: {
      id: submission.id,
      codeLength: submission.codeLength,
      languageId: submission.languageId,
    },
    results: checkerResults,
    config: problem.aggregatorConfig,
  });
}

type Language = Prisma.LanguageGetPayload<object>;
type ProblemWithJudge = Prisma.ProblemGetPayload<{
  include: { checkerLanguage: true; aggregatorLanguage: true };
}>;
type TestCaseWithChecker = Prisma.TestCaseGetPayload<{ include: { checkerLanguage: true } }>;

/**
 * 1 ケースを判定する。チェッカーの不備は参加者の失敗にせず、例外を投げて提出を IE にする
 */
async function checkCase(
  problem: ProblemWithJudge,
  testCase: TestCaseWithChecker,
  execResult: ExecutionResult
): Promise<CaseCheckerOutput> {
  if (execResult.skipped) {
    return {
      status: 'TLE',
      score: 0,
      message: '時間切れのケース数か合計時間が制限に達したため、実行していません',
    };
  }

  const input: CaseCheckerInput = {
    testCase: {
      input: Buffer.from(testCase.input).toString('utf8'),
      expectedOutput: Buffer.from(testCase.output).toString('utf8'),
      isSample: testCase.isSample,
    },
    execution: {
      stdout: execResult.stdout.toString('utf8'),
      stderr: execResult.stderr.toString('utf8'),
      exitCode: execResult.exitCode,
      durationMs: execResult.durationMs,
      timedOut: execResult.timedOut,
    },
    config: problem.checkerConfig,
  };

  // 判定ロジックの決定: TC固有スクリプト > Problemカスタムスクリプト > Problem組み込み
  let result: CaseCheckerOutput;
  if (testCase.checkerScript && testCase.checkerLanguageId) {
    result = await runChecker(testCase.checkerLanguage, testCase.checkerScript, input);
  } else if (problem.checkerType === 'CUSTOM' && problem.checkerScript && problem.checkerLanguage) {
    result = await runChecker(problem.checkerLanguage, problem.checkerScript, input);
  } else {
    result = runBuiltinChecker(problem.checkerName, input);
  }

  // 制限時間に達しても、出力だけで AC にするチェッカーの判定は変えない
  if (execResult.timedOut && result.status !== 'AC') {
    return {
      status: 'TLE',
      score: result.score,
      message: `制限時間 (1 ケース ${CASE_TIME_LIMIT_MS / 1000} 秒、合計 ${TOTAL_TIME_LIMIT_MS / 1000} 秒) を超えました`,
    };
  }
  return result;
}

async function runChecker(
  language: Language | null,
  script: string,
  input: CaseCheckerInput
): Promise<CaseCheckerOutput> {
  if (!language) throw new JudgeScriptError('Checker language not found');
  const output = await runJudgeScript(language.dockerImageId, script, input);
  return parseJudgeOutput(caseCheckerOutputSchema, output);
}

async function aggregate(
  problem: ProblemWithJudge,
  input: ScoreAggregatorInput
): Promise<ScoreAggregatorOutput> {
  if (
    problem.aggregatorType === 'CUSTOM' &&
    problem.aggregatorScript &&
    problem.aggregatorLanguage
  ) {
    const { dockerImageId } = problem.aggregatorLanguage;
    const output = await runJudgeScript(dockerImageId, problem.aggregatorScript, input);
    return parseJudgeOutput(scoreAggregatorOutputSchema, output);
  }
  return runBuiltinAggregator(problem.aggregatorName, input);
}

function parseJudgeOutput<T>(schema: z.ZodType<T, unknown>, output: unknown): T {
  const parsed = schema.safeParse(output);
  if (!parsed.success) {
    throw new JudgeScriptError(`Invalid output from judge script: ${parsed.error.message}`);
  }
  return parsed.data;
}

/**
 * 基盤側の問題で判定できなかった提出を IE にする。
 * WJ のまま残すと、順序を守るために盤面の更新がその提出で止まり続ける
 */
export async function markSubmissionAsInternalError(submissionId: number) {
  const submission = await prisma.submission.findUnique({
    where: { id: submissionId },
    select: { id: true, submittedAt: true, problem: { select: { contest: true } } },
  });
  if (!submission) return;

  const { contest } = submission.problem;
  const reflected = await isReflectedOnBoard(submission, contest);

  // 判定結果の保存後に失敗した場合は、その結果を残す
  await prisma.submission.updateMany({
    where: { id: submissionId, status: 'WJ' },
    data: {
      status: 'IE',
      score: null,
      message: 'ジャッジ側の問題で判定できませんでした。運営による再判定をお待ちください。',
    },
  });

  await requestBoardSync(contest.id, reflected);
}

/**
 * 提出が盤面に反映済みか。反映済みの提出の結果を変えたときは、盤面を最初から計算し直す必要がある。
 *
 * 初回の判定では、盤面は判定中 (WJ) の提出より先に進まないため false になる。
 * そのため、結果を保存する前に呼ぶ
 */
async function isReflectedOnBoard(
  submission: { id: number; submittedAt: Date },
  contest: { id: number; startAt: Date; endAt: Date }
) {
  if (!isInContestTime(contest, submission.submittedAt)) return false;
  const board = await prisma.board.findUnique({
    where: { contestId: contest.id },
    select: { lastProcessedSubmissionId: true },
  });
  return (board?.lastProcessedSubmissionId ?? 0) >= submission.id;
}

async function requestBoardSync(contestId: number, recalculate: boolean) {
  const board = await prisma.board.findUnique({ where: { contestId }, select: { id: true } });
  if (board) {
    await boardUpdateQueue.add('sync', { boardId: board.id, recalculate });
  }
}
