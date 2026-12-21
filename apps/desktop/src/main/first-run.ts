/**
 * First start of an installation (T2.32, docs/SECURITY_REVIEW.md T40).
 *
 * The first-run wizard only becomes available once the database key has been saved by the
 * operating system and proven readable by a new process. Until then the database is created
 * under a pending name (`clinic.db.firstrun`) and holds no user data; only a verified key turns
 * it into `clinic.db`. Consequences:
 *
 * - `clinic.db` existing means its key was verified: an existing database is never paired with
 *   a new key (the Phase 1 invariant, T29, is unchanged).
 * - An interrupted first start (crash, power cut, killed process) leaves at most a key file and
 *   an empty pending database. The next start reuses the key if this process can read it, and
 *   otherwise sets the unreadable key file aside (never deleted) and starts over: no database
 *   exists that it could protect.
 * - On Windows, Chromium writes the DPAPI-wrapped safeStorage key into `Local State` some
 *   seconds after the first launch. The verification process starts with a copy of the
 *   `Local State` file as it is on disk, so it succeeds only once the key is persisted.
 */
import { existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { KeyAccess } from './backup/installation';
import { DB_FILE, journalPath, KEY_FILE } from './backup/restore-journal';
import { checkIntegrity } from './backup/snapshot';
import { appliedMigrations, openDatabase, openEncryptedRaw } from './db/connection';
import { MIGRATIONS } from './db/migrations';
import { KeystoreError, loadOrCreateDatabaseKey, readDatabaseKey } from './security/keystore';

export const FIRST_RUN_DB_FILE = `${DB_FILE}.firstrun`;
const PENDING_SUFFIXES = ['', '-wal', '-shm', '-journal'] as const;

/** Why the first start could not complete. Setup stays unavailable. */
export type FirstRunFailure = 'key_not_persisted' | 'key_verification_failed';

export class FirstRunError extends Error {
  constructor(readonly code: FirstRunFailure) {
    super(code);
    this.name = 'FirstRunError';
  }
}

/** Outcome of one verification of the pending database with the key file as stored. */
export type KeyCheckResult = 'ok' | 'key_unreadable' | 'database_unreadable' | 'failed';

/** Exit codes of the verification process (no output is ever printed). */
export const KEY_CHECK_EXIT_CODES: Record<Exclude<KeyCheckResult, 'failed'>, number> = {
  ok: 0,
  key_unreadable: 10,
  database_unreadable: 11,
};

export function keyCheckResultFromExitCode(code: number | null): KeyCheckResult {
  for (const [result, value] of Object.entries(KEY_CHECK_EXIT_CODES)) {
    if (value === code) return result as KeyCheckResult;
  }
  return 'failed';
}

/** True when this start has no database yet (and no restore in progress): a first start. */
export function isFirstRun(dataDir: string): boolean {
  return !existsSync(join(dataDir, DB_FILE)) && !existsSync(journalPath(dataDir));
}

function removePendingDatabase(dataDir: string): void {
  for (const suffix of PENDING_SUFFIXES) {
    // On Windows a verification process of a killed earlier start may still hold the file for
    // a moment: retry rather than fail the start.
    rmSync(join(dataDir, `${FIRST_RUN_DB_FILE}${suffix}`), {
      force: true,
      maxRetries: 20,
      retryDelay: 500,
    });
  }
}

/** Removes an empty pending database left next to an installed one (never user data). */
export function removeFirstRunLeftovers(dataDir: string): void {
  if (existsSync(join(dataDir, DB_FILE))) removePendingDatabase(dataDir);
}

/**
 * Opens the pending database with the key file exactly as stored, without creating or
 * rewriting anything, and checks it. Run inside the verification process.
 */
export async function checkPendingDatabase(
  dataDir: string,
  access: KeyAccess,
): Promise<KeyCheckResult> {
  let hex: string;
  try {
    ({ hex } = await readDatabaseKey({ file: join(dataDir, KEY_FILE), ...access }));
  } catch {
    return 'key_unreadable';
  }
  try {
    const raw = openEncryptedRaw(join(dataDir, FIRST_RUN_DB_FILE), hex);
    try {
      const version = appliedMigrations(raw).at(-1);
      const ok = checkIntegrity(raw, 'quick') && version !== undefined && version in MIGRATIONS;
      return ok ? 'ok' : 'database_unreadable';
    } finally {
      raw.close();
    }
  } catch {
    return 'database_unreadable';
  }
}

export interface FirstRunOptions {
  dataDir: string;
  access: KeyAccess;
  /**
   * Runs {@link checkPendingDatabase} in a new process that sees only what the operating system
   * has persisted (on Windows, a copy of `Local State` as it is on disk).
   */
  checkInFreshProcess: () => Promise<KeyCheckResult>;
  /** Total time allowed for the key to become readable from a new process. */
  timeoutMs: number;
  retryIntervalMs: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Diagnostics: codes only. */
  onEvent?: (event: 'key_set_aside' | 'check_failed', code: string) => void;
}

export interface FirstRunResult {
  /** An unreadable key from an interrupted first start was set aside and replaced. */
  keySetAside: boolean;
  /** 'fresh_process' normally; 'insecure_dev' for unpackaged development builds only. */
  verifiedBy: 'fresh_process' | 'insecure_dev';
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Prepares the database of a new installation and verifies its key before `clinic.db` exists.
 * Throws {@link FirstRunError} when the key cannot be shown to be persisted; keystore errors
 * that are not about this first start (no OS protection) are rethrown unchanged.
 */
export async function prepareFirstRun(options: FirstRunOptions): Promise<FirstRunResult> {
  const { dataDir, access } = options;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const keyFile = join(dataDir, KEY_FILE);
  const databaseFile = join(dataDir, DB_FILE);
  const pending = join(dataDir, FIRST_RUN_DB_FILE);
  if (!isFirstRun(dataDir)) throw new Error('prepareFirstRun called with an existing database');

  // A pending database never holds user data: recreate it from scratch.
  removePendingDatabase(dataDir);

  let keySetAside = false;
  if (existsSync(keyFile)) {
    try {
      await readDatabaseKey({ file: keyFile, ...access });
    } catch (error) {
      if (
        !(error instanceof KeystoreError) ||
        (error.code !== 'os_decrypt_failed' && error.code !== 'corrupt_key_file')
      ) {
        throw error;
      }
      // Left by an interrupted first start whose key the OS never persisted. No database exists
      // that it could open, so it is kept aside (for support) and a new key is created.
      renameSync(keyFile, join(dataDir, `keystore-unverified-${now()}.json`));
      keySetAside = true;
      options.onEvent?.('key_set_aside', error.code);
    }
  }

  // `existingDatabaseFile` keeps the Phase 1 refusal in force should a database appear.
  const key = await loadOrCreateDatabaseKey({
    file: keyFile,
    existingDatabaseFile: databaseFile,
    ...access,
  });
  const database = await openDatabase({ file: pending, keyHex: key.hex });
  database.raw.pragma('wal_checkpoint(TRUNCATE)');
  await database.close();

  // Same process first: the key just written opens the pending database.
  const local = await checkPendingDatabase(dataDir, access);
  if (local !== 'ok') {
    options.onEvent?.('check_failed', local);
    throw new FirstRunError('key_verification_failed');
  }

  let verifiedBy: FirstRunResult['verifiedBy'] = 'fresh_process';
  if (key.protection === 'insecure-dev') {
    // Development builds without a credential store: the key is a plain file, already on disk.
    verifiedBy = 'insecure_dev';
  } else {
    const deadline = now() + options.timeoutMs;
    for (;;) {
      const result = await options.checkInFreshProcess();
      if (result === 'ok') break;
      options.onEvent?.('check_failed', result);
      if (now() >= deadline) {
        throw new FirstRunError(
          result === 'key_unreadable' ? 'key_not_persisted' : 'key_verification_failed',
        );
      }
      await sleep(options.retryIntervalMs);
    }
  }

  for (const suffix of ['-wal', '-shm', '-journal']) rmSync(`${pending}${suffix}`, { force: true });
  renameSync(pending, databaseFile);
  return { keySetAside, verifiedBy };
}
