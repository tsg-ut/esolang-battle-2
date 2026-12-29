'use client';

import { useParams, useRouter } from 'next/navigation';

import { TeamPanel } from '@/components/team/TeamPanel';
import { trpc } from '@/utils/trpc';
import { Alert, App, Button, Popconfirm, Space, Spin } from 'antd';

export default function TeamPage() {
  const contestId = Number(useParams().id);
  const router = useRouter();
  const { message } = App.useApp();
  const utils = trpc.useUtils();
  const { data: me, isLoading } = trpc.me.useQuery();
  const { data: contest } = trpc.getContest.useQuery({ contestId });
  const leave = trpc.leaveTeam.useMutation();

  if (isLoading) return <Spin />;
  const team = me?.teams.find((t) => t.contestId === contestId);
  if (!team) {
    return (
      <Alert
        type="info"
        showIcon
        message="このコンテストのチームに所属していません"
        description="チームに入るには、チームの人か運営から、招待リンクを受け取ってください。"
      />
    );
  }

  const onLeave = async () => {
    try {
      await leave.mutateAsync({ teamId: team.id });
      message.success('チームを抜けました');
      // 限定公開のコンテストは、抜けると見られなくなる
      router.push('/contests');
      await utils.invalidate();
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <TeamPanel teamId={team.id} onChanged={() => utils.invalidate()} />
      {contest && new Date() < new Date(contest.startAt) && (
        <Popconfirm
          title="チームを抜けますか?"
          description="もう一度入るには、招待リンクが必要です。"
          onConfirm={onLeave}
        >
          <Button danger loading={leave.isPending}>
            チームを抜ける
          </Button>
        </Popconfirm>
      )}
    </Space>
  );
}
