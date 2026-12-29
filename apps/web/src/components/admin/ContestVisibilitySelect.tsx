'use client';

import type { ContestVisibility } from '@/server/authorization/policy';
import { Select, type SelectProps } from 'antd';

const OPTIONS: { value: ContestVisibility; label: string }[] = [
  { value: 'PRIVATE', label: '準備中 (スタッフだけ)' },
  { value: 'LIMITED', label: '限定公開 (スタッフとチームのメンバー)' },
  { value: 'PUBLIC', label: '公開 (誰でも)' },
];

export function ContestVisibilitySelect(props: SelectProps) {
  return <Select {...props} options={OPTIONS} />;
}
