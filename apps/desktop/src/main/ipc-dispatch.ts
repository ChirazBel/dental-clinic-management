/**
 * Electron-independent core of the IPC layer, unit-tested in ./ipc-dispatch.test.ts.
 *
 * Every call is checked in this order (docs/PHASE2_PLAN.md §3.5):
 *  1. the channel is one the application registered;
 *  2. the sender is the top-level frame of an application window on a trusted URL;
 *  3. the session state of that window allows the route (setup / anonymous / logged in /
 *     locked / password change required);
 *  4. the logged-in user holds the route's permission, and confirmed their password recently
 *     when the route requires re-authentication;
 *  5. the arguments match the channel's schema exactly (no extra arguments);
 * and only then is the handler run. Failures cross the bridge as stable codes, never as
 * messages or stack traces. Permission refusals are written to the audit log.
 */
import type { Permission } from '@dcm/shared';
import { ZodError, type z } from 'zod';
import type { IpcResult } from '../shared/ipc';
import type { DiagnosticLog } from './diagnostics';
import { errorCode } from './diagnostics';
import { isAuthorizedIpcSender, type IpcSender } from './security/navigation';
import type { SessionUser } from './services/session-manager';

export type Access =
  /** Anyone using the application window (status, workstation language). */
  | { kind: 'public' }
  /** First-run setup: only while no user account exists. */
  | { kind: 'setup' }
  /** Only while nobody is logged in on this window (login, administrator recovery). */
  | { kind: 'anonymous' }
  /** Any logged-in user. */
  | { kind: 'session'; whenLocked?: boolean; whenPasswordChangeRequired?: boolean }
  /** A logged-in user holding `permission`. */
  | {
      kind: 'permission';
      permission: Permission;
      /** Password confirmed within the last 5 minutes. */
      reauth?: boolean;
      /** Allowed before setup is complete (recovery-code steps of the wizard). */
      duringSetup?: boolean;
    };

export type DenialCode =
  | 'setup_required'
  | 'setup_complete'
  | 'already_authenticated'
  | 'not_authenticated'
  | 'session_locked'
  | 'password_change_required'
  | 'forbidden'
  | 'reauth_required';

export interface CallContext {
  /** Identifies the window (web contents) the call came from; sessions are bound to it. */
  ownerId: number;
  /** The logged-in user, for `session` and `permission` routes; null otherwise. */
  user: SessionUser | null;
}

export interface AccessGuard {
  setupState(): Promise<{ hasUsers: boolean; complete: boolean }>;
  current(ownerId: number): Promise<SessionUser | null>;
  hasSession(ownerId: number): boolean;
  /** Records a refused permission check in the audit log (ids and codes only). */
  denied(input: {
    channel: string;
    code: DenialCode;
    userId: string | null;
    permission: Permission | null;
  }): Promise<void>;
}

export interface IpcRoute<A extends unknown[], T> {
  access: Access;
  args: z.ZodType<A>;
  run: (call: CallContext, ...args: A) => Promise<T>;
}

