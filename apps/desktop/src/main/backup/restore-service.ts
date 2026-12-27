/**
 * Restore from an encrypted backup (docs/PHASE2_PLAN.md §6.5, §17.3).
 *
 * `inspect` reads the authenticated-later header (no key needed) to show what the file is.
 * `stage` does all the work that can fail while the current installation stays untouched:
 *
 *   1. unlock the backup master key: this installation's own key when it knows the backup's
 *      key id (also retired keys), otherwise the recovery code (Argon2id, throttled);
 *   2. authenticate and extract the whole file, open the snapshot with its snapshot key,
 *      integrity_check, compare it with the manifest (tables, parts, audit heads); the patient
 *      documents stay encrypted with the keys in the database and are staged as they are, from
 *      the backup or from the folder next to it; if any is missing there, nothing is restored
 *      unless the user accepted it;
 *   3. check the audit chains against the anchors in the manifest (S16);
 *   4. re-key the snapshot to a brand-new database key, run the migrations (S15) and check again;
 *   5. give the restored database a new device identity, end every session and append
 *      `restore.completed` as the first entry of the new device's audit chain;
 *   6. write the new key's OS-protected key file next to it and the journal (`staged`).
 *
 * The swap happens at the next start (restore-journal.ts). Keys exist only in memory and in
 * OS-protected or SQLCipher-encrypted files; errors carry codes only.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { uuidv7 } from '@dcm/shared';
import type { Kysely } from 'kysely';
import {
  DatabaseOpenError,
  openDatabase,
  openEncryptedRaw,
  rekeyConnection,
  type LocalDatabase,
} from '../db/connection';
import { MIGRATIONS } from '../db/migrations';
import type { Database } from '../db/schema';
import { documentFileName, DOCUMENTS_DIR } from '../documents/store';
import { writeProtectedKeyFile, type OsCredentialProtection } from '../security/keystore';
import { openWithRecoveryCode } from '../security/recovery-code';
import { clearThrottle, lockedUntil, lockMinutesAfter, recordFailure } from '../services/accounts';
import { appendAudit, verifyAuditChain, type AuditInput } from '../services/audit';
import { DeviceContext } from '../services/device';
import { RECOVERY_THROTTLE_KEY } from '../services/recovery';
import type { DatabaseTasks } from './database-tasks';
import { extractBackup } from './extract';
import {
  BackupFormatError,
  readBackupHeader,
  SEPARATE_DOCUMENTS_FORMAT,
  type BackupHeader,
  type BackupManifest,
} from './format';
import {
  DB_FILE,
  KEY_FILE,
  journalPath,
  JournalError,
  readJournal,
  restoreRoot,
  stagingDir,
  writeJournal,
  type RestoreEntryPoint,
} from './restore-journal';
import {
  readIntactFile,
  SEPARATE_DOCUMENTS_DIR,
  separateDocumentPath,
  writeNewFile,
} from './separate-documents';
import { checkIntegrity, kyselyView } from './snapshot';

export type RestoreErrorCode =
  | 'not_a_backup'
  | 'unsupported_format'
  | 'corrupt_header'
  | 'damaged'
  | 'invalid_content'
  | 'documents_missing'
  | 'backup_too_new'
  | 'recovery_code_required'
  | 'invalid_code'
  | 'locked'
  | 'audit_anchor_mismatch'
  | 'migration_failed'
  | 'restore_in_progress'
  | 'os_protection_unavailable'
  | 'restore_failed';

export class RestoreError extends Error {
  constructor(readonly code: RestoreErrorCode) {
    super(code);
    this.name = 'RestoreError';
  }
}

/** Recovery-code attempt throttling: in the database when one is open, in memory otherwise. */
export interface RestoreThrottle {
  lockedUntil(now: Date): Promise<string | null>;
  recordFailure(now: Date): Promise<void>;
  clear(): Promise<void>;
}

export function databaseThrottle(db: Kysely<Database>): RestoreThrottle {
  return {
    lockedUntil: (now) => lockedUntil(db, RECOVERY_THROTTLE_KEY, now),
    recordFailure: async (now) => {
      await recordFailure(db, RECOVERY_THROTTLE_KEY, now);
    },
    clear: () => clearThrottle(db, RECOVERY_THROTTLE_KEY),
  };
}

