import { describe, expect, it } from 'vitest';
import {
  backupsToPrune,
  isScheduledBackupDue,
  lastSlot,
  localParts,
  RETRY_AFTER_MS,
  zonedTime,
} from './schedule';

const daily = { enabled: true, time: '13:00' };

describe('backup schedule', () => {
  it('computes slots in the clinic time zone (UTC+1)', () => {
    expect(zonedTime({ year: 2026, month: 7, day: 1, hour: 13, minute: 0 }).toISOString()).toBe(
      '2026-07-01T12:00:00.000Z',
    );
    expect(lastSlot(new Date('2026-12-21T12:00:00Z'), '13:00').toISOString()).toBe(
      '2026-12-21T12:00:00.000Z',
    );
    expect(lastSlot(new Date('2026-12-21T11:59:59Z'), '13:00').toISOString()).toBe(
      '2026-12-20T12:00:00.000Z',
    );
    // Just after midnight local time (23:30 UTC the day before).
    expect(lastSlot(new Date('2026-12-31T23:30:00Z'), '00:15').toISOString()).toBe(
      '2026-12-31T23:15:00.000Z',
    );
    expect(localParts(new Date('2026-12-31T23:30:00Z'))).toMatchObject({
      year: 2027,
      month: 1,
      day: 1,
      hour: 0,
    });
  });

  it('also works in a zone with daylight saving time', () => {
    const tz = 'Europe/Paris';
    expect(lastSlot(new Date('2026-07-01T12:00:00Z'), '13:00', tz).toISOString()).toBe(
      '2026-07-01T11:00:00.000Z',
    );
    expect(lastSlot(new Date('2026-01-01T12:00:00Z'), '13:00', tz).toISOString()).toBe(
      '2026-01-01T12:00:00.000Z',
    );
  });

  it('is due once per slot, retries failures hourly and never when disabled', () => {
    const now = new Date('2026-12-21T12:30:00Z');
    expect(isScheduledBackupDue(now, daily, [])).toBe(true);
    expect(isScheduledBackupDue(now, { ...daily, enabled: false }, [])).toBe(false);
    expect(
      isScheduledBackupDue(now, daily, [{ startedAt: '2026-12-21T12:01:00Z', status: 'verified' }]),
    ).toBe(false);
    // A backup before the slot does not count for this slot.
    expect(
      isScheduledBackupDue(now, daily, [{ startedAt: '2026-12-21T11:00:00Z', status: 'verified' }]),
    ).toBe(true);
    expect(
      isScheduledBackupDue(now, daily, [{ startedAt: '2026-12-21T12:01:00Z', status: 'failed' }]),
    ).toBe(false);
    expect(
      isScheduledBackupDue(new Date(Date.parse('2026-12-21T12:01:00Z') + RETRY_AFTER_MS), daily, [
        { startedAt: '2026-12-21T12:01:00Z', status: 'failed' },
      ]),
    ).toBe(true);
    // Running (or later pruned/missing) attempts count as done.
    expect(
      isScheduledBackupDue(now, daily, [{ startedAt: '2026-12-21T12:01:00Z', status: 'running' }]),
    ).toBe(false);
  });

  it('keeps the newest of 7 days, 4 weeks and 12 months', () => {
    // One backup every day for two years, at 13:00 Tunis.
    const backups = Array.from({ length: 730 }, (_, i) => ({
      id: String(i),
      startedAt: new Date(Date.UTC(2025, 0, 1, 12) + i * 86400000).toISOString(),
    }));
    const prune = new Set(backupsToPrune(backups));
    const kept = backups.filter((b) => !prune.has(b.id)).map((b) => b.startedAt.slice(0, 10));
    // Newest is 2026-12-31 (Thursday). 7 days: 12-25..12-31. ISO weeks W53, W52 (12-27), W51
    // (12-20), W50 (12-13). Months: the last day of each month back to 2026-01.
    expect(kept.sort()).toEqual(
      [
        '2026-01-31',
        '2026-02-28',
        '2026-03-31',
        '2026-04-30',
        '2026-05-31',
        '2026-06-30',
        '2026-07-31',
        '2026-08-31',
        '2026-09-30',
        '2026-10-31',
        '2026-11-30',
        '2026-12-13',
        '2026-12-20',
        '2026-12-25',
        '2026-12-26',
        '2026-12-27',
        '2026-12-28',
        '2026-12-29',
        '2026-12-30',
        '2026-12-31',
      ].sort(),
    );
    expect(backupsToPrune([])).toEqual([]);
    expect(backupsToPrune(backups.slice(0, 1))).toEqual([]);
  });
});
