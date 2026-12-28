import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'packages/*/vitest.config.ts',
      'apps/*/vitest.config.ts',
      'apps/desktop/vitest.large.config.ts',
      'scripts/vitest.config.mjs',
    ],
  },
});
