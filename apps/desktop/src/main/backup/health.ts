/**
 * Dashboard state of backups (docs/PHASE2_PLAN.md §9a, §17.3). Pure: tested on its own.
 *
 * - critical: no confirmed recovery code, no destination, never backed up, or the last
 *   verified backup is more than 72 hours old;
 * - attention: last verified backup 26–72 hours old, the last attempt failed (an older
 *   verified backup exists), a destination is unreachable, the recovery code was rotated and no
 *   backup was made with the new code yet, or documents were missing or damaged on this computer
 *   when the last backup was made;
 * - ok otherwise.
 */
import type { BackupHealth } from '../../shared/ipc';
import type { BackupOverview } from './backup-service';

const HOUR = 3600_000;
export const OK_WITHIN_MS = 26 * HOUR;
export const CRITICAL_AFTER_MS = 72 * HOUR;

export function backupHealth(
  overview: BackupOverview,
  recoveryConfigured: boolean,
  now: Date,
): BackupHealth {
  const base = {
    available: true as const,
    configured: overview.destinations > 0,
    lastSuccessAt: overview.lastVerifiedAt,
    destinations: overview.destinations,
    availableDestinations: overview.availableDestinations,
    schedule: overview.schedule,
  };
  const age = overview.lastVerifiedAt ? now.getTime() - Date.parse(overview.lastVerifiedAt) : null;
  const critical = (reason: BackupHealth['reason']): BackupHealth => ({
    ...base,
    state: 'critical',
    reason,
  });
  const attention = (reason: BackupHealth['reason']): BackupHealth => ({
    ...base,
    state: 'attention',
    reason,
  });
  if (!recoveryConfigured) return critical('recovery_not_configured');
  if (overview.destinations === 0) return critical('no_destination');
  if (age === null) return critical('never');
  if (age > CRITICAL_AFTER_MS) return critical('stale');
  if (age > OK_WITHIN_MS) return attention('stale');
  if (overview.lastAttempt && overview.lastAttempt.status === 'failed') {
    return attention('last_failed');
  }
  if (overview.availableDestinations < overview.destinations) {
    return attention('destination_unavailable');
  }
  if (overview.lastVerifiedWithCurrentKeyAt === null) return attention('code_rotated');
  // Last: it may stay for good, and must not hide a problem that can be solved.
  if (overview.missingDocuments > 0) return attention('documents_missing');
  return { ...base, state: 'ok', reason: 'none' };
}
