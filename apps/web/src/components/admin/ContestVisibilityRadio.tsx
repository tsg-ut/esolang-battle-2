'use client';

import { Radio, type RadioGroupProps } from 'antd';

export function ContestVisibilityRadio(props: RadioGroupProps) {
  return (
    <Radio.Group
      {...props}
      options={[
        { value: false, label: '限定公開 (スタッフとチームのメンバー)' },
        { value: true, label: '公開 (誰でも)' },
      ]}
    />
  );
}
