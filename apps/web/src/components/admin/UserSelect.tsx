'use client';

import { useEffect, useState } from 'react';

import { trpc } from '@/utils/trpc';
import { Select, type SelectProps } from 'antd';

interface FoundUser {
  id: string;
  name: string | null;
}

type UserSelectProps = Pick<SelectProps, 'value' | 'onChange' | 'mode' | 'style'> & {
  contestId: number | undefined;
  /** すでに選ばれている人。検索しなくても名前を表示する */
  selected?: FoundUser[];
};

/** 名前で検索して利用者を選ぶ。全員の一覧は Root 以外に見せない */
export function UserSelect({ contestId, selected = [], ...props }: UserSelectProps) {
  const [input, setInput] = useState('');
  const [name, setName] = useState('');
  const [known, setKnown] = useState<FoundUser[]>([]);

  // 1 文字ごとには検索しない
  useEffect(() => {
    const timer = setTimeout(() => setName(input.trim()), 300);
    return () => clearTimeout(timer);
  }, [input]);

  const isEnabled = contestId !== undefined && name !== '';
  const { data: found, isFetching } = trpc.adminSearchUsers.useQuery(
    { contestId: contestId ?? 0, name },
    { enabled: isEnabled }
  );

  // 選んだ人の名前が、次の検索の後も表示されるように、見つけた人を覚えておく
  useEffect(() => {
    if (found) setKnown((users) => [...users, ...found]);
  }, [found]);

  const names = new Map([...known, ...selected].map((user) => [user.id, user.name]));
  const values = [props.value ?? []].flat() as string[];
  const ids = new Set([...(isEnabled ? (found ?? []).map((user) => user.id) : []), ...values]);

  return (
    <Select
      {...props}
      showSearch
      filterOption={false}
      onSearch={setInput}
      loading={isFetching}
      disabled={contestId === undefined}
      placeholder="名前で検索"
      notFoundContent={isEnabled && !isFetching ? '見つかりません' : null}
      options={[...ids].map((id) => ({
        value: id,
        label: `${names.get(id) || 'No Name'} (${id})`,
      }))}
    />
  );
}
