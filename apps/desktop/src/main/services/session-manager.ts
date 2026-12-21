/**
 * Login sessions (docs/PHASE2_PLAN.md §5).
 *
 * A session lives only in the main process and is bound to the web contents of the window that
 * logged in: the renderer holds no token, so a compromised page cannot replay or steal a session.
 * Permissions are re-read from the database on every check, so a role change or a disabled
 * account takes effect on the very next call.
 *
 * Electron-free: the clock is injected and idle time is pushed in by the caller (index.ts reads
 * it from powerMonitor), which keeps every timing rule unit-testable.
 */
import { uuidv7, type Permission, type Role } from '@dcm/shared';
import type { Kysely } from 'kysely';
import type { Database, SessionEndReason } from '../db/schema';
import {
  authenticate,
  clearThrottle,
  lockedUntil,
  permissionsOf,
  recordFailure,
  storeRehash,
  verifyUserPassword,
  type LoginResult,
} from './accounts';
import { appendAudit, type AuditInput } from './audit';
import type { DeviceContext } from './device';

export const IDLE_LOCK_MS = 5 * 60_000;
export const MAX_SESSION_MS = 12 * 60 * 60_000;
export const REAUTH_WINDOW_MS = 5 * 60_000;

interface Session {
  id: string;
  userId: string;
  username: string;
  startedAt: number;
  lastAuthAt: number;
  lockedAt: number | null;
  mustChangePassword: boolean;
}

export interface SessionUser {
  sessionId: string;
  userId: string;
  roles: Role[];
  permissions: ReadonlySet<Permission>;
  locked: boolean;
  mustChangePassword: boolean;
  /** The password was confirmed within the re-authentication window. */
  recentlyAuthenticated: boolean;
}

export type UnlockResult =
  | { ok: true }
  | { ok: false; code: 'invalid_credentials' | 'not_locked' }
  | { ok: false; code: 'locked'; lockedUntil: string };

export class SessionManager {
  private readonly sessions = new Map<number, Session>();
  private readonly listeners = new Set<(ownerId: number) => void>();

