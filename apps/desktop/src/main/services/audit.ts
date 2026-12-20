/**
 * Tamper-evident audit log.
 *
 * Each entry stores the SHA-256 hash of its own content chained to the previous entry's
 * hash. Editing or deleting a past entry (for example with an external SQLite tool, after
 * obtaining the key) breaks the chain, which verifyAuditChain detects. Database triggers
 * additionally forbid UPDATE and DELETE on the table.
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

export type AuditVerification =
  { valid: true; entries: number } | { valid: false; brokenAtSeq: number };

export async function verifyAuditChain(db: Kysely<Database>): Promise<AuditVerification> {
  const rows = await db.selectFrom('audit_log').selectAll().orderBy('seq', 'asc').execute();
  let expectedPrev = GENESIS_HASH;
  for (const row of rows) {
    const { seq, hash, ...fields } = row;
    if (fields.prev_hash !== expectedPrev || hashAuditEntry(fields) !== hash) {
      return { valid: false, brokenAtSeq: seq };
    }
    expectedPrev = hash;
  }
  return { valid: true, entries: rows.length };
}
