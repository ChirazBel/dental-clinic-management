import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { JournalError } from './backup/restore-journal';
import { DatabaseOpenError, openDatabase } from './db/connection';
import { KeystoreError } from './security/keystore';
import {
  beginRun,
  checkStartupIntegrity,
  endRun,
  IntegrityError,
  recoveryReasonFor,
} from './startup-checks';
import { TEST_KEY, useTempDir, useTestDatabase } from './test-utils';

describe('startup checks', () => {
  const tempDir = useTempDir();
  const openDb = useTestDatabase();

  it('maps startup failures to recovery reasons, keeping platform failures fatal', () => {
    expect(recoveryReasonFor(new KeystoreError('x', 'corrupt_key_file'))).toBe('key_unavailable');
    expect(recoveryReasonFor(new KeystoreError('x', 'key_missing_for_existing_database'))).toBe(
      'key_unavailable',
    );
    expect(recoveryReasonFor(new KeystoreError('x', 'os_decrypt_failed'))).toBe('key_unavailable');
    expect(recoveryReasonFor(new KeystoreError('x', 'os_protection_unavailable'))).toBeNull();
    expect(recoveryReasonFor(new DatabaseOpenError('x', 'wrong_key_or_corrupt'))).toBe(
      'database_unreadable',
    );
    expect(recoveryReasonFor(new DatabaseOpenError('x', 'migration_failed'))).toBe(
      'migration_failed',
    );
    expect(recoveryReasonFor(new DatabaseOpenError('x', 'encryption_unavailable'))).toBeNull();
    expect(recoveryReasonFor(new IntegrityError())).toBe('integrity_failed');
    expect(recoveryReasonFor(new JournalError('corrupt_journal'))).toBe('restore_journal_corrupt');
    expect(recoveryReasonFor(new Error('other'))).toBeNull();
  });

  it('detects an unclean shutdown with the running marker', () => {
    const dir = tempDir();
    expect(beginRun(dir)).toBe(false);
    expect(beginRun(dir)).toBe(true); // previous run never ended
    endRun(dir);
    expect(beginRun(dir)).toBe(false);
  });

  it('runs a full check first, after an unclean exit and weekly, a quick check otherwise', async () => {
    const { db, raw } = await openDb();
    const t0 = new Date('2026-12-21T08:00:00Z');
    expect(await checkStartupIntegrity(db, raw, { unclean: false, now: t0 })).toBe('full');
    const day = new Date(t0.getTime() + 86400_000);
    expect(await checkStartupIntegrity(db, raw, { unclean: false, now: day })).toBe('quick');
    expect(await checkStartupIntegrity(db, raw, { unclean: true, now: day })).toBe('full');
    const week = new Date(day.getTime() + 7 * 86400_000);
    expect(await checkStartupIntegrity(db, raw, { unclean: false, now: week })).toBe('full');
  });

  it('fails on a damaged database page', async () => {
    const dir = tempDir();
    const file = join(dir, 'clinic.db');
    const local = await openDatabase({ file, keyHex: TEST_KEY });
    local.raw.exec('create table filler (b blob)');
    const insert = local.raw.prepare('insert into filler values (randomblob(3000))');
    for (let i = 0; i < 200; i++) insert.run();
    local.raw.pragma('wal_checkpoint(TRUNCATE)');
    await local.close();
    // Damage one page in the middle of the file (SQLCipher then refuses to decrypt it).
    const bytes = readFileSync(file);
    const page = 4096 * Math.floor(bytes.length / 4096 / 2);
    for (let i = 100; i < 200; i++) bytes[page + i] = bytes[page + i]! ^ 0xff;
    writeFileSync(file, bytes);
    let failure: unknown = null;
    try {
      const reopened = await openDatabase({ file, keyHex: TEST_KEY });
      try {
        await checkStartupIntegrity(reopened.db, reopened.raw, { unclean: false, now: new Date() });
      } finally {
        await reopened.close();
      }
    } catch (error) {
      failure = error;
    }
    // Either opening or the integrity check must refuse it, and it maps to recovery mode.
    expect(recoveryReasonFor(failure)).not.toBeNull();
  });
});