/** Declares a route; keeps the argument types of `run` tied to its schema. */
export function route<A extends unknown[], T>(
  access: Access,
  args: z.ZodType<A>,
  run: (call: CallContext, ...args: A) => Promise<T>,
): IpcRoute<A, T> {
  return { access, args, run };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- heterogeneous route table
export type IpcRoutes = Readonly<Record<string, IpcRoute<any, unknown>>>;

type AccessDecision = { ok: true; user: SessionUser | null } | { ok: false; code: DenialCode };

export async function checkAccess(
  access: Access,
  ownerId: number,
  guard: AccessGuard,
): Promise<AccessDecision> {
  switch (access.kind) {
    case 'public':
      return { ok: true, user: null };
    case 'setup': {
      const state = await guard.setupState();
      return state.hasUsers ? { ok: false, code: 'setup_complete' } : { ok: true, user: null };
    }
    case 'anonymous':
      return guard.hasSession(ownerId)
        ? { ok: false, code: 'already_authenticated' }
        : { ok: true, user: null };
    case 'session':
    case 'permission': {
      const user = await guard.current(ownerId);
      if (!user) return { ok: false, code: 'not_authenticated' };
      const whenLocked = access.kind === 'session' && access.whenLocked === true;
      if (user.locked && !whenLocked) return { ok: false, code: 'session_locked' };
      const whenExpired = access.kind === 'session' && access.whenPasswordChangeRequired === true;
      if (user.mustChangePassword && !whenExpired && !whenLocked) {
        return { ok: false, code: 'password_change_required' };
      }
      if (access.kind === 'session') return { ok: true, user };
      if (!access.duringSetup && !(await guard.setupState()).complete) {
        return { ok: false, code: 'setup_required' };
      }
      if (!user.permissions.has(access.permission)) return { ok: false, code: 'forbidden' };
      if (access.reauth && !user.recentlyAuthenticated) {
        return { ok: false, code: 'reauth_required' };
      }
      return { ok: true, user };
    }
  }
}

export interface DispatcherOptions {
  /** Refuses a channel before anything else (e.g. once a restore is staged). */
  gate?: (channel: string) => string | null;
}

export function createIpcDispatcher(
  routes: IpcRoutes,
  log: DiagnosticLog,
  guard: AccessGuard,
  options: DispatcherOptions = {},
) {
  let rendererReady = false;
  return async function dispatch(
    channel: string,
    sender: IpcSender,
    args: unknown[],
  ): Promise<IpcResult<unknown>> {
    const target = Object.hasOwn(routes, channel) ? routes[channel] : undefined;
    if (!target) return { ok: false, error: { code: 'unknown_channel' } };
    if (!isAuthorizedIpcSender(sender)) {
      log.record('ipc_rejected', { channel, code: 'forbidden' });
      return { ok: false, error: { code: 'forbidden' } };
    }
    const gated = options.gate?.(channel) ?? null;
    if (gated) return { ok: false, error: { code: gated } };
    try {
      const decision = await checkAccess(target.access, sender.webContentsId, guard);
      if (!decision.ok) {
        if (decision.code === 'forbidden' || decision.code === 'reauth_required') {
          const user = await guard.current(sender.webContentsId);
          await guard.denied({
            channel,
            code: decision.code,
            userId: user?.userId ?? null,
            permission: target.access.kind === 'permission' ? target.access.permission : null,
          });
        }
        return { ok: false, error: { code: decision.code } };
      }
      const parsed = target.args.safeParse(args);
      if (!parsed.success) return { ok: false, error: { code: 'invalid_input' } };
      const value = await target.run(
        { ownerId: sender.webContentsId, user: decision.user },
        ...parsed.data,
      );
      if (!rendererReady) {
        rendererReady = true;
        log.record('renderer_ready');
      }
      return { ok: true, value };
    } catch (error) {
      if (error instanceof ZodError) return { ok: false, error: { code: 'invalid_input' } };
      const domain = domainError(error);
      if (domain) return { ok: false, error: domain };
      log.record('ipc_failed', { channel, code: errorCode(error) });
      return { ok: false, error: { code: 'internal' } };
    }
  };
}

/**
 * Expected business errors (AccountError, RecoveryError…) carry a stable `code` and are
 * returned as-is, with their optional `issues` (also codes, e.g. password policy failures).
 */
export class DomainError extends Error {
  constructor(
    readonly code: string,
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = 'DomainError';
  }
}

function domainError(error: unknown): { code: string; issues?: string[] } | null {
  if (
    error instanceof Error &&
    (error instanceof DomainError ||
      error.name === 'AccountError' ||
      error.name === 'RecoveryError' ||
      error.name === 'BackupError' ||
      error.name === 'RestoreError' ||
      error.name === 'PatientError' ||
      error.name === 'AppointmentError' ||
      error.name === 'AppointmentTypeError' ||
      error.name === 'ProcedureError' ||
      error.name === 'DocumentError' ||
      error.name === 'OpeningError' ||
      error.name === 'WaitingError') &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    const issues =
      'issues' in error && Array.isArray(error.issues)
        ? error.issues.filter((i): i is string => typeof i === 'string')
        : [];
    return issues.length > 0 ? { code: error.code, issues } : { code: error.code };
  }
  return null;
}
