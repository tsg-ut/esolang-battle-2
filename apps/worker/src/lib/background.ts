const pending = new Set<Promise<void>>();

/** 結果を待たずに進める処理。失敗は記録だけして、終了時に完了を待てるようにする */
export function runInBackground(description: string, promise: Promise<unknown>) {
  const task: Promise<void> = promise
    .then(
      () => undefined,
      (err) => console.error(`Failed to ${description}:`, err)
    )
    .finally(() => pending.delete(task));
  pending.add(task);
}

export async function flushBackground() {
  while (pending.size > 0) await Promise.all(pending);
}
