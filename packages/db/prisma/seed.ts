import { PrismaPg } from '@prisma/adapter-pg';
import bcrypt from 'bcryptjs';
import 'dotenv/config';
import { Pool } from 'pg';

import { PrismaClient } from '../prisma/generated/client/index';

const databaseUrl = process.env.DATABASE_URL;
const pool = new Pool({ connectionString: databaseUrl });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({
  adapter,
  log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error'],
});

// 以前の .env.example に載っていた値。公開されているため使わせない
const PUBLISHED_ADMIN_PASSWORD = 'admin-password';
// 画面から設定するときの長さ (packages/common の MIN_PASSWORD_LENGTH) に合わせる
const MIN_PASSWORD_LENGTH = 10;

/**
 * 管理者が 1 人もいないときだけ、環境変数の値で最初の管理者を作成する
 */
async function ensureInitialAdmin() {
  const adminCount = await prisma.user.count({ where: { isAdmin: true } });
  if (adminCount > 0) {
    console.log('Admin user already exists.');
    return;
  }

  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) {
    throw new Error('ADMIN_EMAIL and ADMIN_PASSWORD are required to create the first admin user.');
  }
  if (password === PUBLISHED_ADMIN_PASSWORD) {
    throw new Error('ADMIN_PASSWORD is a published example value. Set a different password.');
  }

  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }

  // 登録は誰でもできるため、同じメールアドレスの一般ユーザーを管理者に昇格させない
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    throw new Error('ADMIN_EMAIL is already used by a non-admin user. Set a different address.');
  }

  await prisma.user.create({
    data: {
      email,
      name: 'Admin User',
      password: await bcrypt.hash(password, 10),
      isAdmin: true,
    },
  });
  console.log(`Admin user created: ${email} / (using provided password)`);
}

async function main() {
  console.log('Seeding database...');

  await ensureInitialAdmin();

  console.log('Seeding completed.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
