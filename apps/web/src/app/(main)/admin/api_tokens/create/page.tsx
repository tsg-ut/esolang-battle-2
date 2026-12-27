'use client';

import { useState } from 'react';

import { Create, useForm, useSelect } from '@refinedev/antd';
import { useNavigation } from '@refinedev/core';
import { DatePicker, Form, Input, Modal, Select, Typography } from 'antd';

export default function ApiTokenCreate() {
  const [token, setToken] = useState<string>();
  const { list } = useNavigation();
  const { formProps, saveButtonProps } = useForm({
    redirect: false,
    onMutationSuccess: ({ data }) => setToken(data.token),
  });

  const { selectProps: userSelectProps } = useSelect({
    resource: 'users',
    optionLabel: 'name',
    optionValue: 'id',
  });

  return (
    <Create saveButtonProps={saveButtonProps}>
      <Form {...formProps} layout="vertical">
        <Form.Item
          label="User"
          name="userId"
          rules={[{ required: true, message: 'Please select a user' }]}
        >
          <Select {...userSelectProps} placeholder="Select user for this token" />
        </Form.Item>
        <Form.Item
          label="Token Name"
          name="name"
          rules={[{ required: true, message: 'Please input token name' }]}
        >
          <Input placeholder="e.g. My External App" />
        </Form.Item>
        <Form.Item label="Expires At" name="expiresAt">
          <DatePicker
            showTime
            style={{ width: '100%' }}
            placeholder="Select expiration date (optional)"
          />
        </Form.Item>
      </Form>
      <Modal
        title="API token created"
        open={token !== undefined}
        closable={false}
        maskClosable={false}
        keyboard={false}
        cancelButtonProps={{ hidden: true }}
        okText="I have copied the token"
        onOk={() => list('api_tokens')}
      >
        <p>Copy the token now. It will not be shown again.</p>
        <Typography.Text code copyable className="break-all">
          {token}
        </Typography.Text>
      </Modal>
    </Create>
  );
}
