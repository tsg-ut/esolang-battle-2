'use client';

import React, { useEffect, useMemo, useState } from 'react';

import { useRouter } from 'next/navigation';

import { createAccessControl, useManagementRole } from '@/components/admin/useManagementRole';
import { trpcDataProvider } from '@/lib/refine-trpc-provider';
import {
  AppstoreOutlined,
  CheckSquareOutlined,
  CloudUploadOutlined,
  CodeOutlined,
  DatabaseOutlined,
  FileTextOutlined,
  HistoryOutlined,
  KeyOutlined,
  TeamOutlined,
  TrophyOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { ThemedLayout, ThemedTitle, useNotificationProvider } from '@refinedev/antd';
import '@refinedev/antd/dist/reset.css';
import { Refine } from '@refinedev/core';
import { RefineKbar, RefineKbarProvider } from '@refinedev/kbar';
import routerProvider from '@refinedev/nextjs-router';
import { App as AntdApp, ConfigProvider } from 'antd';

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const { role, isLoading } = useManagementRole();
  const router = useRouter();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (mounted && !isLoading && !role) {
      router.push('/');
    }
  }, [role, isLoading, router, mounted]);

  const accessControl = useMemo(() => createAccessControl(role), [role]);

  if (!mounted || isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gray-50">
        <div className="text-gray-500">Loading admin panel...</div>
      </div>
    );
  }

  if (!role) return null;

  return (
    <RefineKbarProvider>
      <ConfigProvider
        theme={{
          token: {
            colorPrimary: '#1677ff',
          },
        }}
      >
        <AntdApp>
          <Refine
            dataProvider={trpcDataProvider()}
            notificationProvider={useNotificationProvider}
            routerProvider={routerProvider}
            accessControlProvider={accessControl}
            resources={[
              // --- マスターデータ (コンテスト非依存) ---
              {
                name: 'users',
                list: '/admin/users',
                create: '/admin/users/create',
                edit: '/admin/users/edit/:id',
                meta: { label: 'Users', icon: <UserOutlined /> },
              },
              {
                name: 'languages',
                list: '/admin/languages',
                create: '/admin/languages/create',
                edit: '/admin/languages/edit/:id',
                meta: { label: 'Languages', icon: <CodeOutlined /> },
              },
              {
                name: 'api_tokens',
                list: '/admin/api_tokens',
                create: '/admin/api_tokens/create',
                meta: { label: 'API Tokens', icon: <KeyOutlined /> },
              },
              {
                name: 'logs',
                list: '/admin/logs',
                meta: { label: 'Operation Logs', icon: <HistoryOutlined /> },
              },

              // --- 大会管理 ---
              {
                name: 'contests',
                list: '/admin/contests',
                create: '/admin/contests/create',
                edit: '/admin/contests/edit/:id',
                meta: { label: 'Contests', icon: <TrophyOutlined /> },
              },

              // --- 横断管理 (全コンテストのデータを一括表示) ---
              {
                name: 'all_contest_data',
                meta: { label: 'All Contest Data', icon: <DatabaseOutlined /> },
              },
              {
                name: 'teams',
                list: '/admin/teams',
                create: '/admin/teams/create',
                edit: '/admin/teams/edit/:id',
                meta: { label: 'Teams', icon: <TeamOutlined />, parent: 'all_contest_data' },
              },
              {
                name: 'problems',
                list: '/admin/problems',
                create: '/admin/problems/create',
                edit: '/admin/problems/edit/:id',
                meta: { label: 'Problems', icon: <FileTextOutlined />, parent: 'all_contest_data' },
              },
              {
                name: 'boards',
                list: '/admin/boards',
                create: '/admin/boards/create',
                edit: '/admin/boards/edit/:id',
                meta: { label: 'Boards', icon: <AppstoreOutlined />, parent: 'all_contest_data' },
              },
              {
                name: 'submissions',
                list: '/admin/submissions',
                meta: {
                  label: 'Submissions',
                  icon: <CloudUploadOutlined />,
                  parent: 'all_contest_data',
                },
              },
              {
                name: 'testcases',
                list: '/admin/testcases',
                create: '/admin/testcases/create',
                edit: '/admin/testcases/edit/:id',
                meta: {
                  label: 'TestCases',
                  icon: <CheckSquareOutlined />,
                  parent: 'all_contest_data',
                  hide: true,
                },
              },

              // --- ドキュメント ---
              {
                name: 'docs',
                meta: { label: 'Documentation', icon: <FileTextOutlined /> },
              },
              {
                name: 'judge_docs',
                list: '/admin/docs/judge',
                meta: { label: 'Judge System Guide', parent: 'docs' },
              },
              {
                name: 'board_docs',
                list: '/admin/docs/board',
                meta: { label: 'Board Config Guide', parent: 'docs' },
              },
            ]}
            options={{
              syncWithLocation: true,
              warnWhenUnsavedChanges: true,
            }}
          >
            <ThemedLayout
              Title={({ collapsed }) => <ThemedTitle collapsed={collapsed} text="Admin" />}
            >
              {children as any}
            </ThemedLayout>
            <RefineKbar />
          </Refine>
        </AntdApp>
      </ConfigProvider>
    </RefineKbarProvider>
  );
}
