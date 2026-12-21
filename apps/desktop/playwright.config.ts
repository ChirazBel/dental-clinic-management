import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  // A first start waits for the OS to save the database key (about 12 s on Windows, T2.32).
  timeout: 180_000,
  fullyParallel: false,
  workers: 1,
  // No retries: a flaky test must fail visibly and be fixed, not hidden.
  retries: 0,
  reporter: process.env['CI'] ? [['github'], ['list']] : 'list',
  use: { trace: 'off' },
});
