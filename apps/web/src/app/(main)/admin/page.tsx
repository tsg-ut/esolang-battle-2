'use client';

import { useManagementRole } from '@/components/admin/useManagementRole';
import { NavigateToResource } from '@refinedev/nextjs-router';

export default function AdminPage() {
  const { role } = useManagementRole();
  return <NavigateToResource resource={role === 'ROOT' ? 'users' : 'contests'} />;
}