/** Same lock schedule as logins, kept for this process only (no database is open). */
export function memoryThrottle(): RestoreThrottle {
  let failures = 0;
  let until: number | null = null;
  return {
    lockedUntil: (now) =>
      Promise.resolve(
        until !== null && until > now.getTime() ? new Date(until).toISOString() : null,
      ),
    recordFailure: (now) => {
      failures += 1;
      const minutes = lockMinutesAfter(failures);
      until = minutes > 0 ? now.getTime() + minutes * 60_000 : null;
      return Promise.resolve();
    },
    clear: () => {
      failures = 0;
      until = null;
      return Promise.resolve();
    },
  };
}

export interface RestoreDeps {
  dataDir: string;
  os: OsCredentialProtection;
  allowInsecureDevKey: boolean;
  /** The open installation, when there is one (not in recovery mode). */
  current: { db: Kysely<Database>; device: DeviceContext } | null;
  throttle: RestoreThrottle;
  now?: () => Date;
  /** Where the snapshot is checked. The application passes its worker threads. */
  tasks?: DatabaseTasks;
}

export interface BackupSummary {
  backupId: string;
  createdAt: string;
  clinicId: string;
  sourceDeviceId: string;
  appVersion: string;
  schemaVersion: string;
  /** False when the backup comes from a newer application version (unknown schema). */
  compatible: boolean;
  /** False when this installation can open the backup with its own key. */
  needsRecoveryCode: boolean;
  /** Null when no clinic is set up here yet. */
  sameClinic: boolean | null;
  /** In the file, in the folder next to it, or in such a folder that is not there. */
  documents: 'included' | 'separate' | 'separate_folder_missing';
}

const KNOWN_SCHEMAS = new Set(Object.keys(MIGRATIONS));

function formatCode(error: unknown): RestoreErrorCode {
  if (error instanceof RestoreError) return error.code;
  if (error instanceof BackupFormatError) {
    return error.code === 'wrong_key' ? 'invalid_code' : error.code;
  }
  if (error instanceof DatabaseOpenError && error.code === 'migration_failed') {
    return 'migration_failed';
  }
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'os_protection_unavailable') return 'os_protection_unavailable';
  return 'restore_failed';
}

export class RestoreService {
  private readonly now: () => Date;

