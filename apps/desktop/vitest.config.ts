import react from '@vitejs/plugin-react';
import { configDefaults, defineProject } from 'vitest/config';

/** Run apart, by vitest.large.config.ts. */
export const LARGE_TESTS = [
  'src/main/backup/database-tasks.test.ts',
  'src/main/services/appointments.test.ts',
  'src/main/services/patients.test.ts',
];

export default defineProject({
  plugins: [react()],
  test: {
    name: 'desktop',
    include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.mjs'],
    exclude: [...configDefaults.exclude, ...LARGE_TESTS],
    environment: 'node',
    // Renderer tests opt into jsdom with a `// @vitest-environment jsdom` docblock.
    setupFiles: ['./vitest.setup.ts'],
    // Many main-process tests hash passwords with Argon2id (64 MiB, 3 passes) or write real
    // encrypted backups. On shared CI runners, run in parallel, a 2 s test can take 6 s
    // (Windows, PR 2c): 5 s timeouts measured the runner, not the code. Assertions unchanged.
    testTimeout: 30_000,
  },
});
