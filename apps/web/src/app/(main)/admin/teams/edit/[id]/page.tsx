'use client';

import { UserSelect } from '@/components/admin/UserSelect';
import { useManagementRole } from '@/components/admin/useManagementRole';
import { trpc } from '@/utils/trpc';
import { Edit, useForm, useSelect } from '@refinedev/antd';
import { useParsed } from '@refinedev/core';
import { ColorPicker, Form, Input, Select } from 'antd';

export default function TeamEdit() {
  const { id } = useParsed();
  const teamId = id ? Number(id) : undefined;
  const { role } = useManagementRole();

  const { formProps, saveButtonProps, form } = useForm({
    redirect: false,
    onMutationSuccess: () => {
      refetchTeam();
    },
  });

  const { data: team, refetch: refetchTeam } = trpc.adminGetTeam.useQuery(
    { id: teamId ?? 0 },
    { enabled: !!teamId }
  );

  const currentValues = Form.useWatch([], form) as any;
  const initialData = team;

  const isChanged =
    initialData &&
    currentValues &&
    (currentValues.name !== initialData.name ||
      currentValues.color !== initialData.color ||
      JSON.stringify(currentValues.userIds) !== JSON.stringify(initialData.userIds));

  const { selectProps: contestSelectProps } = useSelect({
    resource: 'contests',
    optionLabel: (item) => `${(item as any).name}(#${(item as any).id})`,
    optionValue: 'id',
  });

  return (
    <Edit
      saveButtonProps={{
        ...saveButtonProps,
        disabled: saveButtonProps.disabled || role === 'TESTER' || !isChanged,
      }}
    >
      <Form {...formProps} layout="vertical">
        <Form.Item label="Contest" name="contestId" rules={[{ required: true }]}>
          <Select
            {...contestSelectProps}
            disabled
            showSearch
            filterOption={(input, option) =>
              String(option?.label ?? '')
                .toLowerCase()
                .includes(input.toLowerCase())
            }
          />
        </Form.Item>
        <Form.Item label="Team Name" name="name" rules={[{ required: true }]}>
          <Input />
        </Form.Item>
        <Form.Item label="Members" name="userIds">
          <UserSelect mode="multiple" contestId={team?.contestId} selected={team?.users} />
        </Form.Item>
        <Form.Item
          label="Color"
          name="color"
          rules={[{ required: true }]}
          getValueProps={(value) => ({ value: value || '#1677ff' })}
          trigger="onChange"
        >
          <ColorPicker
            showText
            format="hex"
            onChange={(_, hex) => {
              form.setFieldsValue({ color: hex });
            }}
          />
        </Form.Item>
      </Form>
    </Edit>
  );
}
