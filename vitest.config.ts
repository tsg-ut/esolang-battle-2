import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const path = (value: string) => fileURLToPath(new URL(value, import.meta.url));

const alias = {
  '@esolang-battle/common': path('./packages/common/src/index.ts'),
  '@esolang-battle/db': path('./packages/db/src/index.ts'),
  '@': path('./apps/web/src'),
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'unit',
          include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts'],
        },
      },
      {
        // 専用の DB と Redis を使う。pnpm test:integration で実行する
        resolve: { alias },
        test: {
          name: 'integration',
          include: ['apps/*/test/**/*.test.ts'],
          fileParallelism: false,
          testTimeout: 90_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