  constructor(
    private readonly db: Kysely<Database>,
    private readonly device: DeviceContext,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Called on start: sessions left open by a crash are closed in the history. */
  async closeStaleSessions(): Promise<void> {
    await this.db
      .updateTable('auth_session')
      .set({ ended_at: this.clock().toISOString(), end_reason: 'app_quit' })
      .where('ended_at', 'is', null)
      .execute();
  }

  onChange(listener: (ownerId: number) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(ownerId: number): void {
    for (const l of this.listeners) l(ownerId);
  }

  private async audit(input: AuditInput): Promise<void> {
    const now = this.clock();
    await this.db.transaction().execute(async (trx) => {
      await appendAudit(
        trx,
        { deviceId: this.device.deviceId, hlc: await this.device.nextHlc(trx), now },
        input,
      );
    });
  }

  /**
   * The user of a window, after applying expiry and account status. Returns null when nobody is
   * logged in (or the session just ended).
   */
  async current(ownerId: number): Promise<SessionUser | null> {
    const s = this.sessions.get(ownerId);
    if (!s) return null;
    const now = this.clock().getTime();
    if (now - s.startedAt >= MAX_SESSION_MS) {
      await this.end(ownerId, 'expired');
      return null;
    }
    const perms = await permissionsOf(this.db, s.userId);
    if (!perms) {
      await this.end(ownerId, 'user_disabled');
      return null;
    }
    return {
      sessionId: s.id,
      userId: s.userId,
      roles: perms.roles,
      permissions: perms.permissions,
      locked: s.lockedAt !== null,
      mustChangePassword: s.mustChangePassword,
      recentlyAuthenticated: now - s.lastAuthAt < REAUTH_WINDOW_MS,
    };
  }

  hasSession(ownerId: number): boolean {
    return this.sessions.has(ownerId);
  }

  async login(ownerId: number, username: string, password: string): Promise<LoginResult> {
    if (this.sessions.has(ownerId)) await this.end(ownerId, 'switch_user');
    const now = this.clock();
    const result = await authenticate(this.db, this.device, username, password, now);
    if (!result.ok) return result;
    if (result.rehash) {
      const hash = result.rehash;
      await this.db
        .transaction()
        .execute(async (trx) =>
          storeRehash(
            { trx, device: this.device, userId: result.userId, now },
            result.userId,
            hash,
          ),
        );
    }
    await this.start(ownerId, result.userId, result.mustChangePassword);
    return result;
  }

  /** Starts a session for an already verified user (login, end of first-run setup). */
  async start(ownerId: number, userId: string, mustChangePassword: boolean): Promise<void> {
    const now = this.clock();
    const user = await this.db
      .selectFrom('user_account')
      .select('username')
      .where('id', '=', userId)
      .executeTakeFirstOrThrow();
    const id = uuidv7(now.getTime());
    await this.db
      .insertInto('auth_session')
      .values({
        id,
        user_id: userId,
        started_at: now.toISOString(),
        last_activity_at: now.toISOString(),
        locked_at: null,
        ended_at: null,
        end_reason: null,
      })
      .execute();
    this.sessions.set(ownerId, {
      id,
      userId,
      username: user.username,
      startedAt: now.getTime(),
      lastAuthAt: now.getTime(),
      lockedAt: null,
      mustChangePassword,
    });
    await this.audit({
      action: 'auth.login',
      userId,
      entityType: 'auth_session',
      entityId: id,
    });
    this.emit(ownerId);
  }

  async end(ownerId: number, reason: SessionEndReason): Promise<void> {
    const s = this.sessions.get(ownerId);
    if (!s) return;
    this.sessions.delete(ownerId);
    const now = this.clock().toISOString();
    await this.db
      .updateTable('auth_session')
      .set({ ended_at: now, end_reason: reason })
      .where('id', '=', s.id)
      .execute();
    await this.audit({
      action: 'auth.logout',
      userId: s.userId,
      entityType: 'auth_session',
      entityId: s.id,
      details: { reason },
    });
    this.emit(ownerId);
  }

  /** Ends every session of a user (account disabled, password reset by an administrator). */
  async endUserSessions(userId: string, reason: SessionEndReason, exceptOwner?: number) {
    for (const [ownerId, s] of [...this.sessions]) {
      if (s.userId === userId && ownerId !== exceptOwner) await this.end(ownerId, reason);
    }
  }

  async lock(ownerId: number, cause: 'idle' | 'manual' | 'os_lock' | 'suspend'): Promise<void> {
    const s = this.sessions.get(ownerId);
    if (!s || s.lockedAt !== null) return;
    s.lockedAt = this.clock().getTime();
    await this.db
      .updateTable('auth_session')
      .set({ locked_at: new Date(s.lockedAt).toISOString() })
      .where('id', '=', s.id)
      .execute();
    await this.audit({
      action: 'auth.locked',
      userId: s.userId,
      entityType: 'auth_session',
      entityId: s.id,
      details: { cause },
    });
    this.emit(ownerId);
  }

  async lockAll(cause: 'idle' | 'manual' | 'os_lock' | 'suspend'): Promise<void> {
    for (const ownerId of [...this.sessions.keys()]) await this.lock(ownerId, cause);
  }

  /** Only the user who was logged in can unlock; anyone else must use "switch user". */
  async unlock(ownerId: number, password: string): Promise<UnlockResult> {
    const s = this.sessions.get(ownerId);
    if (!s || s.lockedAt === null) return { ok: false, code: 'not_locked' };
    const now = this.clock();
    const until = await lockedUntil(this.db, s.username, now);
    if (until) return { ok: false, code: 'locked', lockedUntil: until };
    if (!(await verifyUserPassword(this.db, s.userId, password))) {
      const lock = await recordFailure(this.db, s.username, now);
      await this.audit({
        action: 'auth.unlock_failed',
        userId: s.userId,
        entityType: 'auth_session',
        entityId: s.id,
        details: { locked: lock !== null },
      });
      if (lock) return { ok: false, code: 'locked', lockedUntil: lock };
      return { ok: false, code: 'invalid_credentials' };
    }
    await clearThrottle(this.db, s.username);
    s.lockedAt = null;
    s.lastAuthAt = now.getTime();
    await this.db
      .updateTable('auth_session')
      .set({ locked_at: null, last_activity_at: now.toISOString() })
      .where('id', '=', s.id)
      .execute();
    await this.audit({
      action: 'auth.unlocked',
      userId: s.userId,
      entityType: 'auth_session',
      entityId: s.id,
    });
    this.emit(ownerId);
    return { ok: true };
  }

  /** Confirms the password for a sensitive action (restore, role changes, password resets…). */
  async reauthenticate(ownerId: number, password: string): Promise<UnlockResult> {
    const s = this.sessions.get(ownerId);
    if (!s || s.lockedAt !== null) return { ok: false, code: 'not_locked' };
    const now = this.clock();
    const until = await lockedUntil(this.db, s.username, now);
    if (until) return { ok: false, code: 'locked', lockedUntil: until };
    if (!(await verifyUserPassword(this.db, s.userId, password))) {
      const lock = await recordFailure(this.db, s.username, now);
      await this.audit({
        action: 'auth.reauth_failed',
        userId: s.userId,
        entityType: 'auth_session',
        entityId: s.id,
        details: { locked: lock !== null },
      });
      if (lock) {
        // Repeated wrong passwords during a session lock the screen as well.
        await this.lock(ownerId, 'manual');
        return { ok: false, code: 'locked', lockedUntil: lock };
      }
      return { ok: false, code: 'invalid_credentials' };
    }
    await clearThrottle(this.db, s.username);
    s.lastAuthAt = now.getTime();
    return { ok: true };
  }

  /** After the user changed their own password. */
  markPasswordChanged(ownerId: number): void {
    const s = this.sessions.get(ownerId);
    if (!s) return;
    s.mustChangePassword = false;
    s.lastAuthAt = this.clock().getTime();
    this.emit(ownerId);
  }

  /**
   * Periodic check (every 15 s): locks every session once the system has been idle for 5
   * minutes, and ends sessions older than 12 hours.
   */
  async tick(systemIdleMs: number): Promise<void> {
    const now = this.clock().getTime();
    for (const [ownerId, s] of [...this.sessions]) {
      if (now - s.startedAt >= MAX_SESSION_MS) await this.end(ownerId, 'expired');
      else if (systemIdleMs >= IDLE_LOCK_MS) await this.lock(ownerId, 'idle');
    }
  }

  async endAll(reason: SessionEndReason): Promise<void> {
    for (const ownerId of [...this.sessions.keys()]) await this.end(ownerId, reason);
  }
}
