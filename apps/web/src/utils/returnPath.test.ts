import { expect, test } from 'vitest';

import { getReturnPath } from './returnPath';

test.each([
  ['/invite/a_B-1', '/invite/a_B-1'],
  [null, null],
  ['', null],
  ['/admin', null],
  ['//example.com/invite/a', null],
  ['https://example.com/invite/a', null],
  ['/invite/..//example.com', null],
  ['/invite/a\n', null],
])('ログイン後に戻る場所 %j', (value, expected) => {
  expect(getReturnPath(value)).toBe(expected);
});
