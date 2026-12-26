/**
 * Local diagnostic log: a small file in the data directory that records application
 * lifecycle events (started, database opened, interface connected, failures) so that support
 * can tell what happened on a clinic computer without any telemetry leaving it.
 *
 * It can never contain patient data, keys or free text: events come from a fixed list and
 * every field value must be a short identifier (error codes, channel names, schema versions,
 * protection modes). Anything else is replaced by "redacted" before it is written.
 *
 * The packaged-app launch test (scripts/smoke-packaged.mjs) reads this file instead of relying
 * on a test-only marker printed by the application.
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

export const DIAGNOSTIC_EVENTS = [
  'app_started',
  'database_opened',
  'key_rewrapped',
  'key_rewrap_failed',
  'renderer_ready',
  'ipc_rejected',
  'ipc_failed',
  'session_check_failed',
  'password_hashing_ready',
  'password_hashing_failed',
  'backup_worker_ready',
  'backup_worker_failed',
  'startup_failed',
  'integrity_checked',
  'recovery_mode_entered',
  'restore_applied',
  'restore_rolled_back',
  'restore_finalized',
  'restore_staged',
  'backup_interrupted_cleaned',
  'backup_completed',
  'backup_failed',
  'backup_schedule_failed',
  'first_run_started',
  'first_run_key_set_aside',
  'first_run_check_failed',
  'first_run_key_verified',
  'first_run_failed',
  'launch_rejected',
  'os_protection_rejected',
] as const;
export type DiagnosticEvent = (typeof DIAGNOSTIC_EVENTS)[number];

export type DiagnosticFields = Partial<
  Record<'code' | 'channel' | 'schemaVersion' | 'keyProtection' | 'version' | 'platform', string>
>;

/** Identifiers only: letters, digits and _ . : - (max 48). No spaces, paths or values. */
const SAFE_VALUE = /^[A-Za-z0-9_.:-]{1,48}$/;
/** A long hexadecimal or base64-like run looks like key material: never written. */
const KEY_LIKE = /[0-9a-fA-F]{24,}|[A-Za-z0-9+/=]{40,}/;
/** Rotate at 1 MiB; one previous file is kept. */
export const MAX_LOG_BYTES = 1024 * 1024;

export interface DiagnosticLog {
  record(event: DiagnosticEvent, fields?: DiagnosticFields): void;
}

export function formatDiagnosticLine(
  event: DiagnosticEvent,
  fields: DiagnosticFields,
  now: Date,
): string {
  const safe: Record<string, string> = {};
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    safe[name] = SAFE_VALUE.test(value) && !KEY_LIKE.test(value) ? value : 'redacted';
  }
  return `${JSON.stringify({ t: now.toISOString(), event, ...safe })}\n`;
}

export function createDiagnosticLog(
  file: string,
  options: { mirrorToStderr?: boolean; now?: () => Date } = {},
): DiagnosticLog {
  const now = options.now ?? (() => new Date());
  return {
    record(event, fields = {}) {
      const line = formatDiagnosticLine(event, fields, now());
      if (options.mirrorToStderr) process.stderr.write(`[dcm] ${line}`);
      try {
        mkdirSync(dirname(file), { recursive: true });
        try {
          if (statSync(file).size > MAX_LOG_BYTES) renameSync(file, `${file}.1`);
        } catch {
          // No log file yet.
        }
        appendFileSync(file, line, { mode: 0o600 });
      } catch {
        // Diagnostics must never stop the application.
      }
    },
  };
}

/** Used before the data directory is known, and in tests. */
export const NULL_DIAGNOSTIC_LOG: DiagnosticLog = { record: () => undefined };

/** Extracts a stable error code (never a message) from an error. */
export function errorCode(error: unknown): string {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return error instanceof Error ? error.name : 'unknown';
}
