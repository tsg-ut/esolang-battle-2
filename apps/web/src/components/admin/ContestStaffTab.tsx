'use client';

import { useState } from 'react';

import { trpc } from '@/utils/trpc';
import { Alert, App, Button, Popconfirm, Select, Space, Table, Tag } from 'antd';
import dayjs from 'dayjs';

import { UserSelect } from './UserSelect';

type StaffRole = 'ADMIN' | 'TESTER';

const ROLE_LABEL: Record<StaffRole, string> = { ADMIN: 'Contest Admin', TESTER: 'Tester' };

interface ContestStaffTabProps {
  contestId: number;
  /** Tester を任命できるか */
  canManage: boolean;
  /** Contest Admin の任命と、記録の削除ができるか */
  canAdminister: boolean;
}

export function ContestStaffTab({ contestId, canManage, canAdminister }: ContestStaffTabProps) {
  const { message } = App.useApp();
  const { data, isLoading, refetch } = trpc.adminGetContestStaff.useQuery({ contestId });
  const appoint = trpc.adminAppointContestStaff.useMutation();
  const revoke = trpc.adminRevokeContestStaff.useMutation();
  const deleteRecord = trpc.adminDeleteContestStaff.useMutation();

  const [userId, setUserId] = useState<string>();
  const [role, setRole] = useState<StaffRole>('TESTER');

  const run = async (operation: Promise<unknown>, done: string) => {
    try {
      await operation;
      message.success(done);
      return true;
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      refetch();
    }
  };

  return (
    <div style={{ padding: '16px 0' }}>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="スタッフは、開始前の問題と全チームの提出を見られます。任命した人は、外した後も、このコンテストのチームに入れません。"
        description="Contest Admin は、問題、チーム、盤面、時刻の設定と、Tester の任命ができます。Tester は、設定と提出を見て、開始前に提出を試せます。"
      />
      {canManage && (
        <Space wrap style={{ marginBottom: 16 }}>
          <UserSelect
            contestId={contestId}
            value={userId}
            onChange={setUserId}
            style={{ width: 360 }}
          />
          <Select
            value={role}
            onChange={setRole}
            style={{ width: 160 }}
            options={(canAdminister ? (['TESTER', 'ADMIN'] as const) : (['TESTER'] as const)).map(
              (value) => ({ value, label: ROLE_LABEL[value] })
            )}
          />
          <Button
            type="primary"
            disabled={!userId}
            loading={appoint.isPending}
            onClick={async () => {
              if (!userId) return;
              const done = await run(
                appoint.mutateAsync({ contestId, userId, role }),
                '任命しました'
              );
              if (done) setUserId(undefined);
            }}
          >
            Add
          </Button>
        </Space>
      )}
      <Table dataSource={data} loading={isLoading} rowKey="userId" pagination={false}>
        <Table.Column<NonNullable<typeof data>[number]>
          title="User"
          render={(_, row) => `${row.user.name || 'No Name'} (${row.userId})`}
        />
        <Table.Column<NonNullable<typeof data>[number]>
          title="Role"
          render={(_, row) =>
            row.revokedAt ? (
              <Tag>Removed ({ROLE_LABEL[row.role]})</Tag>
            ) : (
              <Tag color={row.role === 'ADMIN' ? 'gold' : 'blue'}>{ROLE_LABEL[row.role]}</Tag>
            )
          }
        />
        <Table.Column<NonNullable<typeof data>[number]>
          title="Added"
          render={(_, row) =>
            `${dayjs(row.createdAt).format('YYYY-MM-DD HH:mm')} (${row.grantedBy?.name ?? '-'})`
          }
        />
        <Table.Column<NonNullable<typeof data>[number]>
          title="Actions"
          render={(_, row) => {
            const target = { contestId, userId: row.userId };
            const canRevoke = canAdminister || (canManage && row.role === 'TESTER');
            return (
              <Space>
                {!row.revokedAt && canRevoke && (
                  <Popconfirm
                    title="スタッフから外しますか?"
                    description="外した後も、このコンテストのチームには入れません。"
                    onConfirm={() => run(revoke.mutateAsync(target), '外しました')}
                  >
                    <Button size="small" danger>
                      Remove
                    </Button>
                  </Popconfirm>
                )}
                {canAdminister && (
                  <Popconfirm
                    title="任命の記録を消しますか?"
                    description="間違えて任命したときだけ使います。消すと、この人はチームに入れるようになります。"
                    onConfirm={() => run(deleteRecord.mutateAsync(target), '記録を消しました')}
                  >
                    <Button size="small">Delete record</Button>
                  </Popconfirm>
                )}
              </Space>
            );
          }}
        />
      </Table>
    </div>
  );
}
