/**
 * TypeScript description of the local SQLite schema, used by Kysely for type-checked
 * queries. Must be kept in step with the migrations in ./migrations and with
 * docs/DATABASE_SCHEMA.md.
 *
 * Conventions:
 * - Primary keys of synchronised rows are UUIDv7 strings generated on the device.
 * - Timestamps are ISO-8601 UTC strings (`...Z`); display conversion to Africa/Tunis happens in the UI.
 * - Money columns are INTEGER millimes, suffixed `_millimes`.
 * - JSON columns are TEXT and validated with zod at the repository boundary.
 */
import type { Generated, Insertable, Selectable } from 'kysely';

export interface LocalDeviceTable {
  /** Always 1: this table holds exactly one row describing this installation. */
  singleton: number;
  device_id: string;
  created_at: string;
  /** Last hybrid-logical-clock value issued on this device, so the clock survives restarts. */
  last_hlc: string | null;
}

export interface AppSettingTable {
  key: string;
  /** JSON-encoded value. */
  value: string;
  updated_at: string;
}

export type OutboxStatus = 'pending' | 'sent' | 'failed';

export interface SyncOutboxTable {
  seq: Generated<number>;
  event_id: string;
  entity_type: string;
  entity_id: string;
  operation: 'create' | 'update' | 'delete';
  base_version: number;
  hlc: string;
  schema_version: number;
  user_id: string | null;
  /** JSON-encoded payload. */
  payload: string;
  created_at: string;
  status: Generated<OutboxStatus>;
  attempts: Generated<number>;
  next_attempt_at: string | null;
  last_error: string | null;
  acknowledged_at: string | null;
}

export type InboxStatus = 'applied' | 'conflict' | 'rejected';

export interface SyncInboxTable {
  event_id: string;
  source_device_id: string;
  entity_type: string;
  entity_id: string;
  hlc: string;
  received_at: string;
  status: InboxStatus;
  /** JSON-encoded original event, retained for audit and conflict review. */
  event: string;
  error_code: string | null;
}

export interface AuditLogTable {
  seq: Generated<number>;
  id: string;
  occurred_at: string;
  hlc: string;
  device_id: string;
  user_id: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  /** JSON object of non-sensitive metadata (identifiers, field names). Never patient data values. */
  details: string;
  prev_hash: string;
  hash: string;
}

export interface Database {
  local_device: LocalDeviceTable;
  app_setting: AppSettingTable;
  sync_outbox: SyncOutboxTable;
  sync_inbox: SyncInboxTable;
  audit_log: AuditLogTable;
}

export type OutboxRow = Selectable<SyncOutboxTable>;
export type NewAuditRow = Insertable<AuditLogTable>;
