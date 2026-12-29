'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';

import { trpc } from '@/utils/trpc';
import { Alert, Button, Card, Result, Space, Spin, Typography } from 'antd';

const { Title, Text } = Typography;

export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const utils = trpc.useUtils();
  const { data: me, isLoading: isLoadingMe } = trpc.me.useQuery();
  const { data: invitation, error } = trpc.getInvitation.useQuery({ token }, { retry: false });
  const accept = trpc.acceptInvitation.useMutation({
    onSuccess: async ({ contestId }) => {
      await utils.invalidate();
      router.push(`/contest/${contestId}/team`);
    },
  });

  if (error) {
    return (
      <Result
        status="404"
        title="招待リンクを使えません"
        subTitle={error.message}
        extra={<Link href="/contests">コンテスト一覧に戻る</Link>}
      />
    );
  }
  if (!invitation || isLoadingMe) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spin />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col items-center bg-gray-50 px-4 py-12">
      <Card className="w-full max-w-lg shadow-sm">
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Title level={3}>チームへの招待</Title>
          <div>
            <Text type="secondary">コンテスト: </Text>
            <Text strong>{invitation.contestName}</Text>
          </div>
          <div>
            <Text type="secondary">チーム: </Text>
            <Text strong>{invitation.teamName || '(名前なし)'}</Text>
          </div>
          {accept.error && <Alert type="error" showIcon message={accept.error.message} />}
          {me ? (
            <>
              <Text>{me.name} として参加します。</Text>
              <Button
                type="primary"
                block
                loading={accept.isPending}
                onClick={() => accept.mutate({ token })}
              >
                チームに入る
              </Button>
            </>
          ) : (
            <Link href={`/login?callbackUrl=${encodeURIComponent(`/invite/${token}`)}`}>
              <Button type="primary" block>
                ログインか新規登録をして参加する
              </Button>
            </Link>
          )}
        </Space>
      </Card>
    </div>
  );
}
