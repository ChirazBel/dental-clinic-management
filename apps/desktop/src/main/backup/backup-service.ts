/**
 * Encrypted backups (docs/PHASE2_PLAN.md §6, §17): destinations, manual and scheduled runs,
 * verification, history and retention.
 *
 * A run takes one encrypted snapshot of the live database and writes one `.dcmbackup` file to
 * every active destination:
 *
 *   1. record the attempt (`running`);
 *   2. write `<name>.dcmbackup.partial` (never a valid name for restore) and fsync it;
 *   3. read it back completely with the backup master key, extract the snapshot, open it with its
 *      snapshot key and run integrity_check and the manifest comparisons;
 *   4. only then rename it to `<name>.dcmbackup`, fsync the folder, and mark it `verified`.
 *
 * Automatic backups (`scheduled`) keep the patient documents next to the file, once for all of
 * them (separate-documents.ts), so that a year of backups does not hold 23 copies of every X-ray.
 * Those are written, or repaired, and read back before the backup that needs them. A manual
 * backup is one complete file, which can be taken elsewhere on its own.
 *
 * Any failure deletes the partial file and records `failed` with an error code. An interrupted
 * run (crash, power cut) leaves a `running` record and possibly a `.partial` file: both are
 * cleaned up at the next start (`recoverInterrupted`). Errors and audit entries carry codes and
 * ids only: never paths' contents, keys or data values.
 */
