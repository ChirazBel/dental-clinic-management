import { describe, expect, it } from 'vitest';
import type { BackupOverview } from './backup-service';
import { backupHealth } from './health';

const NOW = new Date('2026-12-21T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();

const good: BackupOverview = {
  destinations: 1,
  availableDestinations: 1,
  missingDocuments: 0,
  lastVerifiedAt: hoursAgo(2),
  lastAttempt: { at: hoursAgo(2), status: 'verified', errorCode: null },
  lastVerifiedWithCurrentKeyAt: hoursAgo(2),
  schedule: { enabled: true, time: '13:00' },
  running: false,
};

const state = (o: Partial<BackupOverview>, recovery = true) => {
  const h = backupHealth({ ...good, ...o }, recovery, NOW);
  return `${h.state}:${h.reason}`;
};

describe('backup health', () => {
  it('follows the dashboard thresholds', () => {
    expect(state({})).toBe('ok:none');
    expect(state({}, false)).toBe('critical:recovery_not_configured');
    expect(state({ destinations: 0, availableDestinations: 0 })).toBe('critical:no_destination');
    expect(state({ lastVerifiedAt: null, lastAttempt: null })).toBe('critical:never');
    expect(state({ lastVerifiedAt: hoursAgo(25.9) })).toBe('ok:none');
    expect(state({ lastVerifiedAt: hoursAgo(26.1) })).toBe('attention:stale');
    expect(state({ lastVerifiedAt: hoursAgo(71.9) })).toBe('attention:stale');
    expect(state({ lastVerifiedAt: hoursAgo(72.1) })).toBe('critical:stale');
    expect(state({ lastAttempt: { at: hoursAgo(1), status: 'failed', errorCode: 'x' } })).toBe(
      'attention:last_failed',
    );
    expect(state({ missingDocuments: 1 })).toBe('attention:documents_missing');
    expect(state({ availableDestinations: 0 })).toBe('attention:destination_unavailable');
    expect(state({ lastVerifiedWithCurrentKeyAt: null })).toBe('attention:code_rotated');
  });
});
