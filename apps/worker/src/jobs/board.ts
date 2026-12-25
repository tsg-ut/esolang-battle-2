import {
  BoardState,
  BoardSubmission,
  getBoardEngine,
  isInContestTime,
} from '@esolang-battle/common';
import { prisma } from '@esolang-battle/db';

// 他のワーカーのロック待ちと、全提出の再計算が終わるまでの余裕を持たせる (既定は 5 秒)
const BOARD_SYNC_TRANSACTION_OPTIONS = { timeout: 60_000 };

/**
 * ボードの未処理の提出を順次反映する (Sequential Sync)
 *
 * ジャッジ完了順ではなく、提出ID順（提出時刻順）に盤面を更新するためのコアロジックです。
 *
 * recalculate を指定すると、反映済みの提出も含めて最初から計算し直す (再判定で結果が変わったとき用)。
 * 1 つのトランザクションで行うため、計算途中の盤面は表示されない
 */
export async function syncBoardWithSubmissions(
  boardId: number,
  { recalculate = false }: { recalculate?: boolean } = {}
) {
  return await prisma.$transaction(async (tx) => {
    // 複数のワーカーが同じ盤面を同時に更新し、古い状態で上書きするのを防ぐ
    await tx.$queryRaw`SELECT id FROM "Board" WHERE id = ${boardId} FOR UPDATE`;

    const board = await tx.board.findUnique({
      where: { id: boardId },
      include: { contest: true },
    });

    if (!board || !board.contest) throw new Error(`Board not found or contest missing: ${boardId}`);

    const engine = getBoardEngine(board.type);
    const config = board.config as any;
    let currentState = board.state as BoardState;
    let lastId = board.lastProcessedSubmissionId ?? 0;

    if (recalculate) {
      // 反映済みの提出がまだ再判定中なら、ここで計算し直すと盤面がその提出まで巻き戻る。
      // 最後に終わった再判定のジョブがまとめて計算し直すので、今回は通常の同期だけを行う
      const rejudging = await tx.submission.count({
        where: {
          id: { lte: lastId },
          status: 'WJ',
          problem: { contestId: board.contestId },
          submittedAt: { gte: board.contest.startAt, lte: board.contest.endAt },
        },
      });
      if (rejudging > 0) {
        recalculate = false;
      } else {
        currentState = engine.createInitialState(config);
        lastId = 0;
      }
    }

    const scoreOrder = board.contest.scoreOrder;

    // 未処理の提出（WJ以外も含めて全て）を古い順に取得
    const nextSubmissions = await tx.submission.findMany({
      where: {
        id: { gt: lastId },
        problem: { contestId: board.contestId },
      },
      orderBy: { id: 'asc' },
      omit: { code: true },
      include: {
        user: {
          include: {
            teams: {
              where: { contestId: board.contestId },
            },
          },
        },
      },
    });

    if (nextSubmissions.length === 0 && !recalculate) return;

    let lastProcessedId = lastId;

    for (const sub of nextSubmissions) {
      // コンテスト時間外 (submittedAt で判定) の提出は盤面に反映しない。
      // 結果を待つ必要もないので、ジャッジ中でも処理済みとして進める
      if (!isInContestTime(board.contest, sub.submittedAt)) {
        lastProcessedId = sub.id;
        continue;
      }

      // 重要: 順序を守るため、まだジャッジ中の提出にぶつかったらそこで停止する
      if (sub.status === 'WJ') {
        console.log(
          `[BoardSync] Board ${boardId}: Submission ${sub.id} is still WJ. Stopping sync to preserve order.`
        );
        break;
      }

      // AC (またはスコアがある) の場合のみ盤面を更新。
      // 基盤側の問題で判定できなかった提出 (IE) はスコアがないため、盤面を止めずに飛ばす
      if (sub.score !== null && sub.score > 0) {
        const targetCellId = engine.getTargetCellId(config, sub as unknown as BoardSubmission);

        // 必要に応じて初期状態で補完 (セルの初期化が必要なエンジン用)
        if (
          Object.keys(currentState).length === 0 ||
          (targetCellId && !currentState[targetCellId])
        ) {
          const initialState = engine.createInitialState(config);
          currentState = { ...initialState, ...currentState };
        }

        currentState = engine.calculateUpdate(
          config,
          currentState,
          sub as unknown as BoardSubmission,
          scoreOrder
        );
      }

      lastProcessedId = sub.id;
    }

    // 実際に進展があった場合のみDBを更新
    if (recalculate || lastProcessedId !== lastId) {
      await tx.board.update({
        where: { id: boardId },
        data: {
          state: currentState,
          lastProcessedSubmissionId: lastProcessedId,
          lastUpdated: new Date(),
        },
      });
      console.log(
        `[BoardSync] Board ${boardId}: Successfully synced up to submission ${lastProcessedId}`
      );
    }
  }, BOARD_SYNC_TRANSACTION_OPTIONS);
}
