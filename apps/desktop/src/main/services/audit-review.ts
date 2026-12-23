/**
 * Read side of the audit log for the administrator's viewer (T2.10).
 *
 * The renderer never receives an audit row as stored: hashes, the previous-hash link, the HLC
 * and the raw `details` JSON stay in the main process. Each entry is rebuilt from an allow-list
 * (shared/audit-actions.ts) so that a value of an unexpected shape, or a field nobody reviewed,
 * is withheld rather than shown.
 */
import type { Kysely } from 'kysely';
import {
  AUDIT_ACTIONS,
  AUDIT_DATA_OPERATIONS,
  AUDIT_DETAIL_FIELDS,
  AUDIT_INTERNAL_DETAIL_FIELDS,
  type AuditDetailKind,
  type AuditDetailValue,
} from '../../shared/audit-actions';
import type { AuditEntryView, AuditListQuery, AuditListResult } from '../../shared/ipc';
import { zonedTime } from '../backup/schedule';
import type { Database } from '../db/schema';

export const AUDIT_PAGE_SIZE = 50;
export const AUDIT_MAX_PAGE_SIZE = 100;

const CODE_RE = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;
const CHANNEL_RE = /^[a-z][a-z0-9-]{0,40}:[a-z][a-z0-9-]{0,40}$/;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const FIELD_NAME_RE = /^[a-z_][a-z0-9_]{0,63}$/;
/** `group.verb` (e.g. auth.login, user_account.update): the shape every action written has. */
const ACTION_RE = /^[a-z][a-z0-9_]{0,40}\.[a-z][a-z0-9_]{0,40}$/;
/** A table or object name (e.g. auth_session). */
const ENTITY_TYPE_RE = /^[a-z][a-z0-9_]{0,63}$/;
/** Shown in place of an action of an unexpected shape (review finding L4). */
export const WITHHELD_ACTION = 'withheld';
const MAX_FIELD_NAMES = 64;

function allowedValue(kind: AuditDetailKind, value: unknown): AuditDetailValue | undefined {
  switch (kind) {
    case 'code':
      return typeof value === 'string' && CODE_RE.test(value) ? value : undefined;
    case 'channel':
      return typeof value === 'string' && CHANNEL_RE.test(value) ? value : undefined;
    case 'id':
      return typeof value === 'string' && ID_RE.test(value) ? value.toLowerCase() : undefined;
    case 'count':
      return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
        ? value
        : undefined;
    case 'flag':
      return typeof value === 'boolean' ? value : undefined;
    case 'time':
      return typeof value === 'string' && TIME_RE.test(value) ? value : undefined;
    case 'field_names':
      return Array.isArray(value) &&
        value.length <= MAX_FIELD_NAMES &&
        value.every((v) => typeof v === 'string' && FIELD_NAME_RE.test(v))
        ? [...(value as string[])]
        : undefined;
  }
}

/**
 * The details the viewer may show, and how many were withheld. Malformed JSON shows nothing
 * (and counts as one withheld item).
 */
export function sanitizeAuditDetails(raw: string): {
  details: Record<string, AuditDetailValue>;
  withheld: number;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { details: {}, withheld: 1 };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { details: {}, withheld: 1 };
  }
  const details: Record<string, AuditDetailValue> = {};
  let withheld = 0;
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (AUDIT_INTERNAL_DETAIL_FIELDS.includes(key)) continue;
    const kind = Object.hasOwn(AUDIT_DETAIL_FIELDS, key)
      ? AUDIT_DETAIL_FIELDS[key as keyof typeof AUDIT_DETAIL_FIELDS]
      : undefined;
    const allowed = kind ? allowedValue(kind, value) : undefined;
    if (allowed === undefined) withheld += 1;
    else details[key] = allowed;
  }
  return { details, withheld };
}

/** UTC bounds of a day range given as Africa/Tunis calendar dates (inclusive). */
export function dayRangeUtc(from: string | undefined, to: string | undefined) {
  const parse = (d: string) => {
    const [year, month, day] = d.split('-').map(Number) as [number, number, number];
    return { year, month, day };
  };
  const start = from ? zonedTime({ ...parse(from), hour: 0, minute: 0 }).toISOString() : null;
  let end: string | null = null;
  if (to) {
    const p = parse(to);
    // The next calendar day at midnight, local time (exclusive bound).
    const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
    end = zonedTime({
      year: next.getUTCFullYear(),
      month: next.getUTCMonth() + 1,
      day: next.getUTCDate(),
      hour: 0,
      minute: 0,
    }).toISOString();
  }
  return { start, end };
}

