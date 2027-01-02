/**
 * The audit actions the application writes, and what the audit viewer may show of them (T2.10).
 *
 * Shared by the main process (which filters and sanitises entries) and the renderer (which
 * labels them in fr/ar/en). A test fails when the code writes an action that is missing here,
 * and another when an action here has no label in one of the three catalogues.
 */

/** Actions with a fixed name, grouped by their prefix. */
export const AUDIT_ACTIONS = [
  'auth.login',
  'auth.login_failed',
  'auth.logout',
  'auth.locked',
  'auth.unlocked',
  'auth.unlock_failed',
  'auth.reauth_failed',
  'auth.denied',
  'auth.unlocked_by_admin',
  'backup.created',
  'backup.failed',
  'backup.verified',
  'backup.verify_failed',
  'backup.pruned',
  'backup.schedule_changed',
  'backup.destination_added',
  'backup.destination_removed',
  'backup.documents_recovered',
  'restore.staged',
  'restore.completed',
  'restore.failed',
  'restore.rolled_back',
  'recovery.code_created',
  'recovery.code_acknowledged',
  'recovery.code_rotated',
  'recovery.admin_password_reset',
  'recovery.admin_reset_failed',
  'audit.verified',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/**
 * Data changes are written as `<entity type>.<operation>` by recordChange(); the viewer labels
 * them as "<entity>: <operation>".
 */
export const AUDIT_DATA_OPERATIONS = ['create', 'update', 'delete'] as const;
export type AuditDataOperation = (typeof AUDIT_DATA_OPERATIONS)[number];

/** Filter groups offered by the viewer. `data` is every `<entity>.<operation>` action. */
export const AUDIT_ACTION_GROUPS = [
  'auth',
  'backup',
  'restore',
  'recovery',
  'audit',
  'data',
] as const;
export type AuditActionGroup = (typeof AUDIT_ACTION_GROUPS)[number];

/** The group of a fixed action, or null for a data change (or anything unknown). */
export function fixedActionGroup(action: string): Exclude<AuditActionGroup, 'data'> | null {
  if (!(AUDIT_ACTIONS as readonly string[]).includes(action)) return null;
  return action.slice(0, action.indexOf('.')) as Exclude<AuditActionGroup, 'data'>;
}

/**
 * Detail fields the viewer may show, with the shape their value must have. Anything else (a
 * field not listed, or a value of another shape) is withheld by the main process: the renderer
 * never receives the raw `details` JSON. None of these can hold a password, a hash, a key, a
 * recovery code or patient data: they are ids, codes, counts, flags and field names.
 */
export const AUDIT_DETAIL_FIELDS = {
  // Codes (fixed vocabularies written by the application).
  channel: 'channel',
  code: 'code',
  permission: 'code',
  reason: 'code',
  cause: 'code',
  error_code: 'code',
  entry_point: 'code',
  kind: 'code',
  result: 'code',
  audit: 'code',
  schema_version: 'code',
  backup_schema_version: 'code',
  // Identifiers.
  destination_id: 'id',
  restore_id: 'id',
  key_id: 'id',
  previous_device_id: 'id',
  source_device_id: 'id',
  eventId: 'id',
  // Counts and sizes.
  size: 'count',
  entries: 'count',
  devices: 'count',
  anchors: 'count',
  files_confirmed: 'count',
  files_unavailable: 'count',
  files_damaged: 'count',
  files_missing: 'count',
  folders_unreachable: 'count',
  missing_documents: 'count',
  separate_documents: 'count',
  lost_documents: 'count',
  recovered_documents: 'count',
  // Flags.
  enabled: 'flag',
  locked: 'flag',
  known_user: 'flag',
  synchronised: 'flag',
  audit_valid: 'flag',
  replaces_confirmed: 'flag',
  abandoned_pending: 'flag',
  // A local time of day (backup schedule).
  time: 'time',
  // Names of the fields a data change touched (never their values).
  fields: 'field_names',
} as const satisfies Record<string, AuditDetailKind>;

/**
 * Detail fields that are written for the application's own checks and never shown, and not
 * counted as withheld either (anchors_sha256: see main/backup/audit-integrity.ts).
 */
export const AUDIT_INTERNAL_DETAIL_FIELDS: readonly string[] = ['anchors_sha256'];

export type AuditDetailKind = 'channel' | 'code' | 'id' | 'count' | 'flag' | 'time' | 'field_names';
export type AuditDetailField = keyof typeof AUDIT_DETAIL_FIELDS;
export type AuditDetailValue = string | number | boolean | string[];
