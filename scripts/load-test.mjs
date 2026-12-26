// load-test.sh がコンテナの中で動かす、利用者の代わりのプログラム
const { USERS, MINUTES, SUBMISSIONS, TESTS } = process.env;
const BASE = 'http://web:3000/api/trpc';
const END = Date.now() + Number(MINUTES) * 60_000;
const MIX = [
  // 過去の開催の判定時間 (中央値 1〜3 秒、95% が 30 秒前後) に近づけた割合。1 件は 6 ケース
  { weight: 0.75, languageId: 1, code: 'print(input())' },
  {
    weight: 0.17,
    languageId: 2,
    code: '#include <bits/stdc++.h>\nusing namespace std;int main(){string s;cin>>s;if(regex_match(s,regex("[0-9]+")))cout<<s<<endl;}',
  },
  {
    weight: 0.08,
    languageId: 1,
    code: 'import time\nwhile time.process_time()<4:pass\nprint(input())',
  },
];

const latencies = [];
const errors = {};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pick = () => {
  let r = Math.random();
  return MIX.find(({ weight }) => (r -= weight) < 0) ?? MIX[0];
};

async function call(user, name, input, { mutation = false, timed = true } = {}) {
  const start = Date.now();
  const url = `${BASE}/${name}${mutation ? '' : `?input=${encodeURIComponent(JSON.stringify(input))}`}`;
  try {
    const response = await fetch(url, {
      method: mutation ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', authorization: `Bearer load-${user}` },
      body: mutation ? JSON.stringify(input) : undefined,
    });
    const body = await response.json();
    if (timed) latencies.push(Date.now() - start);
    if (response.ok) return body.result.data;
    count(`${name} ${response.status}`);
  } catch (err) {
    count(`${name} ${err.cause?.code ?? err.name}`);
  }
}

function count(key) {
  errors[key] = (errors[key] ?? 0) + 1;
}

// 1 人が同時に実行できるのは 1 件までなので、手の空いている人に割り当てる
const idle = { submission: new Set(), test: new Set() };
for (let user = 1; user <= Number(USERS); user++) {
  idle.submission.add(user);
  idle.test.add(user);
}
let skipped = 0;

async function arrivals(kind, perMinute, run) {
  while (true) {
    await sleep((-Math.log(1 - Math.random()) / perMinute) * 60_000);
    if (Date.now() >= END) return;
    const users = [...idle[kind]];
    const user = users[Math.floor(Math.random() * users.length)];
    if (!user) {
      skipped++;
      continue;
    }
    idle[kind].delete(user);
    void run(user, pick()).finally(() => idle[kind].add(user));
  }
}

let submitted = 0;
async function submit(user, { languageId, code }) {
  const submission = await call(
    user,
    'submitCode',
    { problemId: 1, languageId, code },
    { mutation: true }
  );
  if (!submission) return;
  submitted++;
  // 画面と同じように、結果が出るまで 5 秒ごとに一覧を見る
  while (Date.now() < END + 120_000) {
    await sleep(5000);
    const list = await call(user, 'getSubmissions', {
      contestId: 1,
      userId: `load-${user}`,
      limit: 20,
    });
    if (list && !list.items.some(({ status }) => status === 'WJ')) return;
  }
}

let tested = 0;
async function test(user, { languageId, code }) {
  const result = await call(
    user,
    'testCode',
    { languageId, code, stdin: '1' },
    { mutation: true, timed: false }
  );
  if (result) tested++;
}

// 盤面を開いている人
async function watch(user) {
  await sleep(Math.random() * 10_000);
  while (Date.now() < END) {
    await call(user, 'getBoard', { contestId: 1 });
    await sleep(10_000);
  }
}

await Promise.all([
  arrivals('submission', Number(SUBMISSIONS), submit),
  arrivals('test', Number(TESTS), test),
  ...[...idle.submission].map(watch),
]);
while (idle.submission.size < Number(USERS) || idle.test.size < Number(USERS)) {
  if (Date.now() > END + 150_000) break;
  await sleep(500);
}

latencies.sort((a, b) => a - b);
const p95 = latencies[Math.floor(latencies.length * 0.95)] / 1000;
console.log(`提出 ${submitted} 件、コードテスト ${tested} 件、空いている人がいない ${skipped} 件`);
console.log(
  `${p95 <= 1 ? 'OK' : 'NG'} P-4 API の応答: 95% が ${p95.toFixed(2)} 秒以内 (目標 1 秒、${latencies.length} 回)`
);
console.log(Object.keys(errors).length ? `NG エラー: ${JSON.stringify(errors)}` : 'OK エラーなし');
process.exit(0);
