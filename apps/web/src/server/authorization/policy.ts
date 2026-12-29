/**
 * 誰が何をできるかを決める。docs/authorization-specification.md の表に対応する。
 *
 * DB を読まない関数だけを置き、すべての組み合わせをテストする。ロールや公開状態を
 * 直接見て判断するのはここだけにし、ほかのコードは結果の ContestAbilities を使う
 */
/** ROOT は全体の管理者 (User.isAdmin)。ほかはコンテストごとに任命する (ContestStaff) */
export type ContestRole = 'ROOT' | 'ADMIN' | 'TESTER' | null;
/** PRIVATE (準備中) はスタッフ、LIMITED (限定公開) はチームのメンバーも見られる */
export type ContestVisibility = 'PRIVATE' | 'LIMITED' | 'PUBLIC';
export type ContestPhase = 'BEFORE' | 'RUNNING' | 'AFTER';

export interface ContestAbilities {
  /** コンテスト名、時刻、チーム */
  viewOverview: boolean;
  /** 問題、盤面、順位表、提出できる言語。提出の一覧と詳細にも必要 */
  viewContent: boolean;
  submit: boolean;
  /** 自分と自分のチーム以外の提出。スタッフ以外には、開始前の提出を除く */
  viewAllSubmissions: boolean;
  /** 提出の詳細にある、サンプル以外のテストケースの入出力 */
  viewHiddenCases: boolean;
  /** 管理画面での閲覧。すべてのテストケースとチェッカーを含む */
  viewManagement: boolean;
  /** 問題、テストケース、チームの変更、再判定、盤面の再計算、Tester の任命 */
  manage: boolean;
  /** Contest Admin の任命、結果の書き換え、コンテストの削除、情報の公開が早まる変更 */
  administer: boolean;
}

export function getContestVisibility(contest: {
  isPublic: boolean;
  isLimited: boolean;
}): ContestVisibility {
  if (contest.isPublic) return 'PUBLIC';
  return contest.isLimited ? 'LIMITED' : 'PRIVATE';
}

/** getContestVisibility の逆。DB に保存する形にする */
export function toVisibilityColumns(visibility: ContestVisibility) {
  return { isPublic: visibility === 'PUBLIC', isLimited: visibility === 'LIMITED' };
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
  isMember,
  visibility,
  phase,
}: {
  role: ContestRole;
  /** このコンテストのチームに所属しているか */
  isMember: boolean;
  visibility: ContestVisibility;
  phase: ContestPhase;
}): ContestAbilities {
  const isStaff = role !== null;
  const viewOverview = isStaff || visibility === 'PUBLIC' || (visibility === 'LIMITED' && isMember);
  const viewContent = isStaff || (viewOverview && phase !== 'BEFORE');
  const viewResults = isStaff || (viewContent && phase === 'AFTER');

  return {
    viewOverview,
    viewContent,
    submit: viewContent,
    viewAllSubmissions: viewResults,
    viewHiddenCases: viewResults,
    viewManagement: isStaff,
    manage: role === 'ROOT' || role === 'ADMIN',
    administer: role === 'ROOT',
  };
}

export interface ContestSchedule {
  startAt: Date;
  endAt: Date;
  visibility: ContestVisibility;
}

const VISIBILITY_ORDER: ContestVisibility[] = ['PRIVATE', 'LIMITED', 'PUBLIC'];

/**
 * administer がなければ許さない変更の理由を返す。なければ null。
 * 一度公開した情報は戻せず、開催中の参加者にも影響するため、開始後の変更を絞る
 */
export function findRestrictedScheduleChange(
  before: ContestSchedule,
  after: ContestSchedule,
  now = new Date()
): string | null {
  const isStartChanged = before.startAt.getTime() !== after.startAt.getTime();
  const isEndChanged = before.endAt.getTime() !== after.endAt.getTime();
  // 開始前でも、終了時刻を過去にすると、提出と隠しケースがすぐに公開される
  if (isEndChanged && after.endAt <= now) return '終了時刻を過去にする';

  const phase = getContestPhase(before, now);
  if (phase === 'BEFORE') return null;
  if (isStartChanged) return '開始後に、開始時刻を変える';
  if (after.endAt < before.endAt) return '開始後に、終了時刻を早める';
  if (isEndChanged && phase === 'AFTER') return '終了後に、終了時刻を変える';
  const [scopeBefore, scopeAfter] = [before, after].map(({ visibility }) =>
    VISIBILITY_ORDER.indexOf(visibility)
  );
  if (scopeAfter < scopeBefore) return '開始後に、公開範囲を狭める';
  return null;
}

/** 変更を保存するとすぐに見えるようになるものを、画面に示す文で返す。before が null なら新規作成 */
export function findExposures(
  before: ContestSchedule | null,
  after: ContestSchedule,
  now = new Date()
): string[] {
  const abilitiesOf = (schedule: ContestSchedule | null, isMember: boolean) =>
    decideContestAbilities({
      role: null,
      isMember,
      visibility: schedule?.visibility ?? 'PRIVATE',
      phase: getContestPhase(schedule ?? after, now),
    });
  const [memberBefore, memberAfter] = [abilitiesOf(before, true), abilitiesOf(after, true)];
  const [othersBefore, othersAfter] = [abilitiesOf(before, false), abilitiesOf(after, false)];

  return (
    [
      ['viewContent', '誰でも', '問題、盤面、順位表'],
      ['viewAllSubmissions', 'ログインした全員', '全チームの提出と、すべてのテストケースの入出力'],
    ] as const
  ).flatMap(([ability, everyone, content]) => {
    if (!othersBefore[ability] && othersAfter[ability]) return [`${content} (${everyone})`];
    if (!memberBefore[ability] && memberAfter[ability]) return [`${content} (チームのメンバー)`];
    return [];
  });
}
