/**
 * Single entry point for recording a change to synchronised data.
 *
 * Every repository that modifies a synchronised table calls recordChange inside the same
 * transaction as the modification. This guarantees the transactional-outbox property: a
 * change is committed if and only if its sync event and audit entry are committed too.
 */
import {
  SYNC_PROTOCOL_VERSION,
  SyncEventSchema,
  uuidv7,
  type EntityType,
  type SyncEvent,
  type SyncOperation,
} from '@dcm/shared';
import type { Transaction } from 'kysely';
import type { Database } from '../db/schema';
import { appendAudit } from './audit';
import type { DeviceContext } from './device';

export interface ChangeInput {
  entityType: EntityType;
  entityId: string;
  operation: SyncOperation;
  baseVersion: number;
  schemaVersion: number;
  payload: Record<string, unknown>;
  userId: string | null;
  /** Names of the fields changed, recorded in the audit log (values are never logged). */
  changedFields?: string[];
}

export async function recordChange(
  trx: Transaction<Database>,
  device: DeviceContext,
  input: ChangeInput,
  now: Date = new Date(),
): Promise<SyncEvent> {
  const hlc = await device.nextHlc(trx);
  const event = SyncEventSchema.parse({
    protocolVersion: SYNC_PROTOCOL_VERSION,
    eventId: uuidv7(now.getTime()),
    deviceId: device.deviceId,
    userId: input.userId,
    entityType: input.entityType,
    entityId: input.entityId,
    operation: input.operation,
    baseVersion: input.baseVersion,
    hlc,
    schemaVersion: input.schemaVersion,
    payload: input.payload,
  });

  await trx
    .insertInto('sync_outbox')
    .values({
      event_id: event.eventId,
      entity_type: event.entityType,
      entity_id: event.entityId,
      operation: event.operation,
      base_version: event.baseVersion,
      hlc: event.hlc,
      schema_version: event.schemaVersion,
      user_id: event.userId,
      payload: JSON.stringify(event.payload),
      created_at: now.toISOString(),
      next_attempt_at: null,
      last_error: null,
      acknowledged_at: null,
    })
    .execute();

  await appendAudit(
    trx,
    { deviceId: device.deviceId, hlc, now },
    {
      action: `${event.entityType}.${event.operation}`,
      userId: input.userId,
      entityType: event.entityType,
      entityId: event.entityId,
      details: { eventId: event.eventId, fields: input.changedFields ?? [] },
    },
  );

  return event;
}
