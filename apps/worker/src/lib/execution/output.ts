import { JudgeScriptError } from './types';

/** /usr/bin/time -v の出力から CPU 時間を読み取る。なければ経過時間を使う */
export function parseDurationMs(timeText: string): number {
  const userTime = timeText.match(/User time \(seconds\): ([\d.]+)/);
  const systemTime = timeText.match(/System time \(seconds\): ([\d.]+)/);
  if (userTime && systemTime) {
    return Math.round((parseFloat(userTime[1]) + parseFloat(systemTime[1])) * 1000);
  }
  const elapsed = timeText.match(
    /Elapsed \(wall clock\) time \(h:mm:ss or m:ss\): (?:(\d+):)?(\d+):([\d.]+)/
  );
  if (!elapsed) return 0;
  const [, hours = '0', minutes, seconds] = elapsed;
  return Math.round(
    (parseInt(hours, 10) * 3600 + parseInt(minutes, 10) * 60 + parseFloat(seconds)) * 1000
  );
}

/** チェッカーか集計のスクリプトの出力を JSON として読む */
export function parseJudgeScriptOutput(stdout: Buffer, stderr: Buffer): unknown {
  try {
    return JSON.parse(stdout.toString('utf8').trim());
  } catch {
    throw new JudgeScriptError(
      `Invalid JSON from judge script: ${stdout.toString('utf8').slice(0, 1000)}\n${stderr.toString('utf8').slice(0, 1000)}`
    );
  }
}