/** One page of audit entries, newest first. `query` was validated by AuditListQuerySchema. */
export async function listAuditEntries(
  db: Kysely<Database>,
  query: AuditListQuery,
): Promise<AuditListResult> {
  const limit = Math.min(query.limit ?? AUDIT_PAGE_SIZE, AUDIT_MAX_PAGE_SIZE);
  let q = db
    .selectFrom('audit_log')
    .leftJoin('user_account', 'user_account.id', 'audit_log.user_id')
    .select([
      'audit_log.seq',
      'audit_log.occurred_at',
      'audit_log.device_id',
      'audit_log.user_id',
      'audit_log.action',
      'audit_log.entity_type',
      'audit_log.entity_id',
      'audit_log.details',
      'user_account.username',
      'user_account.display_name',
    ]);
  if (query.before !== undefined) q = q.where('audit_log.seq', '<', query.before);
  const { start, end } = dayRangeUtc(query.from, query.to);
  if (start) q = q.where('audit_log.occurred_at', '>=', start);
  if (end) q = q.where('audit_log.occurred_at', '<', end);
  if (query.userId === 'system') q = q.where('audit_log.user_id', 'is', null);
  else if (query.userId) q = q.where('audit_log.user_id', '=', query.userId);
  if (query.deviceId) q = q.where('audit_log.device_id', '=', query.deviceId);
  if (query.entityType) q = q.where('audit_log.entity_type', '=', query.entityType);
  if (query.group === 'data') {
    q = q.where((eb) =>
      eb.and([
        eb('audit_log.action', 'not in', [...AUDIT_ACTIONS]),
        eb.or(AUDIT_DATA_OPERATIONS.map((op) => eb('audit_log.action', 'like', `%.${op}`))),
      ]),
    );
  } else if (query.group) {
    const group = query.group;
    q = q.where(
      'audit_log.action',
      'in',
      AUDIT_ACTIONS.filter((a) => a.startsWith(`${group}.`)),
    );
  }
  const rows = await q
    .orderBy('audit_log.seq', 'desc')
    .limit(limit + 1)
    .execute();
  const page = rows.slice(0, limit);
  const entries: AuditEntryView[] = page.map((row) => {
    const sanitized = sanitizeAuditDetails(row.details);
    let withheld = sanitized.withheld;
    // The identifying columns are checked like the details (review finding L4): the log is
    // written only by this application, but its viewer never relays a value of another shape.
    const action = ACTION_RE.test(row.action) ? row.action : (withheld++, WITHHELD_ACTION);
    const entityType =
      row.entity_type === null || ENTITY_TYPE_RE.test(row.entity_type)
        ? row.entity_type
        : (withheld++, null);
    const entityId =
      row.entity_id === null || ID_RE.test(row.entity_id)
        ? (row.entity_id?.toLowerCase() ?? null)
        : (withheld++, null);
    const details = sanitized.details;
    return {
      seq: row.seq,
      occurredAt: row.occurred_at,
      deviceId: row.device_id,
      user:
        row.user_id === null
          ? null
          : {
              id: row.user_id,
              username: row.username ?? null,
              displayName: row.display_name ?? null,
            },
      action,
      entityType,
      entityId,
      details,
      withheld,
    };
  });
  return {
    entries,
    nextBefore: rows.length > limit ? (page[page.length - 1]?.seq ?? null) : null,
  };
}

/** Users and devices that appear in the log, for the viewer's filters. */
export async function auditFilterOptions(db: Kysely<Database>) {
  const users = await db
    .selectFrom('user_account')
    .select(['id', 'username', 'display_name'])
    .orderBy('username')
    .execute();
  const devices = await db
    .selectFrom('audit_log')
    .select('device_id')
    .distinct()
    .orderBy('device_id')
    .execute();
  return {
    users: users.map((u) => ({ id: u.id, username: u.username, displayName: u.display_name })),
    devices: devices.map((d) => d.device_id),
  };
}
