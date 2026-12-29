'use client';

import { type Key, useState } from 'react';

import { findExposures } from '@/server/authorization/policy';
import { trpc } from '@/utils/trpc';
import { CopyOutlined } from '@ant-design/icons';
import { useInvalidate } from '@refinedev/core';
import { Alert, App, Button, Modal, Select } from 'antd';

const COPIED = {
  problems: '問題文、判定の設定、提出できる言語、すべてのテストケースを複製します。',
  teams: 'チームの名前、色、メンバーを複製します。先のコンテストでチームに入れない人は外します。',
};

interface CopyToContestButtonProps {
  resource: 'problems' | 'teams';
  selectedKeys: Key[];
  onSuccess: () => void;
}

/** 選んだ問題かチームを、別のコンテストに複製する */
export function CopyToContestButton({
  resource,
  selectedKeys,
  onSuccess,
}: CopyToContestButtonProps) {
  const { message, modal } = App.useApp();
  const invalidate = useInvalidate();
  const [isOpen, setIsOpen] = useState(false);
  const [contestId, setContestId] = useState<number>();

  const { data: contests } = trpc.adminGetContests.useQuery(undefined, { enabled: isOpen });
  const copyProblems = trpc.adminCopyProblems.useMutation();
  const copyTeams = trpc.adminCopyTeams.useMutation();

  if (selectedKeys.length === 0) return null;

  const targets = contests?.filter((contest) => contest.canManage) ?? [];
  const target = targets.find((contest) => contest.id === contestId);
  const isExposed =
    resource === 'problems' &&
    target !== undefined &&
    findExposures(null, {
      startAt: new Date(target.startAt),
      endAt: new Date(target.endAt),
      visibility: target.visibility,
    }).length > 0;

  const handleCopy = async () => {
    if (contestId === undefined) return;
    const input = { ids: selectedKeys.map(Number), contestId };
    try {
      if (resource === 'problems') {
        await copyProblems.mutateAsync(input);
      } else {
        const { skipped } = await copyTeams.mutateAsync(input);
        if (skipped.length > 0) {
          modal.warning({
            title: '次の人は、複製したチームに入れませんでした',
            content: (
              <ul>
                {skipped.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            ),
            width: 560,
          });
        }
      }
      message.success(`${selectedKeys.length} 件を複製しました`);
      setIsOpen(false);
      setContestId(undefined);
      invalidate({ resource, invalidates: ['list'] });
      onSuccess();
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <Button icon={<CopyOutlined />} onClick={() => setIsOpen(true)}>
        Copy to Contest ({selectedKeys.length})
      </Button>
      <Modal
        title="別のコンテストに複製"
        open={isOpen}
        okText="複製"
        cancelText="キャンセル"
        okButtonProps={{ disabled: !target }}
        confirmLoading={copyProblems.isPending || copyTeams.isPending}
        onOk={handleCopy}
        onCancel={() => setIsOpen(false)}
      >
        <p>{COPIED[resource]}</p>
        <Select
          showSearch
          optionFilterProp="label"
          placeholder="複製先のコンテスト"
          style={{ width: '100%' }}
          value={contestId}
          onChange={setContestId}
          options={targets.map(({ id, name }) => ({ value: id, label: `${name}(#${id})` }))}
        />
        {isExposed && (
          <Alert
            type="warning"
            showIcon
            style={{ marginTop: 16 }}
            message="このコンテストは始まっているため、複製した問題はすぐに参加者に見えます。"
          />
        )}
      </Modal>
    </>
  );
}
