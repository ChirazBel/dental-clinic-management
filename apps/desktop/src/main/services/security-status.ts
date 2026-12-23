/**
 * Read-only security overview for administrators (T2.27, PR 2c decision 1).
 *
 * Every value is read from the running application rather than restated: the policy constants
 * are the ones the code enforces (imported, not copied), the cipher is what SQLite reports for
 * the open database, and the OS key protection is assessed again with a fresh random probe each
 * time the page asks. Nothing here can be changed: the approved policy is fixed in code
 * (docs/PHASE2_PLAN.md §16), and this module has no write path.
 */
import { sql, type Kysely } from 'kysely';
import type { OsKeyStore, SecurityStatusView } from '../../shared/ipc';
import { assessEncryptionAtRest } from '../db/encryption-at-rest';
import type { Database } from '../db/schema';
import { ARGON2_PARAMS, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../security/passwords';
import type { KeyProtection } from '../security/keystore';
import type { OsProtectionAssessment } from '../security/os-protection';
import { listUsers, lockMinutesAfter, MAX_FAILED_ATTEMPTS, MAX_LOCK_MINUTES } from './accounts';
import { recoveryStatus } from './recovery';
import { IDLE_LOCK_MS, MAX_SESSION_MS, REAUTH_WINDOW_MS } from './session-manager';

/** What the main process provides: a live probe of the OS protection, and the launch mode. */
export interface SecurityProbe {
  /** Encrypts and decrypts a random probe with the OS now (see security/os-protection.ts). */
  assessOsProtection(): Promise<OsProtectionAssessment>;
  /** Linux only: the secret store Electron selected (e.g. gnome_libsecret, kwallet5). */
  storageBackend(): string | null;
  platform: NodeJS.Platform;
  /** Packaged builds enforce the launch guard (T2.33); development builds do not. */
  packaged: boolean;
  /** The open database file, inspected on disk (never sent to the renderer). */
  databaseFile: string;
}

export function osKeyStore(
  mode: KeyProtection,
  platform: NodeJS.Platform,
  backend: string | null,
): OsKeyStore {
  if (mode === 'insecure-dev') return 'development_file';
  if (platform === 'win32') return 'windows_dpapi';
  if (platform === 'darwin') return 'macos_keychain';
  if (backend?.startsWith('gnome_libsecret')) return 'linux_secret_service';
  if (backend?.startsWith('kwallet')) return 'linux_kwallet';
  return 'linux_other';
}

/**
 * The cipher the connection is configured with (e.g. "sqlcipher"). This alone does not prove the
 * file is encrypted (a plaintext database reports a cipher too): see encryption-at-rest.ts.
 */
async function databaseCipher(db: Kysely<Database>): Promise<string | null> {
  try {
    const result = await sql<Record<string, unknown>>`PRAGMA cipher`.execute(db);
    const value = result.rows[0] ? Object.values(result.rows[0])[0] : null;
    return typeof value === 'string' && /^[a-z0-9_-]{1,32}$/i.test(value) ? value : null;
  } catch {
    return null;
  }
}

export async function getSecurityStatus(
  db: Kysely<Database>,
  input: { keyProtection: KeyProtection; probe: SecurityProbe; now: Date },
): Promise<SecurityStatusView> {
  const { probe, now } = input;
  let check: SecurityStatusView['keyProtection']['check'];
  if (input.keyProtection === 'os') {
    const assessment = await probe
      .assessOsProtection()
      .catch((): OsProtectionAssessment => ({ usable: false, reason: 'roundtrip_failed' }));
    check = assessment.usable ? { usable: true } : { usable: false, reason: assessment.reason };
  } else {
    // Development builds only (DCM_INSECURE_DEV_KEYSTORE): the key is a plain file.
    check = { usable: false, reason: 'insecure_development_key' };
  }

  const users = await listUsers(db, now);
  const active = users.filter((u) => u.status === 'active');
  const lastVerification = await db
    .selectFrom('audit_log')
    .leftJoin('user_account', 'user_account.id', 'audit_log.user_id')
    .select([
      'audit_log.occurred_at',
      'audit_log.details',
      'user_account.username',
      'user_account.display_name',
    ])
    .where('audit_log.action', '=', 'audit.verified')
    .orderBy('audit_log.seq', 'desc')
    .limit(1)
    .executeTakeFirst();
  let lastResult = 'unknown';
  if (lastVerification) {
    try {
      const r = (JSON.parse(lastVerification.details) as { result?: unknown }).result;
      if (r === 'intact' || r === 'attention' || r === 'intact_unconfirmed' || r === 'broken') {
        lastResult = r;
      }
    } catch {
      // Shown as unknown.
    }
  }

  return {
    policy: {
      passwordMinLength: PASSWORD_MIN_LENGTH,
      passwordMaxLength: PASSWORD_MAX_LENGTH,
      passwordHashing: {
        algorithm: 'argon2id',
        memoryKiB: ARGON2_PARAMS.memoryCost,
        iterations: ARGON2_PARAMS.timeCost,
        parallelism: ARGON2_PARAMS.parallelism,
      },
      lockout: {
        failedAttempts: MAX_FAILED_ATTEMPTS,
        firstLockMinutes: lockMinutesAfter(MAX_FAILED_ATTEMPTS),
        maxLockMinutes: MAX_LOCK_MINUTES,
      },
      idleLockMinutes: IDLE_LOCK_MS / 60_000,
      maxSessionHours: MAX_SESSION_MS / 3_600_000,
      reauthWindowMinutes: REAUTH_WINDOW_MS / 60_000,
    },
    database: {
      cipher: await databaseCipher(db),
      // From the files themselves: header, WAL pages, and a read attempt without the key.
      atRest: await assessEncryptionAtRest(probe.databaseFile),
    },
    keyProtection: {
      mode: input.keyProtection,
      store: osKeyStore(input.keyProtection, probe.platform, probe.storageBackend()),
      check,
      checkedAt: now.toISOString(),
    },
    launchGuard: { enforced: probe.packaged },
    recovery: await recoveryStatus(db),
    accounts: {
      active: active.length,
      administrators: active.filter((u) => u.roles.includes('administrator')).length,
      locked: users.filter((u) => u.lockedUntil !== null).length,
      mustChangePassword: active.filter((u) => u.mustChangePassword).length,
    },
    lastAuditVerification: lastVerification
      ? {
          at: lastVerification.occurred_at,
          result: lastResult,
          by: lastVerification.username
            ? {
                username: lastVerification.username,
                displayName: lastVerification.display_name ?? lastVerification.username,
              }
            : null,
        }
      : null,
  };
}
