import { parseArgs } from 'node:util';

import { prisma } from '@esolang-battle/db';

import { executionBackend, prepareImage } from './lib/execution/runner';
import { type Language, findLanguages } from './lib/images/languages';
import { listTags, parseImageReference, resolveDigest } from './lib/images/registry';

// scripts/pin-images.sh が worker のコンテナの中で実行する。
// 言語のイメージにダイジェストを付け、Docker Hub 側で更新されても判定の環境が変わらないようにする
const PARALLEL = 6;
// 管理画面での変更は、API の名前で記録されている
const ADMIN_ACTION = 'adminUpsertLanguage';
const CLI_ACTION = 'cliSetLanguageImage';

type Change = { createdAt: Date; by: string; before?: string; after: string };

/** 記録に残っているイメージの変更。新しい順 */
async function getHistory(language: Language): Promise<Change[]> {
  const logs = await prisma.adminLog.findMany({
    where: {
      action: { in: [ADMIN_ACTION, CLI_ACTION] },
      succeeded: true,
      resultId: String(language.id),
    },
    orderBy: { id: 'desc' },
  });
  return logs.flatMap(({ createdAt, adminName, input }) => {
    const { dockerImageId, before } = input as { dockerImageId?: string; before?: string };
    return dockerImageId ? [{ createdAt, by: adminName ?? '', before, after: dockerImageId }] : [];
  });
}

/** 1 つ前のイメージ。戻した後にもう一度実行すると、戻す前のイメージになる */
async function getPrevious(language: Language): Promise<string> {
  const images = (await getHistory(language)).flatMap(({ before, after }) => [after, before]);
  const previous = images.find((image) => image && image !== language.dockerImageId);
  if (!previous) throw new Error('前の版の記録がありません。--to で版を指定してください');
  return previous;
}

async function getTarget(language: Language): Promise<string> {
  const reference = parseImageReference(language.dockerImageId);
  if (options.revert) return await getPrevious(language);
  if (options.to) {
    // 次の --update で最新の版に上がるように、タグは残さない
    const name = reference.name.replace(/:[^:/]+$/, '');
    return `${name}@${await resolveDigest({ ...reference, tag: options.to })}`;
  }
  if (reference.digest && !options.update) return language.dockerImageId;
  return `${reference.name}@${await resolveDigest(reference)}`;
}

async function setImage(language: Language, image: string) {
  // 取り込めることを確かめてから切り替える
  await prepareImage(image);
  await prisma.$transaction([
    prisma.language.update({
      // 取り込みを待つ間に管理画面で変更されていたら、上書きしない
      where: { id: language.id, dockerImageId: language.dockerImageId },
      data: { dockerImageId: image },
    }),
    prisma.adminLog.create({
      data: {
        adminId: 'cli',
        adminName: 'scripts/pin-images.sh',
        action: CLI_ACTION,
        input: { id: language.id, before: language.dockerImageId, dockerImageId: image },
        resultId: String(language.id),
        succeeded: true,
      },
    }),
  ]);
}

/** 変更できなかったときは false を返す */
async function change(language: Language): Promise<boolean> {
  const label = `${language.id} (${language.name})`;
  try {
    const image = await getTarget(language);
    if (image === language.dockerImageId) {
      if (positionals.length > 0) console.log(`変更なし: ${label}: ${image}`);
      return true;
    }
    if (options.apply) await setImage(language, image);
    console.log(
      `${options.apply ? '変更した' : '変更する'}: ${label}: ${language.dockerImageId} -> ${image}`
    );
    return true;
  } catch (err) {
    console.log(`失敗: ${label}: ${err instanceof Error ? err.message.trim() : String(err)}`);
    return false;
  }
}

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    apply: { type: 'boolean' },
    update: { type: 'boolean' },
    to: { type: 'string' },
    revert: { type: 'boolean' },
    list: { type: 'boolean' },
    history: { type: 'boolean' },
    tags: { type: 'boolean' },
  },
});

async function main(): Promise<boolean> {
  const { apply, update, to, revert, list, history, tags } = options;
  if ([update, to, revert, list, history, tags].filter(Boolean).length > 1) {
    throw new Error('--update、--to、--revert、--list、--history、--tags は同時に使えません');
  }
  if (apply && (list || history || tags)) {
    throw new Error('--list、--history、--tags に --apply は使えません');
  }
  if ((to || revert || history || tags) && positionals.length === 0) {
    throw new Error('言語を指定してください');
  }
  const languages = await findLanguages(positionals);
  const repositories = new Set(
    languages.map(({ dockerImageId }) => parseImageReference(dockerImageId).repository)
  );
  if (to && repositories.size > 1) {
    throw new Error('--to では、違うイメージを使う言語を同時に指定できません');
  }

  if (list) {
    for (const { id, name, dockerImageId } of languages) {
      console.log([id, name, dockerImageId].join('\t'));
    }
    return true;
  }
  if (history || tags) {
    for (const language of languages) {
      console.log(`${language.id} (${language.name}): 今の版 ${language.dockerImageId}`);
      if (tags) {
        const names = await listTags(parseImageReference(language.dockerImageId));
        console.log(names.map((name) => `  ${name}`).join('\n'));
        continue;
      }
      for (const { createdAt, by, before, after } of await getHistory(language)) {
        console.log(`  ${createdAt.toISOString()} ${by}: ${before ? `${before} -> ` : ''}${after}`);
      }
    }
    return true;
  }

  console.log(`${languages.length} 件の言語を確認します (実行先: ${executionBackend})`);
  let failures = 0;
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let next = languages.shift(); next; next = languages.shift()) {
        if (!(await change(next))) failures++;
      }
    })
  );
  console.log(failures > 0 ? `${failures} 件は変更していません` : '完了しました');
  if (!apply) console.log('まだ何も変えていません。変更するには --apply を付けて実行します');
  return failures === 0;
}

const succeeded = await main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  return false;
});
await prisma.$disconnect();
process.exit(succeeded ? 0 : 1);
