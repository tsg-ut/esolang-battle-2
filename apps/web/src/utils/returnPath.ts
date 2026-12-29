/** ログイン後に戻る場所。外のサイトへ移動させられないように、招待のページだけを受け付ける */
export function getReturnPath(value: string | null): string | null {
  return value && /^\/invite\/[\w-]+$/.test(value) ? value : null;
}
