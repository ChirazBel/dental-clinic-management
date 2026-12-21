import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { openDatabase, type LocalDatabase } from './db/connection';

/** Creates a temporary directory removed after the current test. Never contains real data. */
export function useTempDir(): () => string {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  return () => {
    const dir = mkdtempSync(join(tmpdir(), 'dcm-test-'));
    dirs.push(dir);
    return dir;
  };
}

export const TEST_KEY = 'ab'.repeat(32);

export function useTestDatabase(): () => Promise<LocalDatabase> {
  const open: LocalDatabase[] = [];
  const tempDir = useTempDir();
  afterEach(async () => {
    for (const d of open.splice(0)) await d.close();
  });
  return async () => {
    const db = await openDatabase({ file: join(tempDir(), 'test.db'), keyHex: TEST_KEY });
    open.push(db);
    return db;
  };
}

export { fakeOs } from './test-fixtures/fake-os';
