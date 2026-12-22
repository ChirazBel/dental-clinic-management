/**
 * Audit-log integrity check for the administrator (T2.10).
 *
 * The hash chain alone proves that no entry was modified, removed or inserted *inside* a
 * device's chain. It cannot see the newest entries being cut off, so the chain is also checked
 * against anchors: the chain heads (hash and position) recorded when each backup was made.
 *
 * Where the anchors come from, and how each source is protected:
 *
 * 1. `backup_record.anchors` in this database: always available, but stored next to the log it
 *    protects. On its own it only raises the bar.
 * 2. The `backup.created` audit entry of each backup: itself part of the hash chain, it pins
 *    the backup's id and a SHA-256 of its anchors. Records and entries must match one to one,
 *    so deleting a record, forging one, or rewriting its anchors is detected.
 * 3. The backup files on the backup destinations (external disks, other folders): their
 *    manifest holds the same anchors, encrypted and authenticated with the backup master key
 *    (AES-256-GCM, header hash and chunk index in the AAD). This is the independent copy:
 *    someone who rewrites the database on this computer does not change a disk kept elsewhere.
 *    The most recent reachable backups are read (manifest only) and must agree with (1).
 *
 * The result says whether the log is intact, and whether that was confirmed against at least
 * one backup file. Entries written after the newest backup can only be checked for internal
 * consistency until the sync server (Phase 6) holds anchors too: the viewer says so.
 *
 * Nothing secret leaves this module: results carry codes, counts, a device id, a local sequence
 * number and a date, never a hash or a key.
 */
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { AuditIntegrityProblem, AuditVerificationView } from '../../shared/ipc';
import type { Database } from '../db/schema';
import { appendAudit, verifyAuditChain, type AuditAnchor } from '../services/audit';
import type { DeviceContext } from '../services/device';
import {
  AuditHeadSchema,
  BACKUP_FILE_RE,
  canonicalJson,
  readBackupHeader,
  readBackupManifest,
  type BackupHeader,
} from './format';

export type AuditIntegrityResult = AuditVerificationView;

/** Backup files read per verification, newest first. */
export const AUDIT_ANCHOR_FILES = 3;

const AnchorListSchema = z.array(AuditHeadSchema).max(10_000);
type AnchorHead = z.infer<typeof AuditHeadSchema>;

function sortHeads(heads: readonly AnchorHead[]): AnchorHead[] {
  return [...heads].sort((a, b) =>
    a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : a.entries - b.entries,
  );
}

