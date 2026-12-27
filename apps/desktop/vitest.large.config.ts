import { configDefaults, defineProject, mergeConfig } from 'vitest/config';
import desktop, { LARGE_TESTS } from './vitest.config.ts';

/**
 * Tests with 50 000 patients or 100 000 appointments: one file at a time, after all the others.
 * Next to them, tests that take 2 s waited up to 35 s for the disk of a Windows runner, and their
 * own time limits measured the other tests instead of the code.
 */
export default mergeConfig(
  { ...desktop, test: { ...desktop.test, include: [], exclude: configDefaults.exclude } },
  defineProject({
    test: {
      name: 'desktop-large',
      include: LARGE_TESTS,
      fileParallelism: false,
      sequence: { groupOrder: 1 },
    },
  }),
);
