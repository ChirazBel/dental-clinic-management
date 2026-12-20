import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEST_KEY, useTempDir } from '../test-utils';
import { currentSchemaVersion, openDatabase, type DatabaseOpenError } from './connection';
import { LATEST_SCHEMA_VERSION } from './migrations';

describe('local database', () => {
  const tempDir = useTempDir();

  it('creates an encrypted file that does not contain plaintext', async () => {
    const file = join(tempDir(), 'clinic.db');
    const local = await openDatabase({ file, keyHex: TEST_KEY });
    await local.db
      .insertInto('app_setting')
      .values({
        key: 'marker',
        value: JSON.stringify('PLAINTEXT-MARKER-VALUE'),
        updated_at: new Date().toISOString(),
      })
      .execute();
    local.raw.pragma('wal_checkpoint(TRUNCATE)');
    await local.close();
    const bytes = readFileSync(file);
    expect(bytes.subarray(0, 16).toString('latin1')).not.toContain('SQLite format');
    expect(bytes.includes(Buffer.from('PLAINTEXT-MARKER-VALUE'))).toBe(false);
  });

  it('rejects a wrong key with a clear error', async () => {
    const file = join(tempDir(), 'clinic.db');
    await (await openDatabase({ file, keyHex: TEST_KEY })).close();
    await expect(openDatabase({ file, keyHex: 'cd'.repeat(32) })).rejects.toMatchObject({
      name: 'DatabaseOpenError',
      code: 'wrong_key_or_corrupt',
    } satisfies Partial<DatabaseOpenError>);
  });

  it('refuses to create an unencrypted on-disk database', async () => {
    await expect(openDatabase({ file: join(tempDir(), 'x.db'), keyHex: null })).rejects.toThrow(
      TypeError,
    );
  });

  it('migrates to the latest schema and is idempotent across restarts', async () => {
    const file = join(tempDir(), 'clinic.db');
    const first = await openDatabase({ file, keyHex: TEST_KEY });
    expect(await currentSchemaVersion(first.db)).toBe(LATEST_SCHEMA_VERSION);
    await first.close();
    const second = await openDatabase({ file, keyHex: TEST_KEY });
    expect(await currentSchemaVersion(second.db)).toBe(LATEST_SCHEMA_VERSION);
    expect(second.raw.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(second.raw.pragma('foreign_keys', { simple: true })).toBe(1);
    await second.close();
  });
});