import { randomBytes } from 'node:crypto';
import { constants, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { access, open, rename, rm, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { uuidv7 } from '@dcm/shared';
import type Sqlite from 'better-sqlite3-multiple-ciphers';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { DocumentRecovery } from '../../shared/documents';
import type { BackupVerifyResult } from '../../shared/ipc';
import type { BackupKind, BackupStatus, Database } from '../db/schema';
import {
  documentFileName,
  DocumentError,
  DOCUMENTS_DIR,
  intactFiles,
  type StoredFile,
} from '../documents/store';
import { KdfParamsSchema, WrappedKeySchema } from '../security/recovery-code';
import { appendAudit, type AuditInput } from '../services/audit';
import type { DeviceContext } from '../services/device';
import { DatabaseTaskError, inlineDatabaseTasks, type DatabaseTasks } from './database-tasks';
import { recoverDocuments } from './document-recovery';
import { documentPart, extractBackup } from './extract';
import { anchorsDigest } from './audit-integrity';
import {
  BACKUP_EXTENSION,
  BACKUP_FILE_RE,
  BackupFormatError,
  bufferSource,
  FORMAT_VERSION,
  MANIFEST_PART,
  SEPARATE_DOCUMENTS_FORMAT,
  SNAPSHOT_PART,
  writeBackupFile,
  type BackupManifest,
} from './format';
import {
  backupsToPrune,
  DEFAULT_SCHEDULE,
  isScheduledBackupDue,
  ScheduleSchema,
  type BackupSchedule,
} from './schedule';
import {
  freeSpace,
  missingSeparateDocuments,
  readIntactFile,
  removePartialSeparateDocuments,
  storeSeparateDocument,
  syncDirectory,
} from './separate-documents';
import { SnapshotError, type SnapshotInfo } from './snapshot';
import { createReadStream } from 'node:fs';

export type BackupErrorCode =
  | 'recovery_not_configured'
  | 'clinic_not_configured'
  | 'no_destination'
  | 'destination_invalid'
  | 'destination_inside_data_dir'
  | 'destination_not_writable'
  | 'destination_duplicate'
  | 'destination_unavailable'
  | 'destination_full'
  | 'busy'
  | 'not_found'
  | 'snapshot_failed'
  | 'integrity_failed'
  | 'verification_failed'
  | 'documents_missing'
  | 'backup_failed'
  | 'interrupted'
  | 'blocked'
  | 'file_not_found'
  | 'not_a_backup'
  | 'unsupported_format'
  | 'corrupt_header'
  | 'backup_not_ours';

export class BackupError extends Error {
  constructor(readonly code: BackupErrorCode) {
    super(code);
    this.name = 'BackupError';
  }
}

export interface BackupServiceDeps {
  db: Kysely<Database>;
  raw: Sqlite.Database;
  /** Key of the live database. Main process only; used solely to re-key the snapshot. */
  dbKeyHex: string;
  dataDir: string;
  device: DeviceContext;
  appVersion: string;
  now?: () => Date;
  /** Where snapshots are made and checked. The application passes its worker threads. */
  tasks?: DatabaseTasks;
  /** Folder for temporary snapshot files (default `<dataDir>/backup-work`). */
  workRoot?: string;
  /** Free bytes on the disk of a folder, null when unknown (tests replace it). */
  freeSpace?: (folder: string) => Promise<number | null>;
}

/** Kept free on the backup disk, and room for the headers of a backup file. */
const SPACE_MARGIN = 16 * 1024 * 1024;

export interface DestinationView {
  id: string;
  label: string;
  path: string;
  createdAt: string;
  available: boolean;
}

export interface BackupRecordView {
  id: string;
  destinationId: string;
  fileName: string;
  kind: BackupKind;
  startedAt: string;
  completedAt: string | null;
  status: BackupStatus;
  size: number | null;
  errorCode: string | null;
  verifiedAt: string | null;
  /** Documents that were missing or damaged on this computer, so not in the backup. */
  missingDocuments: number;
}

export interface RunResult {
  destinationId: string;
  backupId: string;
  status: 'verified' | 'failed';
  errorCode: BackupErrorCode | null;
  missingDocuments: number;
}

export interface BackupOverview {
  destinations: number;
  availableDestinations: number;
  lastVerifiedAt: string | null;
  /** Documents missing from that last verified backup. */
  missingDocuments: number;
  lastAttempt: { at: string; status: BackupStatus; errorCode: string | null } | null;
  /** Last verified backup made with the current recovery key (null if none since a rotation). */
  lastVerifiedWithCurrentKeyAt: string | null;
  schedule: BackupSchedule;
  running: boolean;
}

const PARTIAL_RE = /^dcm-backup-\d{8}T\d{6}Z-[0-9a-f]{8}\.dcmbackup\.partial$/;
const SCHEDULE_KEY = 'backup.schedule';
const WRITE_TEST_PREFIX = '.dcm-write-test-';

const samePathCase = process.platform === 'win32' || process.platform === 'darwin';

function isInside(parent: string, child: string): boolean {
  const a = samePathCase ? parent.toLowerCase() : parent;
  const b = samePathCase ? child.toLowerCase() : child;
  const rel = relative(a, b);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function fileNameFor(backupId: string, at: Date): string {
  const stamp = at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  return `dcm-backup-${stamp}-${backupId.slice(-8)}${BACKUP_EXTENSION}`;
}

function errorCodeOf(error: unknown): BackupErrorCode {
  if (error instanceof BackupError) return error.code;
  if (error instanceof SnapshotError) return error.code;
  if (error instanceof DatabaseTaskError) {
    return error.code === 'interrupted' ? 'interrupted' : 'backup_failed';
  }
  if (error instanceof BackupFormatError) return 'verification_failed';
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'destination_full';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'destination_not_writable';
  if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ENOTCONN' || code === 'EIO') {
    return 'destination_unavailable';
  }
  return 'backup_failed';
}

/** Errors of a search for lost documents, about the chosen file or this computer. */
function recoveryError(error: unknown): Error {
  if (error instanceof DocumentError) return error;
  if (error instanceof BackupFormatError) {
    switch (error.code) {
      case 'wrong_key':
        return new BackupError('backup_not_ours');
      case 'not_a_backup':
      case 'unsupported_format':
      case 'corrupt_header':
        return new BackupError(error.code);
    }
  }
  const code = (error as { code?: unknown } | null)?.code;
  return new BackupError(code === 'ENOENT' ? 'file_not_found' : 'backup_failed');
}

export class BackupService {
  private readonly db: Kysely<Database>;
  private readonly now: () => Date;
  private readonly workRoot: string;
  private readonly tasks: DatabaseTasks;
  private running: Promise<unknown> | null = null;
  /** An audit verification reading the backup folders (T2.10): no backup starts meanwhile. */
  private reading: Promise<unknown> | null = null;
  private blocked = false;

  constructor(private readonly deps: BackupServiceDeps) {
    this.db = deps.db;
    this.now = deps.now ?? (() => new Date());
    this.tasks = deps.tasks ?? inlineDatabaseTasks;
    this.workRoot = deps.workRoot ?? join(deps.dataDir, 'backup-work');
  }

  /** Refuses every further backup operation (a restore is staged; the app must restart). */
  block(): void {
    this.blocked = true;
  }

  get isRunning(): boolean {
    return this.running !== null;
  }

  /**
   * Runs `read` while no backup, re-verification or pruning can run, and refuses (`busy`) while
   * one does: the audit verification lists and reads the backup folders, which a backup changes.
   */
  async whileNoBackupRuns<T>(read: () => Promise<T>): Promise<T> {
    if (this.running || this.reading) throw new BackupError('busy');
    const task = read();
    this.reading = task;
    try {
      return await task;
    } finally {
      this.reading = null;
    }
  }

  // --- Destinations ------------------------------------------------------------------------------

  /** Checks that a folder can hold backups. Returns its canonical path. */
  async validateDestination(path: string): Promise<string> {
    if (typeof path !== 'string' || !isAbsolute(path) || path.length > 1024) {
      throw new BackupError('destination_invalid');
    }
    let real: string;
    try {
      real = realpathSync.native(resolve(path));
      if (!statSync(real).isDirectory()) throw new BackupError('destination_invalid');
    } catch (error) {
      if (error instanceof BackupError) throw error;
      throw new BackupError('destination_unavailable');
    }
    let dataReal: string;
    try {
      dataReal = realpathSync.native(this.deps.dataDir);
    } catch {
      dataReal = resolve(this.deps.dataDir);
    }
    // Inside the data folder a backup would be lost with the computer, and could be swept up by
    // a restore; the data folder inside a destination would be just as confusing.
    if (isInside(dataReal, real) || isInside(real, dataReal)) {
      throw new BackupError('destination_inside_data_dir');
    }
    const probe = join(real, `${WRITE_TEST_PREFIX}${randomBytes(6).toString('hex')}`);
    try {
      const h = await open(probe, 'wx', 0o600);
      try {
        await h.write(Buffer.from('dcm'));
        await h.sync();
      } finally {
        await h.close();
      }
    } catch (error) {
      const code = errorCodeOf(error);
      throw new BackupError(code === 'backup_failed' ? 'destination_not_writable' : code);
    } finally {
      await rm(probe, { force: true });
    }
    return real;
  }

  async addDestination(
    userId: string | null,
    input: { path: string; label?: string },
  ): Promise<DestinationView> {
    this.assertNotBlocked();
    const path = await this.validateDestination(input.path);
    const label = (input.label ?? basename(path)).trim().slice(0, 120) || path.slice(-120);
    const id = uuidv7(this.now().getTime());
    const at = this.now().toISOString();
    await this.db.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom('backup_destination')
        .select(['id', 'path'])
        .where('removed_at', 'is', null)
        .execute();
      if (
        existing.some((d) =>
          samePathCase ? d.path.toLowerCase() === path.toLowerCase() : d.path === path,
        )
      ) {
        throw new BackupError('destination_duplicate');
      }
      await trx
        .insertInto('backup_destination')
        .values({ id, label, path, created_at: at, created_by: userId, removed_at: null })
        .execute();
      await this.audit(trx, {
        action: 'backup.destination_added',
        userId,
        entityType: 'backup_destination',
        entityId: id,
      });
    });
    return { id, label, path, createdAt: at, available: true };
  }

  async removeDestination(userId: string | null, id: string): Promise<void> {
    this.assertNotBlocked();
    await this.db.transaction().execute(async (trx) => {
      const result = await trx
        .updateTable('backup_destination')
        .set({ removed_at: this.now().toISOString() })
        .where('id', '=', id)
        .where('removed_at', 'is', null)
        .executeTakeFirst();
      if (Number(result.numUpdatedRows) === 0) throw new BackupError('not_found');
      await this.audit(trx, {
        action: 'backup.destination_removed',
        userId,
        entityType: 'backup_destination',
        entityId: id,
      });
    });
  }

  async listDestinations(): Promise<DestinationView[]> {
    const rows = await this.db
      .selectFrom('backup_destination')
      .selectAll()
      .where('removed_at', 'is', null)
      .orderBy('created_at', 'asc')
      .orderBy(sql`rowid`, 'asc')
      .execute();
    return Promise.all(
      rows.map(async (r) => ({
        id: r.id,
        label: r.label,
        path: r.path,
        createdAt: r.created_at,
        available: await this.isAvailable(r.path),
      })),
    );
  }

  private async isAvailable(path: string): Promise<boolean> {
    try {
      await access(path, constants.W_OK);
      return (await stat(path)).isDirectory();
    } catch {
      return false;
    }
  }

  // --- Schedule ----------------------------------------------------------------------------------

  async getSchedule(): Promise<BackupSchedule> {
    const row = await this.db
      .selectFrom('app_setting')
      .select('value')
      .where('key', '=', SCHEDULE_KEY)
      .executeTakeFirst();
    if (!row) return DEFAULT_SCHEDULE;
    try {
      const parsed = ScheduleSchema.safeParse(JSON.parse(row.value));
      return parsed.success ? parsed.data : DEFAULT_SCHEDULE;
    } catch {
      return DEFAULT_SCHEDULE;
    }
  }

  async setSchedule(userId: string | null, input: unknown): Promise<BackupSchedule> {
    this.assertNotBlocked();
    const schedule = ScheduleSchema.parse(input);
    const at = this.now().toISOString();
    await this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('app_setting')
        .values({ key: SCHEDULE_KEY, value: JSON.stringify(schedule), updated_at: at })
        .onConflict((oc) =>
          oc.column('key').doUpdateSet({ value: JSON.stringify(schedule), updated_at: at }),
        )
        .execute();
      await this.audit(trx, {
        action: 'backup.schedule_changed',
        userId,
        details: { enabled: schedule.enabled, time: schedule.time },
      });
    });
    return schedule;
  }

  /** Called every minute and at start: runs a scheduled backup if one is due. */
  async runScheduledIfDue(): Promise<RunResult[] | null> {
    if (this.blocked || this.running || this.reading) return null;
    const schedule = await this.getSchedule();
    const attempts = await this.db
      .selectFrom('backup_record')
      .select(['started_at', 'status'])
      .where('kind', '=', 'scheduled')
      .orderBy('started_at', 'desc')
      .limit(50)
      .execute();
    const due = isScheduledBackupDue(
      this.now(),
      schedule,
      attempts.map((a) => ({ startedAt: a.started_at, status: a.status })),
    );
    if (!due || !(await this.canRun())) return null;
    return this.run({ kind: 'scheduled', userId: null });
  }

  /** A backup can run: a confirmed recovery key and at least one destination exist. */
  async canRun(): Promise<boolean> {
    const key = await this.activeKey();
    const dest = await this.db
      .selectFrom('backup_destination')
      .select('id')
      .where('removed_at', 'is', null)
      .executeTakeFirst();
    return key !== undefined && dest !== undefined;
  }

  // --- Running -----------------------------------------------------------------------------------

  /**
   * Runs one backup to every active destination (or to `destinationId` only). Resolves with one
   * result per destination; throws BackupError only when nothing could be attempted.
   */
  async run(input: {
    kind: BackupKind;
    userId: string | null;
    destinationId?: string;
  }): Promise<RunResult[]> {
    this.assertNotBlocked();
    if (this.running || this.reading) throw new BackupError('busy');
    const task = this.runExclusive(input);
    this.running = task;
    try {
      return await task;
    } finally {
      this.running = null;
    }
  }

  private async runExclusive(input: {
    kind: BackupKind;
    userId: string | null;
    destinationId?: string;
  }): Promise<RunResult[]> {
    const key = await this.activeKey();
    if (!key) throw new BackupError('recovery_not_configured');
    const clinic = await this.db.selectFrom('clinic').select('clinic_id').executeTakeFirst();
    if (!clinic) throw new BackupError('clinic_not_configured');
    let query = this.db
      .selectFrom('backup_destination')
      .selectAll()
      .where('removed_at', 'is', null);
    if (input.destinationId) query = query.where('id', '=', input.destinationId);
    const destinations = await query
      .orderBy('created_at', 'asc')
      .orderBy(sql`rowid`, 'asc')
      .execute();
    if (destinations.length === 0) {
      throw new BackupError(input.destinationId ? 'not_found' : 'no_destination');
    }

    const runDir = join(this.workRoot, randomBytes(8).toString('hex'));
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    const bmk = Buffer.from(key.bmk, 'hex');
    const results: RunResult[] = [];
    try {
      let snapshot: SnapshotInfo | null = null;
      let snapshotError: BackupErrorCode | null = null;
      try {
        snapshot = await this.tasks.snapshot(
          this.deps.raw.name,
          this.deps.dbKeyHex,
          join(runDir, 'snapshot.db'),
        );
      } catch (error) {
        snapshotError = errorCodeOf(error);
      }
      // Documents are never changed once written, and each one is complete before the database
      // refers to it: those of the snapshot can be read while the clinic keeps working. A file
      // missing or damaged here must not prevent everything else from being saved: the backup is
      // made without it, and says so.
      const documentsDir = join(this.deps.dataDir, DOCUMENTS_DIR);
      const documents: StoredFile[] = snapshot
        ? await intactFiles(documentsDir, snapshot.documents)
        : [];
      const missingDocuments = (snapshot?.documents.length ?? 0) - documents.length;
      for (const dest of destinations) {
        const startedAt = this.now();
        const backupId = uuidv7(startedAt.getTime());
        const fileName = fileNameFor(backupId, startedAt);
        await this.db
          .insertInto('backup_record')
          .values({
            id: backupId,
            destination_id: dest.id,
            file_name: fileName,
            kind: input.kind,
            started_at: startedAt.toISOString(),
            completed_at: null,
            status: 'running',
            size: null,
            sha256: null,
            error_code: null,
            schema_version: snapshot?.schemaVersion ?? 'unknown',
            key_id: key.key_id,
            anchors: JSON.stringify(snapshot?.audit.heads ?? []),
            verified_at: null,
          })
          .execute();
        const partial = join(dest.path, `${fileName}.partial`);
        try {
          if (!snapshot) throw new BackupError(snapshotError ?? 'snapshot_failed');
          if (!(await this.isAvailable(dest.path)))
            throw new BackupError('destination_unavailable');
          const separate = input.kind === 'scheduled' && documents.length > 0;
          const included = separate ? [] : documents;
          await this.prepareFolder(dest.path, documentsDir, snapshot.size, documents, separate);
          const format = separate ? SEPARATE_DOCUMENTS_FORMAT : FORMAT_VERSION;
          const manifest: BackupManifest = {
            format,
            backup_id: backupId,
            clinic_id: clinic.clinic_id,
            created_at: startedAt.toISOString(),
            schema_version: snapshot.schemaVersion,
            snapshot_key: snapshot.snapshotKey,
            parts: [
              { name: SNAPSHOT_PART, size: snapshot.size, sha256: snapshot.sha256 },
              ...included.map((d) => ({
                name: documentPart(d.id),
                size: d.size,
                sha256: d.sha256,
              })),
            ],
            ...(separate ? { documents } : {}),
            tables: snapshot.tables,
            audit: snapshot.audit,
          };
          const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
          const snapshotFile = snapshot.file;
          const written = await writeBackupFile(partial, {
            header: {
              format,
              backup_id: backupId,
              clinic_id: clinic.clinic_id,
              source_device_id: this.deps.device.deviceId,
              created_at: startedAt.toISOString(),
              app_version: this.deps.appVersion,
              schema_version: snapshot.schemaVersion,
              key_id: key.key_id,
              kdf: KdfParamsSchema.parse(JSON.parse(key.kdf)),
              wrapped_bmk: WrappedKeySchema.parse(JSON.parse(key.wrapped_bmk)),
            },
            bmk,
            parts: [
              {
                name: MANIFEST_PART,
                size: manifestBytes.length,
                read: () => bufferSource(manifestBytes),
              },
              {
                name: SNAPSHOT_PART,
                size: snapshot.size,
                read: () => createReadStream(snapshotFile) as AsyncIterable<Buffer>,
              },
              ...included.map((d) => ({
                name: documentPart(d.id),
                size: d.size,
                read: () =>
                  createReadStream(
                    join(documentsDir, documentFileName(d.id)),
                  ) as AsyncIterable<Buffer>,
              })),
            ],
          });
          manifestBytes.fill(0);
          await this.verifyFile(partial, bmk, runDir, backupId);
          const final = join(dest.path, fileName);
          await rename(partial, final);
          await syncDirectory(dest.path);
          const completedAt = this.now().toISOString();
          await this.db.transaction().execute(async (trx) => {
            await trx
              .updateTable('backup_record')
              .set({
                status: 'verified',
                completed_at: completedAt,
                verified_at: completedAt,
                size: written.size,
                sha256: written.sha256,
                missing_documents: missingDocuments,
              })
              .where('id', '=', backupId)
              .execute();
            await this.audit(trx, {
              action: 'backup.created',
              userId: input.userId,
              entityType: 'backup',
              entityId: backupId,
              details: {
                destination_id: dest.id,
                kind: input.kind,
                size: written.size,
                key_id: key.key_id,
                schema_version: snapshot.schemaVersion,
                audit_valid: snapshot.audit.valid,
                missing_documents: missingDocuments,
                separate_documents: separate ? documents.length : 0,
                // Pins this backup's anchors in the hash chain (T2.10; never shown).
                anchors_sha256: anchorsDigest(snapshot.audit.heads),
              },
            });
          });
          results.push({
            destinationId: dest.id,
            backupId,
            status: 'verified',
            errorCode: null,
            missingDocuments,
          });
          if (input.kind === 'scheduled') await this.applyRetention(dest.id, dest.path);
        } catch (error) {
          const code = errorCodeOf(error);
          await rm(partial, { force: true }).catch(() => undefined);
          await this.db.transaction().execute(async (trx) => {
            await trx
              .updateTable('backup_record')
              .set({ status: 'failed', completed_at: this.now().toISOString(), error_code: code })
              .where('id', '=', backupId)
              .execute();
            await this.audit(trx, {
              action: 'backup.failed',
              userId: input.userId,
              entityType: 'backup',
              entityId: backupId,
              details: { destination_id: dest.id, kind: input.kind, error_code: code },
            });
          });
          results.push({
            destinationId: dest.id,
            backupId,
            status: 'failed',
            errorCode: code,
            missingDocuments: 0,
          });
        }
      }
      return results;
    } finally {
      bmk.fill(0);
      rmSync(runDir, { recursive: true, force: true });
    }
  }

  /**
   * Refuses early when the disk cannot hold the backup, and puts the documents of an automatic
   * backup in the folder: those that are missing or damaged there. All are read back.
   */
  private async prepareFolder(
    folder: string,
    documentsDir: string,
    snapshotSize: number,
    documents: StoredFile[],
    separate: boolean,
  ): Promise<void> {
    const toWrite = separate ? await missingSeparateDocuments(folder, documents) : documents;
    const needed = toWrite.reduce((sum, d) => sum + d.size, snapshotSize + SPACE_MARGIN);
    const free = await (this.deps.freeSpace ?? freeSpace)(folder);
    if (free !== null && free < needed) throw new BackupError('destination_full');
    if (!separate) return;
    for (const document of toWrite) {
      const data = await readIntactFile(
        join(documentsDir, documentFileName(document.id)),
        document,
      );
      // It was intact a moment ago: the disk of this computer, or the folder, is failing.
      if (!data || !(await storeSeparateDocument(folder, document, data))) {
        throw new BackupError('verification_failed');
      }
    }
  }

  /** Reads a backup file back completely and checks the snapshot inside it. */
  private async verifyFile(
    file: string,
    bmk: Buffer,
    runDir: string,
    expectedId: string,
  ): Promise<BackupManifest> {
    const dir = join(runDir, `verify-${randomBytes(4).toString('hex')}`);
    mkdirSync(dir, { mode: 0o700 });
    try {
      const { header, manifest } = await extractBackup(file, bmk, dir, this.tasks);
      if (header.backup_id !== expectedId) throw new BackupError('verification_failed');
      return manifest;
    } catch (error) {
      if (error instanceof BackupError) throw error;
      // The check could not run: that says nothing about the file.
      if (error instanceof DatabaseTaskError) throw new BackupError(errorCodeOf(error));
      throw new BackupError('verification_failed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /**
   * Verifies an existing backup again (administrator action): the file must still be there and
   * readable with this installation's backup master key.
   */
  async verify(userId: string | null, backupId: string): Promise<BackupVerifyResult> {
    this.assertNotBlocked();
    if (this.running || this.reading) throw new BackupError('busy');
    const record = await this.db
      .selectFrom('backup_record')
      .innerJoin('backup_destination', 'backup_destination.id', 'backup_record.destination_id')
      .select([
        'backup_record.id',
        'backup_record.file_name',
        'backup_record.status',
        'backup_record.key_id',
        'backup_destination.path',
      ])
      .where('backup_record.id', '=', backupId)
      .executeTakeFirst();
    if (!record || (record.status !== 'verified' && record.status !== 'missing')) {
      throw new BackupError('not_found');
    }
    const keyRow = record.key_id
      ? await this.db
          .selectFrom('recovery_key')
          .select('bmk')
          .where('key_id', '=', record.key_id)
          .executeTakeFirst()
      : undefined;
    if (!keyRow) throw new BackupError('not_found');
    const file = join(record.path, record.file_name);
    const bmk = Buffer.from(keyRow.bmk, 'hex');
    const runDir = join(this.workRoot, randomBytes(8).toString('hex'));
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    let outcome: BackupVerifyResult;
    const task = (async (): Promise<BackupVerifyResult> => {
      try {
        await stat(file);
      } catch {
        return 'missing';
      }
      try {
        const { documents = [] } = await this.verifyFile(file, bmk, runDir, record.id);
        const missing = await missingSeparateDocuments(record.path, documents);
        return missing.length > 0 ? 'documents_missing' : 'verified';
      } catch (error) {
        // Not checked (the application quits, the worker broke): the record stays as it was.
        if (error instanceof BackupError && error.code !== 'verification_failed') throw error;
        return 'damaged';
      }
    })();
    this.running = task;
    try {
      outcome = await task;
    } finally {
      this.running = null;
      bmk.fill(0);
      rmSync(runDir, { recursive: true, force: true });
    }
    const at = this.now().toISOString();
    await this.db.transaction().execute(async (trx) => {
      await trx
        .updateTable('backup_record')
        .set(
          outcome === 'verified'
            ? { status: 'verified', verified_at: at, error_code: null }
            : outcome === 'damaged'
              ? { status: 'failed', error_code: 'damaged' }
              : // Can be verified again: the next automatic backup puts the documents back.
                { status: 'missing', error_code: outcome },
        )
        .where('id', '=', record.id)
        .execute();
      await this.audit(trx, {
        action: outcome === 'verified' ? 'backup.verified' : 'backup.verify_failed',
        userId,
        entityType: 'backup',
        entityId: record.id,
        details: { result: outcome },
      });
    });
    return outcome;
  }

  /**
   * Brings missing or damaged documents of this computer back (T3.16), from the backup folders or
   * from a chosen backup; one document, or all of them. Never while a backup runs.
   */
  recoverDocuments(
    userId: string | null,
    options: { documentId?: string; file?: string } = {},
  ): Promise<DocumentRecovery> {
    this.assertNotBlocked();
    return this.whileNoBackupRuns(async () => {
      const { documentId, file } = options;
      let query = this.db
        .selectFrom('document_file')
        .select(['document_id as id', 'stored_size as size', 'stored_sha256 as sha256']);
      if (documentId) query = query.where('document_id', '=', documentId);
      const expected = await query.execute();
      if (documentId && expected.length === 0) throw new DocumentError('document_not_found');
      const clinic = await this.db.selectFrom('clinic').select('clinic_id').executeTakeFirst();
      if (!clinic) throw new BackupError('clinic_not_configured');
      // Retired keys too: an older backup was made with the recovery code of its time.
      const keys = new Map(
        (await this.db.selectFrom('recovery_key').select(['key_id', 'bmk']).execute()).map((k) => [
          k.key_id,
          k.bmk,
        ]),
      );
      const folders = await this.db
        .selectFrom('backup_destination')
        .select('path')
        .where('removed_at', 'is', null)
        .execute();
      const result: DocumentRecovery = {
        checked: 0,
        missing: 0,
        recovered: 0,
        unavailableFolders: 0,
        unreadableBackups: 0,
      };
      try {
        await recoverDocuments(
          {
            documentsDir: join(this.deps.dataDir, DOCUMENTS_DIR),
            expected,
            source: file ? { file } : { folders: folders.map((f) => f.path) },
            clinicId: clinic.clinic_id,
            keyOf: (id) => {
              const key = keys.get(id);
              return key ? Buffer.from(key, 'hex') : null;
            },
          },
          result,
        );
      } catch (error) {
        throw recoveryError(error);
      } finally {
        // Also what was done before a failure.
        if (result.missing > 0) {
          await this.db.transaction().execute((trx) =>
            this.audit(trx, {
              action: 'backup.documents_recovered',
              userId,
              ...(documentId ? { entityType: 'document', entityId: documentId } : {}),
              details: {
                lost_documents: result.missing,
                recovered_documents: result.recovered,
              },
            }),
          );
        }
      }
      return result;
    });
  }

  /** Deletes scheduled backups beyond the retention policy. Only files this app recorded. */
  private async applyRetention(destinationId: string, path: string): Promise<void> {
    const rows = await this.db
      .selectFrom('backup_record')
      .select(['id', 'started_at', 'file_name'])
      .where('destination_id', '=', destinationId)
      .where('kind', '=', 'scheduled')
      .where('status', '=', 'verified')
      .execute();
    const prune = new Set(backupsToPrune(rows.map((r) => ({ id: r.id, startedAt: r.started_at }))));
    for (const row of rows) {
      if (!prune.has(row.id) || !BACKUP_FILE_RE.test(row.file_name)) continue;
      try {
        await rm(join(path, row.file_name), { force: true });
      } catch {
        continue; // retried at the next scheduled backup
      }
      await this.db.transaction().execute(async (trx) => {
        await trx
          .updateTable('backup_record')
          .set({ status: 'pruned' })
          .where('id', '=', row.id)
          .execute();
        await this.audit(trx, {
          action: 'backup.pruned',
          userId: null,
          entityType: 'backup',
          entityId: row.id,
          details: { destination_id: destinationId },
        });
      });
    }
  }

  /**
   * At start: attempts left `running` by a crash become `failed` (`interrupted`), their partial
   * files and any leftover work folder are deleted.
   */
  async recoverInterrupted(): Promise<number> {
    rmSync(this.workRoot, { recursive: true, force: true });
    const stale = await this.db
      .selectFrom('backup_record')
      .innerJoin('backup_destination', 'backup_destination.id', 'backup_record.destination_id')
      .select(['backup_record.id', 'backup_record.file_name', 'backup_destination.path'])
      .where('backup_record.status', '=', 'running')
      .execute();
    for (const r of stale) {
      await rm(join(r.path, `${r.file_name}.partial`), { force: true }).catch(() => undefined);
      await this.db.transaction().execute(async (trx) => {
        await trx
          .updateTable('backup_record')
          .set({
            status: 'failed',
            error_code: 'interrupted',
            completed_at: this.now().toISOString(),
          })
          .where('id', '=', r.id)
          .execute();
        await this.audit(trx, {
          action: 'backup.failed',
          userId: null,
          entityType: 'backup',
          entityId: r.id,
          details: { error_code: 'interrupted' },
        });
      });
    }
    // Partial files whose record never committed (crash between the two) are ours too.
    for (const dest of await this.listDestinations()) {
      if (!dest.available) continue;
      try {
        removePartialSeparateDocuments(dest.path);
        for (const name of readdirSync(dest.path)) {
          if (PARTIAL_RE.test(name) || name.startsWith(WRITE_TEST_PREFIX)) {
            rmSync(join(dest.path, name), { force: true });
          }
        }
      } catch {
        // unreadable destination: reported by its availability
      }
    }
    return stale.length;
  }

  // --- Views -------------------------------------------------------------------------------------

  async history(limit = 50): Promise<BackupRecordView[]> {
    const rows = await this.db
      .selectFrom('backup_record')
      .selectAll()
      .orderBy('started_at', 'desc')
      .orderBy(sql`rowid`, 'desc')
      .limit(Math.min(Math.max(limit, 1), 500))
      .execute();
    return rows.map((r) => ({
      id: r.id,
      destinationId: r.destination_id,
      fileName: r.file_name,
      kind: r.kind,
      startedAt: r.started_at,
      completedAt: r.completed_at,
      status: r.status,
      size: r.size,
      errorCode: r.error_code,
      verifiedAt: r.verified_at,
      missingDocuments: r.missing_documents,
    }));
  }

  async overview(): Promise<BackupOverview> {
    const destinations = await this.listDestinations();
    const lastVerified = await this.db
      .selectFrom('backup_record')
      .select(['completed_at', 'key_id', 'missing_documents'])
      .where('status', '=', 'verified')
      .orderBy('completed_at', 'desc')
      .executeTakeFirst();
    const last = await this.db
      .selectFrom('backup_record')
      .select(['started_at', 'status', 'error_code'])
      .where('status', '!=', 'running')
      .orderBy('started_at', 'desc')
      .executeTakeFirst();
    const key = await this.activeKey();
    const withKey = key
      ? await this.db
          .selectFrom('backup_record')
          .select('completed_at')
          .where('status', '=', 'verified')
          .where('key_id', '=', key.key_id)
          .orderBy('completed_at', 'desc')
          .executeTakeFirst()
      : undefined;
    return {
      destinations: destinations.length,
      availableDestinations: destinations.filter((d) => d.available).length,
      lastVerifiedAt: lastVerified?.completed_at ?? null,
      missingDocuments: lastVerified?.missing_documents ?? 0,
      lastAttempt: last
        ? { at: last.started_at, status: last.status, errorCode: last.error_code }
        : null,
      lastVerifiedWithCurrentKeyAt: withKey?.completed_at ?? null,
      schedule: await this.getSchedule(),
      running: this.running !== null,
    };
  }

  // --- Helpers -----------------------------------------------------------------------------------

  private assertNotBlocked(): void {
    if (this.blocked) throw new BackupError('blocked');
  }

  private activeKey() {
    return this.db
      .selectFrom('recovery_key')
      .selectAll()
      .where('retired_at', 'is', null)
      .where('acknowledged_at', 'is not', null)
      .executeTakeFirst();
  }

  private async audit(trx: Transaction<Database>, input: AuditInput): Promise<void> {
    const now = this.now();
    await appendAudit(
      trx,
      { deviceId: this.deps.device.deviceId, hlc: await this.deps.device.nextHlc(trx), now },
      input,
    );
  }
}
