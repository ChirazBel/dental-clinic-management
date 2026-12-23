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
 *    (AES-256-GCM, header hash and chunk index in the AAD). The newest files of every connected
 *    folder and every computer are read (manifest only) and must agree with (1).
 *
 * Sources (1) and (2) live in the same database as the log: they catch changes made without
 * recomputing hashes, but anyone able to edit the database can rewrite them consistently. Only
 * (3) is independent, and only for a disk that was not connected when the database was changed:
 * whoever controls this computer's account can also delete, damage or (with the BMK, stored in
 * the database) re-encrypt the files on connected disks. A damaged, unauthenticated or missing
 * file therefore never yields `intact`.
 *
 * Entries written after the newest backup can only be checked for internal consistency until
 * the sync server (Phase 6) holds anchors too: the viewer says so.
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

/** Backup files read per verification, newest first, in each folder for each computer. */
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

/** A file in an active backup folder whose name says it is a backup. */
interface PresentFile {
  path: string;
  name: string;
  /** null: the header could not be read. */
  header: BackupHeader | null;
  record: RecordRow | undefined;
}

export async function verifyAuditIntegrity(
  db: Kysely<Database>,
  options: { now?: Date; maxFiles?: number } = {},
): Promise<AuditIntegrityResult> {
  const checkedAt = (options.now ?? new Date()).toISOString();
  const maxFiles = options.maxFiles ?? AUDIT_ANCHOR_FILES;
  const files = { checked: 0, confirmed: 0, damaged: 0, missing: 0, ignored: 0 };
  const folders = { reachable: 0, unreachable: 0 };
  let confirmedUpTo: string | null = null;
  let newestRecordedAt: string | null = null;

  const base = {
    deviceId: null,
    brokenAt: null,
    unconfirmedReason: null,
    entries: 0,
    devices: 0,
    anchors: 0,
    attention: [],
    files,
    folders,
    confirmedUpTo: null,
    newestRecordedAt: null,
    checkedAt,
  } satisfies Omit<AuditIntegrityResult, 'status' | 'problem'>;
  const broken = (
    problem: AuditIntegrityProblem,
    extra: Partial<AuditIntegrityResult> = {},
  ): AuditIntegrityResult => ({
    ...base,
    ...extra,
    files,
    folders,
    newestRecordedAt,
    status: 'broken',
    problem,
  });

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
  const recordById = new Map(records.map((r) => [r.id, r]));
  const createdIds = new Set<string>();
  for (const entry of created) {
    const record = entry.entity_id ? recordById.get(entry.entity_id) : undefined;
    if (!record) return broken('backup_record_missing');
    createdIds.add(record.id);
    if (newestRecordedAt === null || record.started_at > newestRecordedAt) {
      newestRecordedAt = record.started_at;
    }
    let digest: unknown;
    try {
      digest = (JSON.parse(entry.details) as { anchors_sha256?: unknown }).anchors_sha256;
    } catch {
      digest = undefined;
    }
    // Entries written before PR 2c carry no digest; their records are checked against the files.
    if (typeof digest === 'string' && digest !== anchorsDigest(headsOf.get(record.id)!)) {
      return broken('anchor_record_mismatch');
    }
  }
  for (const record of records) {
    // A completed backup (verified at least once) always has its audit entry.
    if (record.verified_at !== null && !createdIds.has(record.id)) {
      return broken('backup_entry_missing');
    }
  }

  // --- (3) The independent copies: anchors inside the backup files themselves ----------------
  const extraAnchors: AnchorHead[] = [];
  let unrecordedFile = false;
  const clinic = await db.selectFrom('clinic').select('clinic_id').executeTakeFirst();
  const ownDevices = new Set(
    (await db.selectFrom('audit_log').select('device_id').distinct().execute()).map(
      (r) => r.device_id,
    ),
  );
  const restores = await restoredFrom(db);
  const recordByFile = new Map(records.map((r) => [`${r.path}\u0000${r.file_name}`, r]));

  // (3a) Every regular file named like a backup in every active folder. Its header (at most
  // 64 KiB, not authenticated on its own) says which installation and computer made it.
  const destinations = await db
    .selectFrom('backup_destination')
    .select('path')
    .where('removed_at', 'is', null)
    .execute();
  const reachable = new Set<string>();
  const present: PresentFile[] = [];
  for (const d of destinations) {
    let entries;
    try {
      entries = await readdir(d.path, { withFileTypes: true });
    } catch {
      folders.unreachable += 1; // An unplugged disk, a folder moved away.
      continue;
    }
    folders.reachable += 1;
    reachable.add(d.path);
    for (const entry of entries) {
      if (!BACKUP_FILE_RE.test(entry.name)) continue;
      // A pipe, a device or a link named like a backup is not read (it could block or point
      // anywhere): it is ignored, like any file that is not a backup.
      if (!entry.isFile()) {
        files.ignored += 1;
        continue;
      }
      const full = join(d.path, entry.name);
      let header: BackupHeader | null;
      try {
        header = (await readBackupHeader(full)).header;
      } catch {
        header = null; // Unreadable: counted as damaged if it is ours, ignored otherwise.
      }
      const record =
        (header ? recordById.get(header.backup_id) : undefined) ??
        recordByFile.get(`${d.path}\u0000${entry.name}`);
      present.push({ path: d.path, name: entry.name, header, record });
    }
  }

  // (3b) Which files belong to this installation. A file with a record is ours whatever its
  // header says. Without one, a readable header must name this clinic and one of this log's
  // computers, outside a timeline abandoned by a restore; anything else (another clinic, a
  // replaced installation, a file that is not a backup) is ignored and takes no place.
  const ours = (file: PresentFile): boolean => {
    if (file.record) return true;
    if (!file.header || !clinic || file.header.clinic_id !== clinic.clinic_id) return false;
    if (!ownDevices.has(file.header.source_device_id)) return false;
    return !restores.some((r) => r.superseded(file.header!));
  };
  const groups = new Map<string, PresentFile[]>();
  for (const file of present) {
    if (!ours(file)) {
      files.ignored += 1;
      continue;
    }
    // Newest files per folder and per computer: a disk that comes back from the safe is read
    // even if another folder holds newer backups.
    const device = file.header?.source_device_id ?? 'unknown';
    const key = `${file.path}\u0000${device}`;
    groups.set(key, [...(groups.get(key) ?? []), file]);
  }

  // (3c) Read the selected files: header and manifest are authenticated with the BMK.
  for (const group of groups.values()) {
    // Names start with the UTC creation time, so the newest sort last.
    group.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
    for (const file of group.slice(0, maxFiles)) {
      files.checked += 1;
      const { header, record } = file;
      // An unreadable header, or a file that is not the backup its record names (an older
      // file renamed to a newer one's name): present but not confirmable.
      if (
        !header ||
        (record && (record.id !== header.backup_id || record.file_name !== file.name))
      ) {
        files.damaged += 1;
        continue;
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
        manifestHeads = (await readBackupManifest(join(file.path, file.name), bmk)).manifest.audit
          .heads;
      } catch {
        files.damaged += 1;
        continue;
      } finally {
        bmk.fill(0);
      }
      if (!record) {
        // Made by this installation, authenticated, and unknown to it: its record was removed.
        unrecordedFile = true;
        extraAnchors.push(...manifestHeads);
        continue;
      }
      if (!sameHeads(manifestHeads, headsOf.get(record.id)!)) {
        return broken('anchor_record_mismatch');
      }
      files.confirmed += 1;
      if (confirmedUpTo === null || record.started_at > confirmedUpTo) {
        confirmedUpTo = record.started_at;
      }
    }
  }

  // (3d) The newest recorded backups of each connected folder must still be there; those of a
  // folder that cannot be read now are not counted (the disk is away).
  const byFolder = new Map<string, RecordRow[]>();
  for (const r of records) {
    if (r.removed_at !== null || r.status !== 'verified' || !reachable.has(r.path)) continue;
    byFolder.set(r.path, [...(byFolder.get(r.path) ?? []), r]);
  }
  for (const list of byFolder.values()) {
    for (const record of list.slice(0, maxFiles)) {
      if (!present.some((f) => f.path === record.path && f.name === record.file_name)) {
        files.missing += 1;
      }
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

  const counts = {
    entries: chain.entries,
    devices: chain.heads.length,
    anchors: anchors.length,
    confirmedUpTo,
    newestRecordedAt,
  };
  // A damaged, unauthenticated or missing file is never reported as intact.
  const attention: AuditIntegrityResult['attention'] = [
    ...(files.damaged > 0 ? (['damaged_files'] as const) : []),
    ...(files.missing > 0 ? (['missing_files'] as const) : []),
  ];
  if (attention.length > 0) {
    return { ...base, ...counts, files, folders, status: 'attention', problem: null, attention };
  }
  const confirmed = files.confirmed > 0;
  return {
    ...base,
    ...counts,
    files,
    folders,
    status: confirmed ? 'intact' : 'intact_unconfirmed',
    problem: null,
    unconfirmedReason: confirmed
      ? null
      : records.some((r) => r.removed_at === null && r.status === 'verified') || groups.size > 0
        ? 'files_unavailable'
        : 'no_backups',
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
          ...(result.problem
            ? { reason: result.problem }
            : result.attention[0]
              ? { reason: result.attention[0] }
              : {}),
          entries: result.entries,
          devices: result.devices,
          anchors: result.anchors,
          files_confirmed: result.files.confirmed,
          files_damaged: result.files.damaged,
          files_missing: result.files.missing,
          folders_unreachable: result.folders.unreachable,
        },
      },
    );
  });
}