/** SHA-256 of a backup's anchors, written into its `backup.created` audit entry. */
export function anchorsDigest(heads: readonly AnchorHead[]): string {
  const canonical = canonicalJson(
    sortHeads(heads).map((h) => ({ deviceId: h.deviceId, entries: h.entries, hash: h.hash })),
  );
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function sameHeads(a: readonly AnchorHead[], b: readonly AnchorHead[]): boolean {
  return anchorsDigest(a) === anchorsDigest(b);
}

interface RecordRow {
  id: string;
  status: string;
  started_at: string;
  verified_at: string | null;
  key_id: string | null;
  file_name: string;
  anchors: string;
  path: string;
  removed_at: string | null;
}

/**
 * Restores recorded in this database. A restore abandons the timeline of the database it
 * replaced: backups made after the restored one by its source computer, and backups of the
 * replaced installation, legitimately hold anchors this log never had.
 */
async function restoredFrom(db: Kysely<Database>) {
  const rows = await db
    .selectFrom('audit_log')
    .select(['entity_id', 'details'])
    .where('action', '=', 'restore.completed')
    .execute();
  return rows.flatMap((row) => {
    let d: { source_device_id?: unknown; previous_device_id?: unknown };
    try {
      d = JSON.parse(row.details) as typeof d;
    } catch {
      return [];
    }
    const restoredBackup = row.entity_id;
    return [
      {
        superseded(header: BackupHeader): boolean {
          if (header.source_device_id === d.previous_device_id) return true;
          // Backup ids are UUIDv7: they sort by creation time.
          return (
            header.source_device_id === d.source_device_id &&
            restoredBackup !== null &&
            header.backup_id > restoredBackup
          );
        },
      },
    ];
  });
}

export async function verifyAuditIntegrity(
  db: Kysely<Database>,
  options: { now?: Date; maxFiles?: number } = {},
): Promise<AuditIntegrityResult> {
  const checkedAt = (options.now ?? new Date()).toISOString();
  const maxFiles = options.maxFiles ?? AUDIT_ANCHOR_FILES;
  const files = { checked: 0, confirmed: 0, unavailable: 0, damaged: 0 };
  let confirmedUpTo: string | null = null;

  const base = {
    deviceId: null,
    brokenAt: null,
    unconfirmedReason: null,
    entries: 0,
    devices: 0,
    anchors: 0,
    files,
    confirmedUpTo: null,
    checkedAt,
  } satisfies Omit<AuditIntegrityResult, 'status' | 'problem'>;
  const broken = (
    problem: AuditIntegrityProblem,
    extra: Partial<AuditIntegrityResult> = {},
  ): AuditIntegrityResult => ({ ...base, ...extra, files, status: 'broken', problem });

  // --- (1) Anchors recorded in this database -------------------------------------------------
  const records: RecordRow[] = await db
    .selectFrom('backup_record')
    .innerJoin('backup_destination', 'backup_destination.id', 'backup_record.destination_id')
    .select([
      'backup_record.id',
      'backup_record.status',
      'backup_record.started_at',
      'backup_record.verified_at',
      'backup_record.key_id',
      'backup_record.file_name',
      'backup_record.anchors',
      'backup_destination.path',
      'backup_destination.removed_at',
    ])
    .orderBy('backup_record.started_at', 'desc')
    .execute();
  const headsOf = new Map<string, AnchorHead[]>();
  for (const record of records) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(record.anchors);
    } catch {
      return broken('anchor_record_invalid');
    }
    const heads = AnchorListSchema.safeParse(parsed);
    if (!heads.success) return broken('anchor_record_invalid');
    headsOf.set(record.id, heads.data);
  }

  // --- (2) Records against their audit entries -----------------------------------------------
  const created = await db
    .selectFrom('audit_log')
    .select(['entity_id', 'details'])
    .where('action', '=', 'backup.created')
    .execute();
  const recordIds = new Set(records.map((r) => r.id));
  const createdIds = new Set<string>();
  for (const entry of created) {
    if (!entry.entity_id || !recordIds.has(entry.entity_id)) return broken('backup_record_missing');
    createdIds.add(entry.entity_id);
    let digest: unknown;
    try {
      digest = (JSON.parse(entry.details) as { anchors_sha256?: unknown }).anchors_sha256;
    } catch {
      digest = undefined;
    }
    // Entries written before PR 2c carry no digest; their records are checked against the files.
    if (typeof digest === 'string' && digest !== anchorsDigest(headsOf.get(entry.entity_id)!)) {
      return broken('anchor_record_mismatch');
    }
  }
  for (const record of records) {
    // A completed backup (verified at least once) always has its audit entry.
    if (record.verified_at !== null && !createdIds.has(record.id)) {
      return broken('backup_entry_missing');
    }
  }

  // --- (3) The independent copy: anchors inside the backup files themselves -----------------
  const extraAnchors: AnchorHead[] = [];
  let unrecordedFile = false;
  const clinic = await db.selectFrom('clinic').select('clinic_id').executeTakeFirst();
  const ownDevices = new Set(
    (await db.selectFrom('audit_log').select('device_id').distinct().execute()).map(
      (r) => r.device_id,
    ),
  );
  const restores = await restoredFrom(db);
  const recordById = new Map(records.map((r) => [r.id, r]));
  const active = records.filter((r) => r.removed_at === null);

  // (3a) The newest files actually present in the backup folders, recorded or not: a file this
  // database made whose record was deleted is found here.
  const destinations = await db
    .selectFrom('backup_destination')
    .select('path')
    .where('removed_at', 'is', null)
    .execute();
  const present: { path: string; name: string }[] = [];
  for (const d of destinations) {
    try {
      for (const name of await readdir(d.path)) {
        if (BACKUP_FILE_RE.test(name)) present.push({ path: d.path, name });
      }
    } catch {
      // An unplugged disk: counted below through its records.
    }
  }
  // Names start with the UTC creation time, so the newest sort last.
  present.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  for (const file of present.slice(0, maxFiles)) {
    files.checked += 1;
    const full = join(file.path, file.name);
    let header: Awaited<ReturnType<typeof readBackupHeader>>['header'];
    try {
      header = (await readBackupHeader(full)).header;
    } catch {
      files.damaged += 1;
      continue;
    }
    const record = recordById.get(header.backup_id);
    if (!record) {
      // Another clinic's backup, another computer's backup, or one made before a restore
      // replaced this database (its timeline was abandoned): not this log's business.
      if (!clinic || header.clinic_id !== clinic.clinic_id) continue;
      if (!ownDevices.has(header.source_device_id)) continue;
      if (restores.some((r) => r.superseded(header))) continue;
    }
    const key = await db
      .selectFrom('recovery_key')
      .select('bmk')
      .where('key_id', '=', header.key_id)
      .executeTakeFirst();
    if (!key) {
      files.damaged += 1;
      continue;
    }
    const bmk = Buffer.from(key.bmk, 'hex');
    let manifestHeads: AnchorHead[];
    try {
      manifestHeads = (await readBackupManifest(full, bmk)).manifest.audit.heads;
    } catch {
      files.damaged += 1;
      continue;
    } finally {
      bmk.fill(0);
    }
    if (!record) {
      // Made by this database, authenticated, and unknown to it: its record was removed.
      unrecordedFile = true;
      extraAnchors.push(...manifestHeads);
      continue;
    }
    if (!sameHeads(manifestHeads, headsOf.get(record.id)!)) return broken('anchor_record_mismatch');
    files.confirmed += 1;
    if (confirmedUpTo === null || record.started_at > confirmedUpTo) {
      confirmedUpTo = record.started_at;
    }
  }

  // (3b) The newest recorded backups whose file is not there (disk unplugged, file moved).
  const recentVerified = active.filter((r) => r.status === 'verified').slice(0, maxFiles);
  for (const record of recentVerified) {
    if (!present.some((f) => f.name === record.file_name && f.path === record.path)) {
      files.unavailable += 1;
    }
  }

  // --- The chain itself, against every anchor ----------------------------------------------
  const unique = new Map<string, AuditAnchor>();
  for (const heads of [...headsOf.values(), extraAnchors]) {
    for (const h of heads) unique.set(`${h.deviceId}:${h.hash}:${h.entries}`, h);
  }
  const anchors = [...unique.values()];
  const chain = await verifyAuditChain(db, anchors);
  if (!chain.valid) {
    let brokenAt: AuditIntegrityResult['brokenAt'] = null;
    if (chain.brokenAtSeq !== undefined) {
      const row = await db
        .selectFrom('audit_log')
        .select('occurred_at')
        .where('seq', '=', chain.brokenAtSeq)
        .executeTakeFirst();
      brokenAt = { seq: chain.brokenAtSeq, occurredAt: row?.occurred_at ?? null };
    }
    return broken(chain.reason, { deviceId: chain.deviceId, brokenAt, anchors: anchors.length });
  }

  if (unrecordedFile) return broken('backup_record_missing', { anchors: anchors.length });

  const confirmed = files.confirmed > 0;
  return {
    ...base,
    files,
    status: confirmed ? 'intact' : 'intact_unconfirmed',
    problem: null,
    unconfirmedReason: confirmed
      ? null
      : active.some((r) => r.status === 'verified') || present.length > 0
        ? 'files_unavailable'
        : 'no_backups',
    entries: chain.entries,
    devices: chain.heads.length,
    anchors: anchors.length,
    confirmedUpTo,
  };
}

/**
 * Records an explicit verification (never a mere viewing) in the audit log: codes and counts
 * only. Appended to this device's chain like any other entry.
 */
export async function recordAuditVerification(
  db: Kysely<Database>,
  device: DeviceContext,
  userId: string | null,
  result: AuditIntegrityResult,
  now: Date,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await appendAudit(
      trx,
      { deviceId: device.deviceId, hlc: await device.nextHlc(trx), now },
      {
        action: 'audit.verified',
        userId,
        details: {
          result: result.status,
          ...(result.problem ? { reason: result.problem } : {}),
          entries: result.entries,
          devices: result.devices,
          anchors: result.anchors,
          files_confirmed: result.files.confirmed,
          files_unavailable: result.files.unavailable,
          files_damaged: result.files.damaged,
        },
      },
    );
  });
}
