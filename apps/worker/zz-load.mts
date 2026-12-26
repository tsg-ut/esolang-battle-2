import { runAllTestCases } from './src/lib/docker';

const cases = (n: number) => Array.from({ length: n }, (_, id) => ({ id, input: `${id}` }));
const cpp =
  '#include <bits/stdc++.h>\nusing namespace std;int main(){string s;cin>>s;regex r("[0-9]+");cout<<(regex_match(s,r)?s:"no")<<endl;}';
const t0 = Date.now();
const sum = (r: any) => {
  const v: any[] = Object.values(r);
  return {
    sec: (Date.now() - t0) / 1000,
    ok: v.filter((c, i) => c.stdout.toString().trim() === `${i}`).length,
    to: v.filter((c) => c.timedOut).length,
    skip: v.filter((c) => c.skipped).length,
    exit: [...new Set(v.map((c) => c.exitCode))],
  };
};
if (process.argv[2] === 'cpp')
  console.log(
    'cpp',
    JSON.stringify(
      await Promise.all(
        [1, 2, 3, 4].map(async () =>
          sum(await runAllTestCases('esolang/cpp-gcc', Buffer.from(cpp), cases(22)))
        )
      )
    )
  );
else {
  console.log(
    'oom',
    JSON.stringify(
      sum(
        await runAllTestCases(
          'esolang/python3',
          Buffer.from('a=bytearray(10**9)\nfor i in range(0,10**9,4096):a[i]=1\nprint(1)'),
          cases(2)
        )
      )
    )
  );
  console.log(
    'loop',
    JSON.stringify(
      sum(await runAllTestCases('esolang/python3', Buffer.from('while 1:pass'), cases(8)))
    )
  );
}
process.exit(0);
