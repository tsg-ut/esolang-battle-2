/**
 * 誰が何をできるかを決める。docs/authorization-specification.md の表に対応する。
 *
 * DB を読まない関数だけを置き、すべての組み合わせをテストする。ロールや公開状態を
 * 直接見て判断するのはここだけにし、ほかのコードは結果の ContestAbilities を使う
 */
export type ContestRole = 'ROOT' | null;
export type ContestVisibility = 'PRIVATE' | 'PUBLIC';
export type ContestPhase = 'BEFORE' | 'RUNNING' | 'AFTER';

export interface ContestAbilities {
  /** コンテスト名、時刻、チーム */
  viewOverview: boolean;
  /** 問題、盤面、順位表、提出できる言語。提出の一覧と詳細にも必要 */
  viewContent: boolean;
  submit: boolean;
  /** 自分と自分のチーム以外の提出 */
  viewAllSubmissions: boolean;
  /** 提出の詳細にある、サンプル以外のテストケースの入出力 */
  viewHiddenCases: boolean;
  /** 管理画面での閲覧。すべてのテストケースとチェッカーを含む */
  viewManagement: boolean;
  /** 問題、テストケース、チームの変更、再判定、盤面の再計算 */
  manage: boolean;
}

export function getContestPhase(
  contest: { startAt: Date; endAt: Date },
  now = new Date()
): ContestPhase {
  if (now < contest.startAt) return 'BEFORE';
  return now <= contest.endAt ? 'RUNNING' : 'AFTER';
}

export function decideContestAbilities({
  role,
  visibility,
  phase,
}: {
  role: ContestRole;
  visibility: ContestVisibility;
  phase: ContestPhase;
}): ContestAbilities {
  const isStaff = role === 'ROOT';
  const viewOverview = isStaff || visibility === 'PUBLIC';
  const viewContent = isStaff || (viewOverview && phase !== 'BEFORE');
  const viewResults = isStaff || (viewContent && phase === 'AFTER');

  return {
    viewOverview,
    viewContent,
    submit: viewContent,
    viewAllSubmissions: viewResults,
    viewHiddenCases: viewResults,
    viewManagement: isStaff,
    manage: isStaff,
  };
}
