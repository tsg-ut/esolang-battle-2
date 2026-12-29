import { type Prisma, prisma } from '@esolang-battle/db';

import { parseImageReference } from './registry';

export type Language = Prisma.LanguageGetPayload<object>;

/**
 * コマンドの引数で指定された言語を探す。ID、名前、イメージ名 (python3 か esolang/python3) で指定できる。
 * 見つからない指定があれば、一部だけを処理しないように例外を投げる
 */
export async function findLanguages(names: string[]): Promise<Language[]> {
  const languages = await prisma.language.findMany({ orderBy: { id: 'asc' } });
  if (names.length === 0) return languages;

  const selected = new Set<Language>();
  for (const name of names) {
    const key = name.toLowerCase();
    const matched = languages.filter((language) => {
      const { repository } = parseImageReference(language.dockerImageId);
      return [String(language.id), language.name, repository, repository.split('/').at(-1)].some(
        (value) => value?.toLowerCase() === key
      );
    });
    if (matched.length === 0) throw new Error(`言語が見つかりません: ${name}`);
    for (const language of matched) selected.add(language);
  }
  return [...selected];
}
