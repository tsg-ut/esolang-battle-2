'use client';

import { useState } from 'react';

import type { AppRouter } from '@/server/routers/_app';
import { trpc } from '@/utils/trpc';
import type { inferRouterOutputs } from '@trpc/server';
import {
  Alert,
  App,
  Avatar,
  Button,
  ColorPicker,
  Form,
  Input,
  Popconfirm,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import dayjs from 'dayjs';

type Team = inferRouterOutputs<AppRouter>['getTeam'];
type Run = (operation: Promise<unknown>, done: string) => Promise<void>;

interface TeamPanelProps {
  teamId: number;
  /** 名前と色を、このパネルの外で変えられる画面では false にする */
  showProfile?: boolean;
  onChanged?: () => void;
}

/** チームのメンバーと招待リンク。できる操作だけを表示する */
export function TeamPanel({ teamId, showProfile = true, onChanged }: TeamPanelProps) {
  const { message } = App.useApp();
  const { data: team, error, refetch } = trpc.getTeam.useQuery({ teamId });

  const run: Run = async (operation, done) => {
    try {
      await operation;
      message.success(done);
      onChanged?.();
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      refetch();
    }
  };

  if (error) return <Alert type="error" showIcon message={error.message} />;
  if (!team) return null;
  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      {showProfile && <TeamProfile team={team} run={run} />}
      <TeamMembers team={team} run={run} />
      {team.abilities.invite && <TeamInvitation team={team} run={run} />}
    </Space>
  );
}

function TeamProfile({ team, run }: { team: Team; run: Run }) {
  const update = trpc.updateTeam.useMutation();
  if (!team.abilities.manage) {
    return (
      <Space>
        <div
          className="h-5 w-5 rounded-full border border-gray-200"
          style={{ backgroundColor: team.color }}
        />
        <Typography.Title level={4} style={{ margin: 0 }}>
          {team.name || team.color}
        </Typography.Title>
      </Space>
    );
  }
  return (
    <Form
      layout="inline"
      initialValues={{ name: team.name, color: team.color }}
      onFinish={(values: { name: string; color: string }) =>
        run(update.mutateAsync({ teamId: team.id, ...values }), '保存しました')
      }
    >
      <Form.Item
        name="name"
        label="チーム名"
        rules={[{ required: true, whitespace: true, message: 'チーム名を入力してください' }]}
      >
        <Input maxLength={50} />
      </Form.Item>
      <Form.Item name="color" label="色" getValueFromEvent={(color) => color.toHexString()}>
        <ColorPicker showText format="hex" disabledAlpha />
      </Form.Item>
      <Button type="primary" htmlType="submit" loading={update.isPending}>
        保存
      </Button>
    </Form>
  );
}

function TeamMembers({ team, run }: { team: Team; run: Run }) {
  const { data: me } = trpc.me.useQuery();
  const setAdmin = trpc.setTeamAdmin.useMutation();
  const remove = trpc.removeTeamMember.useMutation();
  const { abilities, id: teamId } = team;
  type Member = Team['members'][number];

  return (
    <div>
      <Typography.Title level={5}>メンバー</Typography.Title>
      <Table<Member>
        dataSource={team.members}
        rowKey="id"
        pagination={false}
        size="small"
        locale={{ emptyText: 'メンバーはいません' }}
      >
        <Table.Column<Member>
          title="名前"
          render={(_, member) => (
            <Space>
              <Avatar size="small" src={member.image} />
              {member.name || 'No Name'}
              {member.isAdmin && <Tag color="gold">Team Admin</Tag>}
            </Space>
          )}
        />
        {abilities.manage && (
          <Table.Column<Member>
            title="操作"
            render={(_, member) => (
              <Space>
                <Popconfirm
                  title={
                    member.isAdmin ? 'Team Admin から外しますか?' : 'Team Admin に任命しますか?'
                  }
                  description={
                    member.isAdmin
                      ? undefined
                      : '開始前に、チーム名と色の変更、招待、除名ができるようになります。'
                  }
                  onConfirm={() =>
                    run(
                      setAdmin.mutateAsync({
                        teamId,
                        userId: member.id,
                        isAdmin: !member.isAdmin,
                      }),
                      member.isAdmin ? '外しました' : '任命しました'
                    )
                  }
                >
                  <Button size="small">
                    {member.isAdmin ? 'Team Admin から外す' : 'Team Admin にする'}
                  </Button>
                </Popconfirm>
                {member.id !== me?.id && (
                  <Popconfirm
                    title="チームから外しますか?"
                    description="今の招待リンクも使えなくなります。"
                    onConfirm={() =>
                      run(remove.mutateAsync({ teamId, userId: member.id }), 'チームから外しました')
                    }
                  >
                    <Button size="small" danger>
                      除名
                    </Button>
                  </Popconfirm>
                )}
              </Space>
            )}
          />
        )}
      </Table>
    </div>
  );
}

function TeamInvitation({ team, run }: { team: Team; run: Run }) {
  const create = trpc.createTeamInvitation.useMutation();
  const revoke = trpc.revokeTeamInvitation.useMutation();
  const [url, setUrl] = useState<string>();
  const { invitation, id: teamId } = team;

  const issue = () =>
    run(
      create
        .mutateAsync({ teamId })
        .then(({ token }) => setUrl(`${window.location.origin}/invite/${token}`)),
      '招待リンクを発行しました'
    );

  return (
    <div>
      <Typography.Title level={5}>招待リンク</Typography.Title>
      <Space direction="vertical" style={{ width: '100%' }}>
        <Typography.Text type="secondary">
          リンクを知っている人は、コンテストの開始まで、誰でもチームに入れます。入れたい人だけに送ってください。
        </Typography.Text>
        {invitation && url && (
          <Alert
            type="success"
            message={<Typography.Text copyable>{url}</Typography.Text>}
            description="このリンクは、今だけ表示しています。コピーしてください。"
          />
        )}
        {invitation && (
          <Typography.Text>
            有効なリンクがあります ({dayjs(invitation.createdAt).format('YYYY/MM/DD HH:mm')}{' '}
            {invitation.createdBy?.name ?? ''} が発行)
          </Typography.Text>
        )}
        <Space>
          {invitation ? (
            <>
              <Popconfirm
                title="発行し直しますか?"
                description="今のリンクは使えなくなります。"
                onConfirm={issue}
              >
                <Button loading={create.isPending}>発行し直す</Button>
              </Popconfirm>
              <Popconfirm
                title="リンクを取り消しますか?"
                onConfirm={() => run(revoke.mutateAsync({ teamId }), '取り消しました')}
              >
                <Button danger>取り消す</Button>
              </Popconfirm>
            </>
          ) : (
            <Button type="primary" loading={create.isPending} onClick={issue}>
              発行する
            </Button>
          )}
        </Space>
      </Space>
    </div>
  );
}
