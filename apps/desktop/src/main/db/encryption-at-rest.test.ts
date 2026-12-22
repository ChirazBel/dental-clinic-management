import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3-multiple-ciphers';
import { describe, expect, it } from 'vitest';
import { TEST_KEY, useTempDir } from '../test-utils';
import { openDatabase } from './connection';
import { assessEncryptionAtRest, inspectDatabaseFiles } from './encryption-at-rest';

/** A plaintext SQLite database in WAL mode, left open so that its WAL holds the pages. */
function plaintextDatabase(file: string): Sqlite.Database {
  const raw = new Sqlite(file);
  raw.pragma('journal_mode = WAL');
  raw.exec(`create table t(x); insert into t values ('SYNTHETIC-MARKER')`);
  return raw;
}

describe('encryption at rest, read from the files (M1)', () => {
  const tempDir = useTempDir();

  it('reports the application database as encrypted, WAL included', async () => {
    const file = join(tempDir(), 'clinic.db');
    const local = await openDatabase({ file, keyHex: TEST_KEY });
    await local.db
      .insertInto('app_setting')
      .values({ key: 'marker', value: '"SYNTHETIC-MARKER"', updated_at: new Date().toISOString() })
      .execute();
    // Not checkpointed: the newest pages, page 1 included, are only in the WAL.
    expect(await inspectDatabaseFiles(file)).toEqual({
      plaintextHeader: false,
      wal: 'present',
      plaintextWalFrames: 0,
      readableWithoutKey: false,
    });
    expect(await assessEncryptionAtRest(file)).toEqual({ encrypted: true, wal: 'present' });
    await local.close();
  });

  it('never reports a plaintext database as protected, whatever PRAGMA cipher says', async () => {
    const file = join(tempDir(), 'clinic.db');
    const raw = plaintextDatabase(file);
    // The connection can be configured for SQLCipher without the file being encrypted.
    raw.pragma(`cipher='sqlcipher'`);
    expect(raw.pragma('cipher', { simple: true })).toBe('sqlcipher');
    const inspection = await inspectDatabaseFiles(file);
    expect(inspection).toMatchObject({ plaintextHeader: true, readableWithoutKey: true });
    expect(inspection.plaintextWalFrames).toBeGreaterThan(0);
    expect(await assessEncryptionAtRest(file)).toEqual({
      encrypted: false,
      problem: 'plaintext_database',
    });
    raw.close();
  });

  it('refuses an encrypted file whose WAL carries plaintext pages', async () => {
    const dir = tempDir();
    const file = join(dir, 'clinic.db');
    await (await openDatabase({ file, keyHex: TEST_KEY })).close();
    const plain = plaintextDatabase(join(dir, 'plain.db'));
    copyFileSync(join(dir, 'plain.db-wal'), `${file}-wal`);
    expect(await assessEncryptionAtRest(file)).toEqual({
      encrypted: false,
      problem: 'plaintext_wal',
    });
    plain.close();
  });

  it('does not call an unreadable or non-database file encrypted', async () => {
    const dir = tempDir();
    expect(await assessEncryptionAtRest(join(dir, 'missing.db'))).toEqual({
      encrypted: false,
      problem: 'unreadable_database',
    });
    // An empty file has no plaintext header, but SQLite reads it without a key as an empty
    // plaintext database: the keyless read catches what the header check cannot.
    writeFileSync(join(dir, 'zero.db'), Buffer.alloc(0));
    expect(await assessEncryptionAtRest(join(dir, 'zero.db'))).toEqual({
      encrypted: false,
      problem: 'readable_without_key',
    });
  });
});
