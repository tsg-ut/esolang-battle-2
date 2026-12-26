import { NextResponse } from 'next/server';

import { connection } from '@/server/queue';

import { prisma } from '@esolang-battle/db';

export const dynamic = 'force-dynamic';

const TIMEOUT_MS = 3000;

/** 利用者の要求に応えられるか。誰でも呼べるため、原因は応答に含めずログに残す */
export async function GET() {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out')), TIMEOUT_MS);
  });
  try {
    await Promise.race([Promise.all([prisma.$queryRaw`SELECT 1`, connection.ping()]), timeout]);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('Health check failed:', err);
    return NextResponse.json({ ok: false }, { status: 503 });
  } finally {
    clearTimeout(timer);
  }
}
