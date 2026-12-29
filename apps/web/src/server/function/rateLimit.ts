import { TRPCError } from '@trpc/server';

import { connection } from '../queue';

const COUNT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return count
`;

/** 利用者ごとの回数を数え、windowMs の間に limit 回を超えたら TOO_MANY_REQUESTS を投げる */
export async function limitRate(action: string, userId: string, limit: number, windowMs: number) {
  const count = await connection.eval(COUNT_SCRIPT, 1, `rate-limit:${action}:${userId}`, windowMs);
  if (Number(count) > limit) {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: '操作の回数が多すぎます。しばらく待ってから再度お試しください。',
    });
  }
}
