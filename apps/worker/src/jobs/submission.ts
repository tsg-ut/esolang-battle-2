import { UnrecoverableError } from 'bullmq';

import {
  CASE_TIME_LIMIT_MS,
  CaseCheckerInput,
  CaseCheckerOutput,
  ScoreAggregatorInput,
  TOTAL_TIME_LIMIT_MS,
  isInContestTime,
} from '@esolang-battle/common';
import { prisma } from '@esolang-battle/db';

import { runBuiltinAggregator, runBuiltinChecker } from '../lib/builtin-judge';
import { runAllTestCasesInSingleContainer, runJudgeScript } from '../lib/docker';
import { boardUpdateQueue } from '../queue.js';

export async function processSubmission(submissionId: number): Promise<{ timedOut: boolean }> {
  const submission = await prisma.submission.findUnique({
    where: { id: submissionId },
    include: {
      language: true,
      problem: {
        include: {
          testCases: { orderBy: { id: 'asc' } },
          contest: true,
          checkerLanguage: true,
          aggregatorLanguage: true,
        },
      },
    },
  });

  if (!submission || !submission.problem) return { timedOut: false };

  // 0. 以前の実行結果があれば削除 (再実行用)
  await prisma.execution.deleteMany({
    where: { submissionId: submission.id },
  });

  const image = submission.language.dockerImageId;
  // 再試行しても直らないため、すぐに失敗を確定させる
  if (!image) throw new UnrecoverableError(`Language ${submission.languageId} has no image`);

  const problem = submission.problem;
  console.log(`[Judge] Processing submission ${submissionId} for problem ${problem.id}`);

  // 1. 全テストケースの実行
  const dockerResults = await runAllTestCasesInSingleContainer(
    image,
    Buffer.from(submission.code),
    problem.testCases.map((tc: any) => ({ id: tc.id, input: tc.input }))
  );

  // 2. 個別ケースの判定 (Case Checking)
  const checkerResults: {
    testCaseId: number;
    isSample: boolean;
    checkerResult: CaseCheckerOutput;
  }[] = [];

  // 各テストケースに関連する言語情報を一括取得 (TC個別のチェッカー用)
  const tcLanguages = await prisma.language.findMany({
    where: {
      id: {
        in: problem.testCases
          .map((tc: any) => tc.checkerLanguageId)
          .filter((id: any) => id !== null) as number[],
      },
    },
  });

  for (const testcase of problem.testCases) {
    const execResult = dockerResults[testcase.id];
    if (!execResult) {
      checkerResults.push({
        testCaseId: testcase.id,
        isSample: testcase.isSample,
        checkerResult: { status: 'RE', score: 0, message: 'Execution failed or timeout' },
      });
      continue;
    }

    let result: CaseCheckerOutput;

    // 判定ロジックの決定: TC固有スクリプト > Problemカスタムスクリプト > Problem組み込み
    if (execResult.skipped) {
      result = { status: 'TLE', score: 0 };
    } else if (testcase.checkerScript && testcase.checkerLanguageId) {
      // TestCase 固有のカスタムチェッカー
      const lang = tcLanguages.find((l: any) => l.id === testcase.checkerLanguageId);
      if (lang) {
        try {
          const input: CaseCheckerInput = {
            testCase: {
              input: Buffer.from(testcase.input).toString('utf8'),
              expectedOutput: Buffer.from(testcase.output).toString('utf8'),
              isSample: testcase.isSample,
            },
            execution: {
              stdout: Buffer.from(execResult.stdout).toString('utf8'),
              stderr: Buffer.from(execResult.stderr).toString('utf8'),
              exitCode: execResult.exitCode,
              durationMs: execResult.durationMs,
              timedOut: execResult.timedOut,
            },
            config: problem.checkerConfig,
          };
          result = await runJudgeScript(lang.dockerImageId, testcase.checkerScript, input);
        } catch (e: any) {
          result = { status: 'RE', score: 0, message: `TC Checker Error: ${e.message}` };
        }
      } else {
        result = { status: 'RE', score: 0, message: 'TC Checker Language not found' };
      }
    } else if (
      problem.checkerType === 'CUSTOM' &&
      problem.checkerScript &&
      problem.checkerLanguage
    ) {
      // Problem 全体のカスタムチェッカー
      try {
        const input: CaseCheckerInput = {
          testCase: {
            input: Buffer.from(testcase.input).toString('utf8'),
            expectedOutput: Buffer.from(testcase.output).toString('utf8'),
            isSample: testcase.isSample,
          },
          execution: {
            stdout: Buffer.from(execResult.stdout).toString('utf8'),
            stderr: Buffer.from(execResult.stderr).toString('utf8'),
            exitCode: execResult.exitCode,
            durationMs: execResult.durationMs,
            timedOut: execResult.timedOut,
          },
          config: problem.checkerConfig,
        };
        result = await runJudgeScript(
          problem.checkerLanguage.dockerImageId,
          problem.checkerScript,
          input
        );
      } catch (e: any) {
        result = { status: 'RE', score: 0, message: `Problem Checker Error: ${e.message}` };
      }
    } else {
      // 組み込みチェッカー
      const input: CaseCheckerInput = {
        testCase: {
          input: Buffer.from(testcase.input).toString('utf8'),
          expectedOutput: Buffer.from(testcase.output).toString('utf8'),
          isSample: testcase.isSample,
        },
        execution: {
          stdout: Buffer.from(execResult.stdout).toString('utf8'),
          stderr: Buffer.from(execResult.stderr).toString('utf8'),
          exitCode: execResult.exitCode,
          durationMs: execResult.durationMs,
          timedOut: execResult.timedOut,
        },
        config: problem.checkerConfig,
      };
      result = runBuiltinChecker(problem.checkerName, input);
    }

    // 制限時間に達しても、出力だけで AC にするチェッカーの判定は変えない
    if (execResult.timedOut && result.status !== 'AC') {
      result = {
        status: 'TLE',
        score: result.score,
        message: execResult.skipped
          ? `全ケースの合計が制限時間 (${TOTAL_TIME_LIMIT_MS / 1000} 秒) に達したため、実行していません`
          : `制限時間 (1 ケース ${CASE_TIME_LIMIT_MS / 1000} 秒、合計 ${TOTAL_TIME_LIMIT_MS / 1000} 秒) を超えました`,
      };
    }

    checkerResults.push({
      testCaseId: testcase.id,
      isSample: testcase.isSample,
      checkerResult: result,
    });

    // DBに実行詳細を保存
    await prisma.execution.create({
      data: {
        testcase: { connect: { id: testcase.id } },
        submission: { connect: { id: submission.id } },
        status: result.status as any,
        stdout: new Uint8Array(execResult.stdout),
        stderr: new Uint8Array(execResult.stderr),
        message: result.message,
        executionTime: execResult.durationMs,
        executedAt: new Date(),
      },
    });
  }

  // 3. 提出全体の集計 (Aggregation)
  let finalResult: { status: any; finalScore: number | null; summaryMessage?: string };

  if (
    problem.aggregatorType === 'CUSTOM' &&
    problem.aggregatorScript &&
    problem.aggregatorLanguage
  ) {
    try {
      const aggInput: ScoreAggregatorInput = {
        submission: {
          id: submission.id,
          codeLength: submission.codeLength,
          languageId: submission.languageId,
        },
        results: checkerResults,
        config: problem.aggregatorConfig,
      };
      const aggRes = await runJudgeScript(
        problem.aggregatorLanguage.dockerImageId,
        problem.aggregatorScript,
        aggInput
      );
      finalResult = {
        status: aggRes.status,
        finalScore: aggRes.finalScore,
        summaryMessage: aggRes.summaryMessage,
      };
    } catch (e: any) {
      finalResult = {
        status: 'RE',
        finalScore: 0,
        summaryMessage: `Aggregator Error: ${e.message}`,
      };
    }
  } else {
    // 組み込みアグリゲーター
    const aggInput: ScoreAggregatorInput = {
      submission: {
        id: submission.id,
        codeLength: submission.codeLength,
        languageId: submission.languageId,
      },
      results: checkerResults,
      config: problem.aggregatorConfig,
    };
    const aggRes = runBuiltinAggregator(problem.aggregatorName, aggInput);
    finalResult = {
      status: aggRes.status,
      finalScore: aggRes.finalScore,
      summaryMessage: aggRes.summaryMessage,
    };
  }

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

  return { timedOut: Object.values(dockerResults).some((result) => result.timedOut) };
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
