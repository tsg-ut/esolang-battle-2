'use client';

import { trpc } from '@/utils/trpc';
import { Alert } from 'antd';

/** チームに所属していない人に、提出が盤面に反映されないことを伝える */
export function NoTeamNotice({ contestId }: { contestId: number }) {
  const { data: me } = trpc.me.useQuery();
  if (!me || me.teams.some((team) => team.contestId === contestId)) return null;

  return (
    <Alert
      type="info"
      showIcon
      message="このコンテストのチームに所属していません"
      description="提出は判定されますが、盤面と順位表には反映されません。チームには、開始前に招待リンクから入れます。"
      style={{ marginBottom: 24 }}
    />
  );
}
