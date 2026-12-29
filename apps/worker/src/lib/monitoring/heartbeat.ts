import { writeFile } from 'node:fs/promises';

import { prisma } from '@esolang-battle/db';

import { connection } from '../../queue';

// docker-compose.yml の healthcheck が、このファイルの更新時刻を見る
const HEARTBEAT_FILE = '/tmp/worker-heartbeat';
const INTERVAL_MS = 15 * 1000;

/** DB と Redis に接続できている間、ファイルの時刻を更新し続ける */
export function startHeartbeat() {
  const beat = async () => {
    try {
      await Promise.all([prisma.$queryRaw`SELECT 1`, connection.ping()]);
      await writeFile(HEARTBEAT_FILE, '');
    } catch (err) {
      console.error('Heartbeat failed:', err);
    }
    // 接続が止まっているときに、確認が積み重ならないようにする
    setTimeout(beat, INTERVAL_MS).unref();
  };
  void beat();
}
