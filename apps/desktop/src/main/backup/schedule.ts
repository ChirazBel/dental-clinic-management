/**
 * Backup timing in the clinic's time zone (docs/PHASE2_PLAN.md §6.4, §17.3 decision 8):
 * the daily slot and the 7 daily / 4 weekly / 12 monthly retention of scheduled backups.
 * Pure functions: the clock is always passed in.
 */
import { CLINIC_TIME_ZONE } from '@dcm/i18n';
import { z } from 'zod';

export const ScheduleSchema = z
  .object({
    enabled: z.boolean(),
    /** Local time of day in the clinic time zone, "HH:MM" (24 h). */
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  })
  .strict();
export type BackupSchedule = z.infer<typeof ScheduleSchema>;

export const DEFAULT_SCHEDULE: BackupSchedule = { enabled: true, time: '13:00' };

/** Failed scheduled attempts are retried at most this often. */
export const RETRY_AFTER_MS = 60 * 60 * 1000;

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const FORMAT: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
};
const formatter = new Intl.DateTimeFormat('en-CA', { ...FORMAT, timeZone: CLINIC_TIME_ZONE });

export function localParts(at: Date, timeZone = CLINIC_TIME_ZONE): LocalParts & { second: number } {
  const f =
    timeZone === CLINIC_TIME_ZONE
      ? formatter
      : new Intl.DateTimeFormat('en-CA', { ...FORMAT, timeZone });
  const parts = Object.fromEntries(f.formatToParts(at).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

/** The UTC instant of a local wall-clock time in the zone (exact for zones without a DST gap). */
export function zonedTime(local: LocalParts, timeZone = CLINIC_TIME_ZONE): Date {
  const guess = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
  const p = localParts(new Date(guess), timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return new Date(guess - (asUtc - guess));
}

/** The most recent daily slot at or before `now`. */
export function lastSlot(now: Date, time: string, timeZone = CLINIC_TIME_ZONE): Date {
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  const today = localParts(now, timeZone);
  const slot = zonedTime({ ...today, hour, minute }, timeZone);
  if (slot.getTime() <= now.getTime()) return slot;
  const yesterday = localParts(new Date(slot.getTime() - 24 * 3600 * 1000), timeZone);
  return zonedTime({ ...yesterday, hour, minute }, timeZone);
}

export interface ScheduledAttempt {
  startedAt: string;
  status: 'running' | 'verified' | 'failed' | 'pruned' | 'missing';
}

/**
 * Whether a scheduled backup is due: none verified since the last slot (this also catches up a
 * slot missed while the application was closed), and no attempt within the retry interval.
 */
export function isScheduledBackupDue(
  now: Date,
  schedule: BackupSchedule,
  attempts: ScheduledAttempt[],
): boolean {
  if (!schedule.enabled) return false;
  const slot = lastSlot(now, schedule.time).getTime();
  const since = attempts.filter((a) => Date.parse(a.startedAt) >= slot);
  if (since.some((a) => a.status !== 'failed')) return false;
  const latest = Math.max(...since.map((a) => Date.parse(a.startedAt)), -Infinity);
  return now.getTime() - latest >= RETRY_AFTER_MS;
}

// --- Retention -----------------------------------------------------------------------------------

export const RETENTION = { daily: 7, weekly: 4, monthly: 12 } as const;

function isoWeekKey(p: LocalParts): string {
  const date = new Date(Date.UTC(p.year, p.month - 1, p.day));
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday); // Thursday of the ISO week
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((date.getTime() - yearStart) / 86400000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/**
 * Grandfather-father-son retention: keeps the newest backup of each of the 7 most recent days,
 * 4 most recent ISO weeks and 12 most recent months that have a backup (clinic time zone).
 * Returns the ids to delete. The newest backup is always kept.
 */
export function backupsToPrune(
  backups: { id: string; startedAt: string }[],
  timeZone = CLINIC_TIME_ZONE,
): string[] {
  const sorted = [...backups].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  const keep = new Set<string>();
  const buckets = [
    { limit: RETENTION.daily, key: (p: LocalParts) => `${p.year}-${p.month}-${p.day}` },
    { limit: RETENTION.weekly, key: isoWeekKey },
    { limit: RETENTION.monthly, key: (p: LocalParts) => `${p.year}-${p.month}` },
  ];
  for (const bucket of buckets) {
    const seen = new Set<string>();
    for (const b of sorted) {
      const k = bucket.key(localParts(new Date(b.startedAt), timeZone));
      if (seen.has(k)) continue;
      if (seen.size >= bucket.limit) break;
      seen.add(k);
      keep.add(b.id);
    }
  }
  if (sorted[0]) keep.add(sorted[0].id);
  return sorted.filter((b) => !keep.has(b.id)).map((b) => b.id);
}
