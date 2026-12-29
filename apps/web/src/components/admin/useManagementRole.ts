import { trpc } from '@/utils/trpc';
import type { AccessControlProvider } from '@refinedev/core';

export type ManagementRole = 'ROOT' | 'ADMIN' | 'TESTER' | null;

/**
 * 担当するコンテストの中で最も強い役割。使えない操作を画面に出さないためだけに使う。
 * 実際に許すかは、コンテストごとにサーバーで確かめる
 */
export function useManagementRole() {
  const { data, isLoading } = trpc.getManagementRole.useQuery();
  return { role: data?.role ?? null, isLoading };
}

const ROOT_RESOURCES = ['users', 'languages', 'api_tokens'];

export function createAccessControl(role: ManagementRole): AccessControlProvider {
  return {
    can: async ({ resource = '', action }) => {
      if (role === 'ROOT') return { can: true };
      if (ROOT_RESOURCES.includes(resource)) return { can: false };
      // コンテストの作成と削除、提出の書き換えは Root だけができる
      if (action === 'create' || action === 'delete') {
        return { can: role === 'ADMIN' && !['contests', 'submissions'].includes(resource) };
      }
      // Tester も、設定の内容を見るために編集画面を開ける。保存はできない
      return { can: resource !== 'logs' || role === 'ADMIN' };
    },
    options: { buttons: { hideIfUnauthorized: true } },
  };
}