  constructor(private readonly deps: RestoreDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  async inspect(file: string): Promise<BackupSummary> {
    let header: BackupHeader;
    try {
      ({ header } = await readBackupHeader(file));
    } catch (error) {
      throw new RestoreError(formatCode(error));
    }
    return {
      backupId: header.backup_id,
      createdAt: header.created_at,
      clinicId: header.clinic_id,
      sourceDeviceId: header.source_device_id,
      appVersion: header.app_version,
      schemaVersion: header.schema_version,
      compatible: KNOWN_SCHEMAS.has(header.schema_version),
      needsRecoveryCode: (await this.localBmk(header.key_id)) === null,
      sameClinic: await this.sameClinic(header.clinic_id),
      documents:
        header.format !== SEPARATE_DOCUMENTS_FORMAT
          ? 'included'
          : existsSync(join(dirname(file), SEPARATE_DOCUMENTS_DIR))
            ? 'separate'
            : 'separate_folder_missing',
    };
  }

  /**
   * Prepares the restore. Resolves with the restore id once the journal is `staged`; the
   * application must then restart. Throws RestoreError; the current installation is unchanged.
   */
  async stage(input: {
    file: string;
    recoveryCode?: string;
    /** Restore even if documents stored next to the backup are missing or damaged. */
    acceptMissingDocuments?: boolean;
    entryPoint: RestoreEntryPoint;
    userId: string | null;
  }): Promise<{ restoreId: string; backupId: string }> {
    const { dataDir } = this.deps;
    // A corrupt journal (recovery reason `restore_journal_corrupt`) is set aside only from the
    // recovery screen, and only once the new restore is fully staged: the data and staging
    // folders it described are left untouched (nothing is deleted).
    let corruptJournal = false;
    try {
      if (readJournal(dataDir)) throw new RestoreError('restore_in_progress');
    } catch (error) {
      if (!(error instanceof JournalError) || input.entryPoint !== 'recovery') {
        throw error instanceof RestoreError ? error : new RestoreError('restore_in_progress');
      }
      corruptJournal = true;
    }
    const restoreId = uuidv7(this.now().getTime());
    const dir = stagingDir(dataDir, restoreId);
    let backupId: string | null = null;
    try {
      let header: BackupHeader;
      try {
        ({ header } = await readBackupHeader(input.file));
      } catch (error) {
        throw new RestoreError(formatCode(error));
      }
      backupId = header.backup_id;
      if (!KNOWN_SCHEMAS.has(header.schema_version)) throw new RestoreError('backup_too_new');
      const bmk = await this.unlock(header, input.recoveryCode);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      try {
        await this.prepare(
          input.file,
          bmk,
          dir,
          header,
          input.entryPoint,
          input.acceptMissingDocuments ?? false,
        );
      } finally {
        bmk.fill(0);
      }
      if (corruptJournal) {
        renameSync(
          journalPath(dataDir),
          join(dataDir, `restore-journal-corrupt-${this.now().getTime()}.json`),
        );
      }
      writeJournal(dataDir, {
        version: 1,
        id: restoreId,
        state: 'staged',
        created_at: this.now().toISOString(),
        backup_id: header.backup_id,
        entry_point: input.entryPoint,
      });
      await this.auditCurrent({
        action: 'restore.staged',
        userId: input.userId,
        entityType: 'backup',
        entityId: header.backup_id,
        details: { restore_id: restoreId, entry_point: input.entryPoint },
      });
      return { restoreId, backupId: header.backup_id };
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      const root = restoreRoot(dataDir);
      if (existsSync(root) && readdirSync(root).length === 0) rmSync(root, { recursive: true });
      const code = formatCode(error);
      await this.auditCurrent({
        action: 'restore.failed',
        userId: input.userId,
        entityType: backupId ? 'backup' : null,
        entityId: backupId,
        details: { error_code: code, entry_point: input.entryPoint },
      }).catch(() => undefined);
      throw new RestoreError(code);
    }
  }

  private async unlock(header: BackupHeader, recoveryCode: string | undefined): Promise<Buffer> {
    const local = await this.localBmk(header.key_id);
    if (local) return local;
    if (recoveryCode === undefined || recoveryCode === '') {
      throw new RestoreError('recovery_code_required');
    }
    const now = this.now();
    if (await this.deps.throttle.lockedUntil(now)) throw new RestoreError('locked');
    const bmk = await openWithRecoveryCode(recoveryCode, {
      keyId: header.key_id,
      kdf: header.kdf,
      wrappedBmk: header.wrapped_bmk,
    });
    if (!bmk) {
      await this.deps.throttle.recordFailure(now);
      throw new RestoreError('invalid_code');
    }
    await this.deps.throttle.clear();
    return bmk;
  }

  private async prepare(
    file: string,
    bmk: Buffer,
    dir: string,
    header: BackupHeader,
    entryPoint: RestoreEntryPoint,
    acceptMissingDocuments: boolean,
  ): Promise<void> {
    const documentsDir = join(dir, DOCUMENTS_DIR);
    mkdirSync(documentsDir, { mode: 0o700 });
    const extracted = await extractBackup(file, bmk, dir, this.deps.tasks, documentsDir);
    const { manifest, snapshotFile } = extracted;
    const missing = await this.stageSeparateDocuments(file, manifest, documentsDir);
    if (missing > 0 && !acceptMissingDocuments) throw new RestoreError('documents_missing');
    if (readdirSync(documentsDir).length === 0) rmSync(documentsDir, { recursive: true });

    // Audit anchors (S16): the chains must still end exactly at the heads recorded at backup
    // time (extractBackup compared the heads), and be intact if they were intact then.
    const newKey = randomBytes(32).toString('hex');
    const raw = openEncryptedRaw(snapshotFile, manifest.snapshot_key);
    let auditFlag: 'valid' | 'broken_at_backup';
    try {
      const check = await verifyAuditChain(
        kyselyView(raw),
        manifest.audit.heads.map((h) => ({ deviceId: h.deviceId, hash: h.hash })),
      );
      if (manifest.audit.valid) {
        if (!check.valid) throw new RestoreError('audit_anchor_mismatch');
        auditFlag = 'valid';
      } else {
        auditFlag = 'broken_at_backup';
      }
      rekeyConnection(raw, newKey);
    } finally {
      raw.close();
    }

    const target = join(dir, DB_FILE);
    renameSync(snapshotFile, target);

    let local: LocalDatabase | null = null;
    try {
      // Runs the bundled migrations on the restored copy (older backups, S15).
      local = await openDatabase({ file: target, keyHex: newKey });
      const previous = await local.db
        .selectFrom('local_device')
        .select('device_id')
        .executeTakeFirstOrThrow();
      const newDeviceId = uuidv7(this.now().getTime());
      await local.db
        .updateTable('local_device')
        .set({ device_id: newDeviceId })
        .where('singleton', '=', 1)
        .execute();
      // The HLC keeps its last timestamp (local_device.last_hlc) under the new node id.
      const device = await DeviceContext.load(local.db, () => this.now().getTime());
      const at = this.now();
      await local.db.transaction().execute(async (trx) => {
        // Sessions of the backed-up installation never carry over.
        await trx.deleteFrom('auth_session').execute();
        await trx
          .updateTable('backup_record')
          .set({ status: 'failed', error_code: 'interrupted', completed_at: at.toISOString() })
          .where('status', '=', 'running')
          .execute();
        await appendAudit(
          trx,
          { deviceId: device.deviceId, hlc: await device.nextHlc(trx), now: at },
          {
            action: 'restore.completed',
            userId: null,
            entityType: 'backup',
            entityId: header.backup_id,
            details: {
              previous_device_id: previous.device_id,
              source_device_id: header.source_device_id,
              entry_point: entryPoint,
              backup_schema_version: header.schema_version,
              audit: auditFlag,
              missing_documents: missing,
            },
          },
        );
      });
      if (!checkIntegrity(local.raw, 'full')) throw new RestoreError('restore_failed');
      local.raw.pragma('wal_checkpoint(TRUNCATE)');
    } catch (error) {
      if (error instanceof DatabaseOpenError && error.code === 'migration_failed') {
        throw new RestoreError('migration_failed');
      }
      throw error;
    } finally {
      await local?.close();
    }
    for (const leftover of [`${target}-wal`, `${target}-shm`]) {
      if (existsSync(leftover)) rmSync(leftover, { force: true });
    }

    await writeProtectedKeyFile({
      file: join(dir, KEY_FILE),
      os: this.deps.os,
      allowInsecureDevKey: this.deps.allowInsecureDevKey,
      hex: newKey,
    });
  }

  /**
   * Copies the documents stored next to the backup. One that is missing or damaged there may
   * still be on this computer, whose documents are deleted once the restore has succeeded.
   * Returns how many were found nowhere.
   */
  private async stageSeparateDocuments(
    file: string,
    manifest: BackupManifest,
    documentsDir: string,
  ): Promise<number> {
    let missing = 0;
    for (const document of manifest.documents ?? []) {
      const name = documentFileName(document.id);
      const data =
        (await readIntactFile(separateDocumentPath(dirname(file), document.sha256), document)) ??
        (await readIntactFile(join(this.deps.dataDir, DOCUMENTS_DIR, name), document));
      if (data) await writeNewFile(join(documentsDir, name), data);
      else missing += 1;
    }
    return missing;
  }

  private async localBmk(keyId: string): Promise<Buffer | null> {
    if (!this.deps.current) return null;
    const row = await this.deps.current.db
      .selectFrom('recovery_key')
      .select('bmk')
      .where('key_id', '=', keyId)
      .executeTakeFirst();
    return row ? Buffer.from(row.bmk, 'hex') : null;
  }

  private async sameClinic(clinicId: string): Promise<boolean | null> {
    if (!this.deps.current) return null;
    const row = await this.deps.current.db
      .selectFrom('clinic')
      .select('clinic_id')
      .executeTakeFirst();
    return row ? row.clinic_id === clinicId : null;
  }

  private async auditCurrent(input: AuditInput): Promise<void> {
    const current = this.deps.current;
    if (!current) return;
    const now = this.now();
    await current.db.transaction().execute(async (trx) => {
      await appendAudit(
        trx,
        { deviceId: current.device.deviceId, hlc: await current.device.nextHlc(trx), now },
        input,
      );
    });
  }
}
