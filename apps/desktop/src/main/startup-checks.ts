/**
 * Startup integrity checks and recovery-mode triggers (docs/PHASE2_PLAN.md §17.3, decision 7).
 *
 * - Every start runs PRAGMA quick_check. A full integrity_check runs after an unclean shutdown
 *   (the running marker was left behind) and at least once a week.
 * - A missing or unreadable key, an unreadable database, a failed check, a failed migration or
 *   a corrupt restore journal opens the recovery screen instead of the application. Only the
 *   absence of OS key protection (Linux without a keyring) and an encryption module failure stay
 *   fatal startup errors: no backup can help with those.
 */
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type Sqlite from 'better-sqlite3-multiple-ciphers';
import type { Kysely } from 'kysely';
import type { RecoveryReason } from '../shared/ipc';
import { checkIntegrity } from './backup/snapshot';
import { DatabaseOpenError } from './db/connection';
import type { Database } from './db/schema';
import { KeystoreError } from './security/keystore';
import { JournalError } from './backup/restore-journal';

export const RUNNING_MARKER = 'running.marker';
const FULL_CHECK_KEY = 'integrity.last_full_check_at';
export const FULL_CHECK_INTERVAL_MS = 7 * 24 * 3600_000;

/** The recovery reason for a startup failure, or null when it must stay a fatal error. */
export function recoveryReasonFor(error: unknown): RecoveryReason | null {
  if (error instanceof JournalError) return 'restore_journal_corrupt';
  if (error instanceof KeystoreError) {
    return error.code === 'os_protection_unavailable' ? null : 'key_unavailable';
  }
  if (error instanceof DatabaseOpenError) {
    if (error.code === 'wrong_key_or_corrupt') return 'database_unreadable';
    if (error.code === 'migration_failed') return 'migration_failed';
    return null;
  }
  if (error instanceof IntegrityError) return 'integrity_failed';
  return null;
}

export class IntegrityError extends Error {
  constructor() {
    super('integrity_failed');
    this.name = 'IntegrityError';
  }
}

/** True if the previous run did not exit cleanly. Then marks this run as running. */
export function beginRun(dataDir: string): boolean {
  const marker = join(dataDir, RUNNING_MARKER);
  const unclean = existsSync(marker);
  writeFileSync(marker, '', { mode: 0o600 });
  return unclean;
}

export function endRun(dataDir: string): void {
  rmSync(join(dataDir, RUNNING_MARKER), { force: true });
}

/**
 * Checks the open database. Throws IntegrityError on failure. Returns which check ran.
 */
export async function checkStartupIntegrity(
  db: Kysely<Database>,
  raw: Sqlite.Database,
  options: { unclean: boolean; now: Date },
): Promise<'quick' | 'full'> {
  const row = await db
    .selectFrom('app_setting')
    .select('value')
    .where('key', '=', FULL_CHECK_KEY)
    .executeTakeFirst();
  let last: number | null;
  try {
    last = row ? Date.parse(JSON.parse(row.value) as string) : null;
  } catch {
    last = null;
  }
  const full =
    options.unclean ||
    last === null ||
    Number.isNaN(last) ||
    options.now.getTime() - last >= FULL_CHECK_INTERVAL_MS;
  if (!checkIntegrity(raw, full ? 'full' : 'quick')) throw new IntegrityError();
  if (full) {
    const value = JSON.stringify(options.now.toISOString());
    await db
      .insertInto('app_setting')
      .values({ key: FULL_CHECK_KEY, value, updated_at: options.now.toISOString() })
      .onConflict((oc) =>
        oc.column('key').doUpdateSet({ value, updated_at: options.now.toISOString() }),
      )
      .execute();
  }
  return full ? 'full' : 'quick';
}
