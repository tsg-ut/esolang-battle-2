'use client';

import React, { useState } from 'react';

import { trpc } from '@/utils/trpc';
import { List } from '@refinedev/antd';
import { Table, Tag, Typography } from 'antd';
import dayjs from 'dayjs';

const { Text } = Typography;

function ResultTag({ succeeded }: { succeeded: boolean | null }) {
  if (succeeded === null) return <Tag>unknown</Tag>;
  return succeeded ? <Tag color="green">success</Tag> : <Tag color="red">failed</Tag>;
}

export default function AdminLogList() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const { data, isLoading } = trpc.adminGetLogs.useQuery({ page, pageSize });

  return (
    <List title="Operation Logs">
      <Table
        dataSource={data?.items}
        loading={isLoading}
        rowKey="id"
        pagination={{
          current: page,
          pageSize,
          total: data?.total,
          showSizeChanger: true,
          onChange: (nextPage, nextPageSize) => {
            setPage(nextPage);
            setPageSize(nextPageSize);
          },
        }}
      >
        <Table.Column
          dataIndex="createdAt"
          title="Time"
          width={180}
          render={(val: string) => dayjs(val).format('YYYY-MM-DD HH:mm:ss')}
        />
        <Table.Column
          dataIndex="adminName"
          title="Admin"
          render={(val: string | null, record: { adminId: string }) => val || record.adminId}
        />
        <Table.Column dataIndex="action" title="Action" />
        <Table.Column
          dataIndex="resultId"
          title="Result ID"
          render={(val: string | null) => val ?? '-'}
        />
        <Table.Column
          dataIndex="input"
          title="Input"
          render={(val: string) => (
            <Text code style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
              {val}
            </Text>
          )}
        />
        <Table.Column
          dataIndex="succeeded"
          title="Result"
          render={(val: boolean | null) => <ResultTag succeeded={val} />}
        />
      </Table>
    </List>
  );
}
