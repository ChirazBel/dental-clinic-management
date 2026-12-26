/**
 * Helpers for writing synchronised rows: every create/update goes through recordChange() in the
 * caller's transaction (transactional outbox + audit), and the row's sync columns are filled from
 * the resulting event.
 */
import type { EntityType } from '@dcm/shared';
import type { Transaction } from 'kysely';
import type { Database } from '../db/schema';
import { recordChange } from './change-recorder';
import type { DeviceContext } from './device';

export interface WriteContext {
  trx: Transaction<Database>;
  device: DeviceContext;
  /** Authenticated user making the change; null only during first-run setup. */
  userId: string | null;
  now: Date;
}

export interface CreateColumns {
  version: number;
  created_at: string;
  created_by: string | null;
  updated_at: string;
  updated_by: string | null;
  origin_device_id: string;
  last_hlc: string;
  deleted_at: null;
}

export interface UpdateColumns {
  version: number;
  updated_at: string;
  updated_by: string | null;
  last_hlc: string;
}

export const PAYLOAD_SCHEMA_VERSION = 1;

/**
 * Records a create event and returns the sync columns for the new row.
 * `payload` is the business content of the row (synchronised); `changedFields` lists its field
 * names for the audit log (values are never written to the audit log).
 */
export async function syncedCreate(
  ctx: WriteContext,
  entityType: EntityType,
  entityId: string,
  payload: Record<string, unknown>,
): Promise<CreateColumns> {
  const event = await recordChange(
    ctx.trx,
    ctx.device,
    {
      entityType,
      entityId,
      operation: 'create',
      baseVersion: 0,
      schemaVersion: PAYLOAD_SCHEMA_VERSION,
      payload,
      userId: ctx.userId,
      changedFields: Object.keys(payload).sort(),
    },
    ctx.now,
  );
  const at = ctx.now.toISOString();
  return {
    version: 1,
    created_at: at,
    created_by: ctx.userId,
    updated_at: at,
    updated_by: ctx.userId,
    origin_device_id: ctx.device.deviceId,
    last_hlc: event.hlc,
    deleted_at: null,
  };
}

/** Records an update event (changed fields only) and returns the sync columns to set. */
export async function syncedUpdate(
  ctx: WriteContext,
  entityType: EntityType,
  entityId: string,
  baseVersion: number,
  changes: Record<string, unknown>,
): Promise<UpdateColumns> {
  const event = await recordChange(
    ctx.trx,
    ctx.device,
    {
      entityType,
      entityId,
      operation: 'update',
      baseVersion,
      schemaVersion: PAYLOAD_SCHEMA_VERSION,
      payload: { changes },
      userId: ctx.userId,
      changedFields: Object.keys(changes).sort(),
    },
    ctx.now,
  );
  return {
    version: baseVersion + 1,
    updated_at: ctx.now.toISOString(),
    updated_by: ctx.userId,
    last_hlc: event.hlc,
  };
}

/** Records a tombstone and returns the sync columns to set: the row itself stays. */
export async function syncedDelete(
  ctx: WriteContext,
  entityType: EntityType,
  entityId: string,
  baseVersion: number,
): Promise<UpdateColumns & { deleted_at: string }> {
  const event = await recordChange(
    ctx.trx,
    ctx.device,
    {
      entityType,
      entityId,
      operation: 'delete',
      baseVersion,
      schemaVersion: PAYLOAD_SCHEMA_VERSION,
      payload: {},
      userId: ctx.userId,
    },
    ctx.now,
  );
  const at = ctx.now.toISOString();
  return {
    version: baseVersion + 1,
    updated_at: at,
    updated_by: ctx.userId,
    last_hlc: event.hlc,
    deleted_at: at,
  };
}
