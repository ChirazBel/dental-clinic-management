/**
 * Tamper-evident audit log.
 *
 * Each entry stores the SHA-256 hash of its own content chained to the previous entry *of
 * the same device*. One chain per device is required because, once synchronisation exists,
 * entries from several computers are interleaved in every local database; each device's own
 * entries still arrive in order, so each chain stays verifiable everywhere.
 *
 * Editing, deleting or inserting an entry in the middle of a chain (for example with an
 * external SQLite tool, after obtaining the key) breaks it, which verifyAuditChain detects.
 * Database triggers additionally forbid UPDATE and DELETE on the table.
 *
 * Limitation: removing the *newest* entries of a chain leaves a valid, shorter chain. That
 * is detected only against an anchor kept outside the database (the latest hash recorded in
 * a backup manifest or on the sync server): pass anchors to verifyAuditChain.
 *
 * Audit details must never contain patient data values: only identifiers, action names
 * and the names of changed fields.
 */
import { createHash } from 'node:crypto';
import { uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from '../db/schema';

export const GENESIS_HASH = '0'.repeat(64);

export interface AuditInput {
  action: string;
  userId: string | null;
  entityType?: string | null;
  entityId?: string | null;
  details?: Record<string, string | number | boolean | null | string[]>;
}

interface HashedFields {
  id: string;
  occurred_at: string;
  hlc: string;
  device_id: string;
  user_id: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  details: string;
  prev_hash: string;
}

export function hashAuditEntry(fields: HashedFields): string {
  // Fixed field order: the hash must be reproducible on any device.
  const canonical = JSON.stringify([
    fields.id,
    fields.occurred_at,
    fields.hlc,
    fields.device_id,
    fields.user_id,
    fields.action,
    fields.entity_type,
    fields.entity_id,
    fields.details,
    fields.prev_hash,
  ]);
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export async function appendAudit(
  trx: Transaction<Database>,
  context: { deviceId: string; hlc: string; now: Date },
  input: AuditInput,
): Promise<string> {
  const previous = await trx
    .selectFrom('audit_log')
    .select('hash')
    .where('device_id', '=', context.deviceId)
    .orderBy('seq', 'desc')
    .limit(1)
    .executeTakeFirst();
  const fields: HashedFields = {
    id: uuidv7(context.now.getTime()),
    occurred_at: context.now.toISOString(),
    hlc: context.hlc,
    device_id: context.deviceId,
    user_id: input.userId,
    action: input.action,
    entity_type: input.entityType ?? null,
    entity_id: input.entityId ?? null,
    details: JSON.stringify(input.details ?? {}),
    prev_hash: previous?.hash ?? GENESIS_HASH,
  };
  const hash = hashAuditEntry(fields);
  await trx
    .insertInto('audit_log')
    .values({ ...fields, hash })
    .execute();
  return fields.id;
}

export interface AuditChainHead {
  deviceId: string;
  entries: number;
  hash: string;
}

/** The latest known hash of a device's chain, stored outside this database. */
export interface AuditAnchor {
  deviceId: string;
  hash: string;
  /**
   * Position of that hash in the device's chain (1 = first entry), when known. A backup records
   * it, so an anchor also pins how many entries preceded it.
   */
  entries?: number;
}

export type AuditVerification =
  | { valid: true; entries: number; heads: AuditChainHead[] }
  | {
      valid: false;
      deviceId: string;
      reason: 'broken_link' | 'hash_mismatch' | 'anchor_missing';
      /** Local sequence number of the first bad entry (absent for anchor_missing). */
      brokenAtSeq?: number;
    };

/** Rows read per query, so memory stays bounded however long the log grows. */
export const AUDIT_VERIFY_BATCH = 2000;

export async function verifyAuditChain(
  db: Kysely<Database>,
  anchors: AuditAnchor[] = [],
  options: { batchSize?: number } = {},
): Promise<AuditVerification> {
  const batchSize = options.batchSize ?? AUDIT_VERIFY_BATCH;
  const chains = new Map<string, { last: string; entries: number }>();
  // Only the anchors' hashes are remembered (with their position), not every hash of the log.
  const wanted = new Map<string, Map<string, number | null>>();
  for (const anchor of anchors) {
    const forDevice = wanted.get(anchor.deviceId) ?? new Map<string, number | null>();
    forDevice.set(anchor.hash, null);
    wanted.set(anchor.deviceId, forDevice);
  }
  let total = 0;
  let after = 0;
  for (;;) {
    const rows = await db
      .selectFrom('audit_log')
      .selectAll()
      .where('seq', '>', after)
      .orderBy('seq', 'asc')
      .limit(batchSize)
      .execute();
    for (const row of rows) {
      const { seq, hash, ...fields } = row;
      const chain = chains.get(fields.device_id) ?? { last: GENESIS_HASH, entries: 0 };
      if (fields.prev_hash !== chain.last) {
        return {
          valid: false,
          deviceId: fields.device_id,
          reason: 'broken_link',
          brokenAtSeq: seq,
        };
      }
      if (hashAuditEntry(fields) !== hash) {
        return {
          valid: false,
          deviceId: fields.device_id,
          reason: 'hash_mismatch',
          brokenAtSeq: seq,
        };
      }
      chain.last = hash;
      chain.entries += 1;
      chains.set(fields.device_id, chain);
      const forDevice = wanted.get(fields.device_id);
      if (forDevice?.has(hash)) forDevice.set(hash, chain.entries);
    }
    total += rows.length;
    if (rows.length < batchSize) break;
    after = rows[rows.length - 1]!.seq;
  }
  for (const anchor of anchors) {
    const position = wanted.get(anchor.deviceId)?.get(anchor.hash) ?? null;
    if (position === null || (anchor.entries !== undefined && position !== anchor.entries)) {
      return { valid: false, deviceId: anchor.deviceId, reason: 'anchor_missing' };
    }
  }
  return {
    valid: true,
    entries: total,
    heads: [...chains].map(([deviceId, c]) => ({ deviceId, entries: c.entries, hash: c.last })),
  };
}
