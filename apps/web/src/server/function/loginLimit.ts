import { createHash } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

import { LOGIN_ATTEMPT_LIMIT, LOGIN_ATTEMPT_WINDOW_MS } from '@esolang-battle/common';

import { connection } from '../queue';

// 同時に試しても上限を超えないように、結果が分かる前に数える。
// 上限に達した時点から改めて時間を計り、止めている間の試行では延ばさない
const START_ATTEMPT_SCRIPT = `
local blocked = 0
for _, key in ipairs(KEYS) do
  local count = redis.call('INCR', key)
  if count == 1 or count == tonumber(ARGV[1]) then
    redis.call('PEXPIRE', key, ARGV[2])
  end
  if count > tonumber(ARGV[1]) then
    blocked = 1
  end
end
return blocked
`;

// 自分のアカウントでログインして IP アドレスの失敗を消せないように、成功した 1 回分だけを戻す
const CANCEL_ATTEMPT_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then
  redis.call('DECR', KEYS[1])
end
`;

const PRIVATE_ADDRESSES = new BlockList();
for (const [network, prefix] of [
  ['10.0.0.0', 8],
  ['127.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const) {
  PRIVATE_ADDRESSES.addSubnet(network, prefix, 'ipv4');
}
PRIVATE_ADDRESSES.addSubnet('fc00::', 7, 'ipv6');
PRIVATE_ADDRESSES.addSubnet('fe80::', 10, 'ipv6');
PRIVATE_ADDRESSES.addAddress('::1', 'ipv6');

/**
 * X-Forwarded-For から接続元を求める。左側は送信者が自由に書けるため、右から見る。
 * プロキシやコンテナの内部のアドレスしか分からないときは、全員をまとめて止めないように null を返す
 */
export function getClientAddress(forwardedFor: string | undefined): string | null {
  const addresses = (forwardedFor ?? '')
    .split(',')
    .map((address) => address.trim().replace(/^::ffff:(?=\d+\.)/i, ''))
    .reverse();
  for (const address of addresses) {
    const version = isIP(address);
    if (version === 0) return null;
    if (!PRIVATE_ADDRESSES.check(address, version === 4 ? 'ipv4' : 'ipv6')) return address;
  }
  return null;
}

// メールアドレスと IP アドレスを Redis にそのまま残さない
const getKey = (kind: 'email' | 'ip', value: string) =>
  `login-attempts:${kind}:${createHash('sha256').update(value).digest('hex')}`;

/**
 * ログインの試行を数える。失敗が続いて止めているときは null を返す。
 * 成功したら、戻り値の succeed を呼んで数え直す
 */
export async function startLoginAttempt(email: string, clientAddress: string | null) {
  const emailKey = getKey('email', email.trim().toLowerCase());
  const addressKey = clientAddress && getKey('ip', clientAddress);
  const keys = addressKey ? [emailKey, addressKey] : [emailKey];

  const blocked = await connection.eval(
    START_ATTEMPT_SCRIPT,
    keys.length,
    ...keys,
    LOGIN_ATTEMPT_LIMIT,
    LOGIN_ATTEMPT_WINDOW_MS
  );
  if (blocked === 1) return null;

  return {
    succeed: async () => {
      await connection.del(emailKey);
      if (addressKey) await connection.eval(CANCEL_ATTEMPT_SCRIPT, 1, addressKey);
    },
  };
}
