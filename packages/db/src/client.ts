import { PrismaPg } from '@prisma/adapter-pg';
import 'dotenv/config';
import { Pool } from 'pg';

import { PrismaClient as GeneratedClient } from '../prisma/generated/client/index';

/**
 * API の応答に誤って含めないように、既定では取得しない認証情報。
 * 必要な処理だけが select か omit で明示して取得する
 */
const SECRET_FIELDS = {
  user: { password: true },
  account: { access_token: true, refresh_token: true, id_token: true, session_state: true },
} as const;

function createPrismaClient() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl && process.env.NODE_ENV === 'production') {
    throw new Error('DATABASE_URL environment variable is not set');
  }

  // ビルド時などのために、DATABASE_URL がなければダミーの URL を使う (クエリの実行時にエラーになる)
  const pool = new Pool({
    connectionString: databaseUrl ?? 'postgresql://postgres:postgres@localhost:5432/dummy',
  });
  return new GeneratedClient({
    adapter: new PrismaPg(pool),
    omit: SECRET_FIELDS,
    log:
      databaseUrl && process.env.NODE_ENV === 'development'
        ? ['query', 'error', 'warn']
        : ['error'],
  });
}

export type PrismaClient = ReturnType<typeof createPrismaClient>;

/** トランザクションの中のクライアント。PrismaClient もそのまま渡せる */
export type TransactionClient = Omit<
  PrismaClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'
>;

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;
