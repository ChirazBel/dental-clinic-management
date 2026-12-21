import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEST_KEY, useTempDir } from '../test-utils';
import {
  currentSchemaVersion,
  isValidDatabaseKey,
  openDatabase,
  type DatabaseOpenError,
} from './connection';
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
    await expect(
      openDatabase({ file: join(tempDir(), 'x.db'), keyHex: null }),
    ).rejects.toMatchObject({ code: 'invalid_key' });
    await expect(openDatabase({ file: '', keyHex: TEST_KEY })).rejects.toThrow(TypeError);
  });

  it('accepts only exactly 64 lower-case hex digits, and never echoes the rejected key', async () => {
    const file = join(tempDir(), 'x.db');
    const invalid: unknown[] = [
      'ab'.repeat(31), // 248 bits
      'ab'.repeat(33),
      'AB'.repeat(32), // upper case
      `${'ab'.repeat(31)}zz`,
      `${'ab'.repeat(31)}'"`, // SQL literal break-out attempt
      `ab'; ATTACH DATABASE 'x' AS y; --`,
      ` ${'ab'.repeat(32)}`,
      `${'ab'.repeat(32)}\n`,
      123,
      undefined,
      { toString: () => 'ab'.repeat(32) },
    ];
    for (const keyHex of invalid) {
      const error = await openDatabase({ file, keyHex: keyHex as string }).catch((e: unknown) => e);
      expect(error).toMatchObject({ name: 'DatabaseOpenError', code: 'invalid_key' });
      expect((error as Error).message).not.toContain(String(keyHex));
    }
    expect(isValidDatabaseKey(TEST_KEY)).toBe(true);
    // No file was created by any rejected attempt.
    expect(existsSync(file)).toBe(false);
  });

  it('confirms SQLCipher is active on every on-disk database', async () => {
    const local = await openDatabase({ file: join(tempDir(), 'c.db'), keyHex: TEST_KEY });
    expect(local.raw.pragma('cipher', { simple: true })).toBe('sqlcipher');
    await local.close();
  });

  it('keeps the key out of wrong-key errors (no driver message, no cause)', async () => {
    const file = join(tempDir(), 'clinic.db');
    await (await openDatabase({ file, keyHex: TEST_KEY })).close();
    const wrong = 'cd'.repeat(32);
    const error = await openDatabase({ file, keyHex: wrong }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'wrong_key_or_corrupt' });
    expect((error as Error).cause).toBeUndefined();
    const everything = JSON.stringify(error, Object.getOwnPropertyNames(error));
    expect(everything).not.toContain(wrong);
    expect(everything).not.toContain(TEST_KEY);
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
