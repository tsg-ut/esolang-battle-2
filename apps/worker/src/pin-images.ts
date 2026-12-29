import { parseArgs } from 'node:util';

import { prisma } from '@esolang-battle/db';

import { parseImageReference, resolveDigest } from './lib/registry';
import { executionBackend, prepareImage } from './lib/runner';

// scripts/pin-images.sh が worker のコンテナの中で実行する。
// 言語のイメージに今のダイジェストを付け、Docker Hub 側で更新されても判定の環境が変わらないようにする
const PARALLEL = 6;

const { values: options } = parseArgs({
  options: { apply: { type: 'boolean' }, update: { type: 'boolean' } },
});

async function pin(current: string): Promise<boolean> {
  const reference = parseImageReference(current);
  if (reference.digest && !options.update) return true;
  try {
    const pinned = `${reference.name}@${await resolveDigest(reference)}`;
    if (pinned === current) return true;
    if (options.apply) {
      // 取り込めることを確かめてから切り替える
      await prepareImage(pinned);
      await prisma.language.updateMany({
        where: { dockerImageId: current },
        data: { dockerImageId: pinned },
      });
    }
    console.log(`${options.apply ? '変更した' : '変更する'}: ${current} -> ${pinned}`);
    return true;
  } catch (err) {
    console.log(`失敗: ${current}: ${err instanceof Error ? err.message.trim() : String(err)}`);
    return false;
  }
}

const languages = await prisma.language.findMany({
  distinct: ['dockerImageId'],
  select: { dockerImageId: true },
  orderBy: { dockerImageId: 'asc' },
});
console.log(`${languages.length} 種類のイメージを確認します (実行先: ${executionBackend})`);

const queue = languages.map(({ dockerImageId }) => dockerImageId);
let failures = 0;
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    for (let image = queue.shift(); image !== undefined; image = queue.shift()) {
      if (!(await pin(image))) failures++;
    }
  })
);

console.log(failures > 0 ? `${failures} 種類は変更していません` : '完了しました');
await prisma.$disconnect();
process.exit(failures > 0 ? 1 : 0);
