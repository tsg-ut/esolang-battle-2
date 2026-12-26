import type { Prisma } from '@esolang-battle/db';

const MASKED_FIELDS = new Set(['password', 'email', 'token']);
// 問題文、提出コード、盤面の設定などの大きな値は、長さだけを残す
const MAX_FIELD_LENGTH = 10_000;

/** 管理者の操作の入力から、認証情報と個人情報を除き、大きな値を省いて、記録用の JSON にする */
export function toLoggedInput(input: unknown): Prisma.InputJsonValue {
  if (typeof input !== 'object' || input === null) return {};
  return Object.fromEntries(
    Object.entries(input)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => {
        if (MASKED_FIELDS.has(key)) return [key, '***'];
        const json = JSON.stringify(value) ?? 'null';
        if (json.length > MAX_FIELD_LENGTH) return [key, `(省略: ${json.length} 文字)`];
        return [key, JSON.parse(json)];
      })
  );
}

/** 作成か変更をした行の ID */
export function getResultId(data: unknown): string | null {
  if (typeof data !== 'object' || data === null || !('id' in data)) return null;
  return typeof data.id === 'number' || typeof data.id === 'string' ? String(data.id) : null;
}
