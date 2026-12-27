import { ModalClient } from 'modal';

// scripts/monitor.sh が worker のコンテナの中で実行する。
// 「今月の使用額 1 時間の使用額」を USD で出力する。無料枠で相殺される前の額で、約 1 分遅れて反映される
const HOUR_MS = 60 * 60 * 1000;

const now = new Date();
const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
const currentHour = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;

// ライブラリに使用額を取る関数がないため、CLI の modal billing と同じ API を直接呼ぶ
const { cpClient } = new ModalClient();
const summary = await cpClient.workspaceBillingSummary({ startTimestamp: month });

// 1 時間ごとに区切られた額しか取れない。区切りの直後に見逃さないように、前の 1 時間も見る
const costs = new Map<number, number>();
const report = cpClient.workspaceBillingReport({
  startTimestamp: new Date(currentHour - HOUR_MS),
  endTimestamp: new Date(currentHour + HOUR_MS),
  resolution: 'h',
});
for await (const { interval, cost } of report) {
  const key = interval?.getTime() ?? 0;
  costs.set(key, (costs.get(key) ?? 0) + Number(cost));
}

console.log(
  `${Number(summary.meteredCost).toFixed(2)} ${Math.max(0, ...costs.values()).toFixed(2)}`
);
process.exit(0);
