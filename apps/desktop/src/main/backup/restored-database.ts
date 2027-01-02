/**
 * Turns the snapshot taken out of a backup into the database of this installation (steps 3 to 5
 * of restore-service.ts): audit chains checked against the anchors, a new key, the migrations of
 * this version, a new device identity and a last full integrity check.
 *
 * SQLite calls are synchronous and take seconds on a large register: the application runs this in
 * a worker thread (database-tasks.ts). Only the OS-protected key file is written by the caller,
 * because the protection of the operating system is not available in a worker thread.
 */
import { existsSync, renameSync, rmSync } from 'node:fs';
import { uuidv7 } from '@dcm/shared';
import {
  DatabaseOpenError,
  openDatabase,
  openEncryptedRaw,
  rekeyConnection,
  type LocalDatabase,
} from '../db/connection';
import { appendAudit, verifyAuditChain } from '../services/audit';
import { DeviceContext } from '../services/device';
import type { RestoreEntryPoint } from './restore-journal';
import { checkIntegrity, kyselyView, type AuditHead } from './snapshot';

export class RestoredDatabaseError extends Error {
  constructor(readonly code: 'audit_anchor_mismatch' | 'migration_failed' | 'restore_failed') {
    super(code);
    this.name = 'RestoredDatabaseError';
  }
}

/** Plain data only: it is copied to the worker thread. */
export interface RestoredDatabaseRequest {
  /** Snapshot extracted from the backup; renamed to `target`. */
  snapshotFile: string;
  snapshotKey: string;
  target: string;
  /** The database key of the restored installation, 64 hex digits. */
  newKey: string;
  /** State of the audit log when the backup was made, from its manifest. */
  audit: { valid: boolean; heads: AuditHead[] };
  /** Time of the restore, in milliseconds. */
  at: number;
  /** What the first entry of the new audit chain says about the restore. */
  origin: {
    backupId: string;
    sourceDeviceId: string;
    schemaVersion: string;
    entryPoint: RestoreEntryPoint;
    missingDocuments: number;
  };
}

/** Throws RestoredDatabaseError, which carries a code only. The caller removes the files. */
export async function prepareRestoredDatabase(request: RestoredDatabaseRequest): Promise<void> {
  try {
    await checkAuditAndRekey(request);
    renameSync(request.snapshotFile, request.target);
    await adoptDatabase(request);
  } catch (error) {
    if (error instanceof RestoredDatabaseError) throw error;
    throw new RestoredDatabaseError(
      error instanceof DatabaseOpenError && error.code === 'migration_failed'
        ? 'migration_failed'
        : 'restore_failed',
    );
  }
}

/**
 * Audit anchors (S16): the chains must still end exactly at the heads recorded at backup time
 * (extractBackup compared the heads), and be intact if they were intact then.
 */
async function checkAuditAndRekey(request: RestoredDatabaseRequest): Promise<void> {
  const raw = openEncryptedRaw(request.snapshotFile, request.snapshotKey);
  try {
    if (request.audit.valid) {
      const anchors = request.audit.heads.map((h) => ({ deviceId: h.deviceId, hash: h.hash }));
      const check = await verifyAuditChain(kyselyView(raw), anchors);
      if (!check.valid) throw new RestoredDatabaseError('audit_anchor_mismatch');
    }
    rekeyConnection(raw, request.newKey);
  } finally {
    raw.close();
  }
}

async function adoptDatabase({
  target,
  newKey,
  audit,
  at,
  origin,
}: RestoredDatabaseRequest): Promise<void> {
  let local: LocalDatabase | null = null;
  try {
    // Runs the bundled migrations on the restored copy (older backups, S15).
    local = await openDatabase({ file: target, keyHex: newKey });
    const previous = await local.db
      .selectFrom('local_device')
      .select('device_id')
      .executeTakeFirstOrThrow();
    await local.db
      .updateTable('local_device')
      .set({ device_id: uuidv7(at) })
      .where('singleton', '=', 1)
      .execute();
    // The HLC keeps its last timestamp (local_device.last_hlc) under the new node id.
    const device = await DeviceContext.load(local.db, () => at);
    const now = new Date(at);
    await local.db.transaction().execute(async (trx) => {
      // Sessions of the backed-up installation never carry over.
      await trx.deleteFrom('auth_session').execute();
      await trx
        .updateTable('backup_record')
        .set({ status: 'failed', error_code: 'interrupted', completed_at: now.toISOString() })
        .where('status', '=', 'running')
        .execute();
      await appendAudit(
        trx,
        { deviceId: device.deviceId, hlc: await device.nextHlc(trx), now },
        {
          action: 'restore.completed',
          userId: null,
          entityType: 'backup',
          entityId: origin.backupId,
          details: {
            previous_device_id: previous.device_id,
            source_device_id: origin.sourceDeviceId,
            entry_point: origin.entryPoint,
            backup_schema_version: origin.schemaVersion,
            audit: audit.valid ? 'valid' : 'broken_at_backup',
            missing_documents: origin.missingDocuments,
          },
        },
      );
    });
    if (!checkIntegrity(local.raw, 'full')) throw new RestoredDatabaseError('restore_failed');
    local.raw.pragma('wal_checkpoint(TRUNCATE)');
  } finally {
    await local?.close();
  }
  for (const leftover of [`${target}-wal`, `${target}-shm`]) {
    if (existsSync(leftover)) rmSync(leftover, { force: true });
  }
}
