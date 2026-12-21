/**
 * User accounts, roles, role options and login (docs/PHASE2_PLAN.md §3–5).
 *
 * Invariants enforced here and tested:
 * - at least one active administrator always exists;
 * - nobody can remove their own administrator role or disable themselves;
 * - accounts are never deleted, only disabled;
 * - password hashes never leave this module (UserSummary has no hash field).
 */
import {
  effectivePermissions,
  isAllowedRoleOption,
  uuidv7,
  type EnabledRoleOption,
  type Permission,
  type Role,
} from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import type { Database, UserStatus } from '../db/schema';
import {
  burnVerification,
  checkPasswordPolicy,
  hashPassword,
  needsRehash,
  verifyPassword,
  type PasswordIssue,
} from '../security/passwords';
import { appendAudit } from './audit';
import { syncedCreate, syncedUpdate, type WriteContext } from './synced-write';

export type AccountErrorCode =
  | 'invalid_username'
  | 'username_taken'
  | 'password_policy'
  | 'invalid_credentials'
  | 'user_not_found'
  | 'last_administrator'
  | 'cannot_change_own_admin_role'
  | 'cannot_disable_self'
  | 'role_option_not_allowed'
  | 'no_roles';

export class AccountError extends Error {
  constructor(
    readonly code: AccountErrorCode,
    readonly issues: PasswordIssue[] = [],
  ) {
    super(code);
    this.name = 'AccountError';
  }
}

const USERNAME_RE = /^[a-z0-9._-]{3,32}$/;

/** Lower-case, compatibility-normalised username; Latin letters, digits and . _ - only. */
export function normalizeUsername(input: string): string {
  return input.normalize('NFKC').trim().toLowerCase();
}

export function isValidUsername(username: string): boolean {
  return USERNAME_RE.test(username);
}

export interface UserSummary {
  id: string;
  username: string;
  displayName: string;
  status: UserStatus;
  roles: Role[];
  mustChangePassword: boolean;
  lockedUntil: string | null;
}

async function clinicNames(db: Kysely<Database> | Transaction<Database>): Promise<string[]> {
  const row = await db
    .selectFrom('clinic_profile')
    .select(['name_fr', 'name_ar'])
    .executeTakeFirst();
  return [row?.name_fr, row?.name_ar].filter((n): n is string => Boolean(n));
}

async function assertPasswordPolicy(
  db: Kysely<Database> | Transaction<Database>,
  password: string,
  username: string,
): Promise<void> {
  const issues = checkPasswordPolicy(password, { username, clinicNames: await clinicNames(db) });
  if (issues.length > 0) throw new AccountError('password_policy', issues);
}

export async function activeRoles(
  db: Kysely<Database> | Transaction<Database>,
  userId: string,
): Promise<Role[]> {
  const rows = await db
    .selectFrom('user_role')
    .select('role_code')
    .where('user_id', '=', userId)
    .where('deleted_at', 'is', null)
    .execute();
  return rows.map((r) => r.role_code).sort();
}

export async function enabledRoleOptions(
  db: Kysely<Database> | Transaction<Database>,
): Promise<EnabledRoleOption[]> {
  const rows = await db
    .selectFrom('role_option')
    .select(['role_code', 'permission'])
    .where('enabled', '=', 1)
    .where('deleted_at', 'is', null)
    .execute();
  return rows
    .filter((r) => isAllowedRoleOption(r.role_code, r.permission))
    .map((r) => ({ role: r.role_code, permission: r.permission as Permission }));
}

/** Current permissions of an active user; empty for disabled or unknown users. */
export async function permissionsOf(
  db: Kysely<Database>,
  userId: string,
): Promise<{ roles: Role[]; permissions: ReadonlySet<Permission> } | null> {
  const user = await db
    .selectFrom('user_account')
    .select('status')
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!user || user.status !== 'active') return null;
  const roles = await activeRoles(db, userId);
  return { roles, permissions: effectivePermissions(roles, await enabledRoleOptions(db)) };
}

export async function countUsers(db: Kysely<Database> | Transaction<Database>): Promise<number> {
  const row = await db
    .selectFrom('user_account')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

async function activeAdministratorIds(trx: Transaction<Database>): Promise<string[]> {
  const rows = await trx
    .selectFrom('user_role')
    .innerJoin('user_account', 'user_account.id', 'user_role.user_id')
    .select('user_account.id')
    .where('user_role.role_code', '=', 'administrator')
    .where('user_role.deleted_at', 'is', null)
    .where('user_account.status', '=', 'active')
    .execute();
  return rows.map((r) => r.id);
}

export interface NewUserInput {
  username: string;
  displayName: string;
  password: string;
  roles: Role[];
  mustChangePassword: boolean;
}

export async function createUser(ctx: WriteContext, input: NewUserInput): Promise<string> {
  const username = normalizeUsername(input.username);
  if (!isValidUsername(username)) throw new AccountError('invalid_username');
  if (input.roles.length === 0) throw new AccountError('no_roles');
  const existing = await ctx.trx
    .selectFrom('user_account')
    .select('id')
    .where('username', '=', username)
    .executeTakeFirst();
  if (existing) throw new AccountError('username_taken');
  await assertPasswordPolicy(ctx.trx, input.password, username);

  const id = uuidv7(ctx.now.getTime());
  const at = ctx.now.toISOString();
  const account = {
    username,
    display_name: input.displayName.trim(),
    status: 'active' as const,
    must_change_password: input.mustChangePassword ? 1 : 0,
    password_changed_at: at,
  };
  const meta = await syncedCreate(ctx, 'user_account', id, account);
  await ctx.trx
    .insertInto('user_account')
    .values({ id, ...account, ...meta })
    .execute();

  const passwordHash = await hashPassword(input.password);
  const credMeta = await syncedCreate(ctx, 'user_credential', id, { password_hash: passwordHash });
  await ctx.trx
    .insertInto('user_credential')
    .values({ user_id: id, password_hash: passwordHash, ...credMeta })
    .execute();

  for (const role of [...new Set(input.roles)]) await grantRole(ctx, id, role);
  return id;
}

async function grantRole(ctx: WriteContext, userId: string, role: Role): Promise<void> {
  const id = uuidv7(ctx.now.getTime());
  const values = {
    user_id: userId,
    role_code: role,
    granted_by: ctx.userId,
    granted_at: ctx.now.toISOString(),
  };
  const meta = await syncedCreate(ctx, 'user_role', id, values);
  await ctx.trx
    .insertInto('user_role')
    .values({ id, ...values, ...meta })
    .execute();
}

/** Replaces a user's roles. `actorId` is the administrator making the change. */
export async function setRoles(
  ctx: WriteContext,
  userId: string,
  roles: Role[],
  actorId: string,
): Promise<void> {
  if (roles.length === 0) throw new AccountError('no_roles');
  const user = await ctx.trx
    .selectFrom('user_account')
    .select(['id', 'status'])
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!user) throw new AccountError('user_not_found');
  const current = await ctx.trx
    .selectFrom('user_role')
    .select(['id', 'role_code', 'version'])
    .where('user_id', '=', userId)
    .where('deleted_at', 'is', null)
    .execute();
  const wanted = new Set(roles);
  const removingAdmin =
    current.some((r) => r.role_code === 'administrator') && !wanted.has('administrator');
  if (removingAdmin) {
    if (userId === actorId) throw new AccountError('cannot_change_own_admin_role');
    const admins = await activeAdministratorIds(ctx.trx);
    if (user.status === 'active' && admins.length <= 1)
      throw new AccountError('last_administrator');
  }
  for (const row of current) {
    if (!wanted.has(row.role_code)) {
      const meta = await syncedUpdate(ctx, 'user_role', row.id, row.version, {
        deleted_at: ctx.now.toISOString(),
      });
      await ctx.trx
        .updateTable('user_role')
        .set({ ...meta, deleted_at: ctx.now.toISOString() })
        .where('id', '=', row.id)
        .execute();
    }
  }
  const have = new Set(current.map((r) => r.role_code));
  for (const role of wanted) if (!have.has(role)) await grantRole(ctx, userId, role);
}

async function updateAccount(
  ctx: WriteContext,
  userId: string,
  changes: Partial<{
    status: UserStatus;
    must_change_password: number;
    password_changed_at: string;
    display_name: string;
  }>,
): Promise<void> {
  const row = await ctx.trx
    .selectFrom('user_account')
    .select('version')
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!row) throw new AccountError('user_not_found');
  const meta = await syncedUpdate(ctx, 'user_account', userId, row.version, changes);
  await ctx.trx
    .updateTable('user_account')
    .set({ ...changes, ...meta })
    .where('id', '=', userId)
    .execute();
}

export async function setStatus(
  ctx: WriteContext,
  userId: string,
  status: UserStatus,
  actorId: string,
): Promise<void> {
  if (status === 'disabled') {
    if (userId === actorId) throw new AccountError('cannot_disable_self');
    const admins = await activeAdministratorIds(ctx.trx);
    if (admins.length === 1 && admins[0] === userId) throw new AccountError('last_administrator');
  }
  await updateAccount(ctx, userId, { status });
}

export async function updateDisplayName(
  ctx: WriteContext,
  userId: string,
  displayName: string,
): Promise<void> {
  await updateAccount(ctx, userId, { display_name: displayName.trim() });
}

async function setPassword(
  ctx: WriteContext,
  userId: string,
  password: string,
  mustChange: boolean,
): Promise<void> {
  const user = await ctx.trx
    .selectFrom('user_account')
    .select('username')
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!user) throw new AccountError('user_not_found');
  await assertPasswordPolicy(ctx.trx, password, user.username);
  const hash = await hashPassword(password);
  const cred = await ctx.trx
    .selectFrom('user_credential')
    .select('version')
    .where('user_id', '=', userId)
    .executeTakeFirstOrThrow();
  const meta = await syncedUpdate(ctx, 'user_credential', userId, cred.version, {
    password_hash: hash,
  });
  await ctx.trx
    .updateTable('user_credential')
    .set({ password_hash: hash, ...meta })
    .where('user_id', '=', userId)
    .execute();
  await updateAccount(ctx, userId, {
    must_change_password: mustChange ? 1 : 0,
    password_changed_at: ctx.now.toISOString(),
  });
  await clearThrottle(ctx.trx, user.username);
}

/** An administrator sets a temporary password; the user must change it at next login. */
export async function resetPassword(
  ctx: WriteContext,
  userId: string,
  temporaryPassword: string,
): Promise<void> {
  await setPassword(ctx, userId, temporaryPassword, true);
}

/** Used by administrator recovery with the recovery code: the new password is final. */
export async function setPasswordByRecovery(
  ctx: WriteContext,
  userId: string,
  newPassword: string,
): Promise<void> {
  await setPassword(ctx, userId, newPassword, false);
}

export async function changeOwnPassword(
  ctx: WriteContext,
  userId: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  const cred = await ctx.trx
    .selectFrom('user_credential')
    .select('password_hash')
    .where('user_id', '=', userId)
    .executeTakeFirst();
  if (!cred || !(await verifyPassword(cred.password_hash, currentPassword))) {
    throw new AccountError('invalid_credentials');
  }
  await setPassword(ctx, userId, newPassword, false);
}

export async function listUsers(db: Kysely<Database>, at: Date): Promise<UserSummary[]> {
  const users = await db
    .selectFrom('user_account')
    .select(['id', 'username', 'display_name', 'status', 'must_change_password'])
    .orderBy('display_name')
    .execute();
  const throttles = await db.selectFrom('login_throttle').selectAll().execute();
  const now = at.toISOString();
  const result: UserSummary[] = [];
  for (const u of users) {
    const throttle = throttles.find((t) => t.username_key === u.username);
    result.push({
      id: u.id,
      username: u.username,
      displayName: u.display_name,
      status: u.status,
      roles: await activeRoles(db, u.id),
      mustChangePassword: u.must_change_password === 1,
      lockedUntil:
        throttle?.locked_until && throttle.locked_until > now ? throttle.locked_until : null,
    });
  }
  return result;
}

export async function setRoleOption(
  ctx: WriteContext,
  role: Role,
  permission: string,
  enabled: boolean,
): Promise<void> {
  if (!isAllowedRoleOption(role, permission)) throw new AccountError('role_option_not_allowed');
  const row = await ctx.trx
    .selectFrom('role_option')
    .select(['id', 'version'])
    .where('role_code', '=', role)
    .where('permission', '=', permission)
    .executeTakeFirst();
  if (!row) {
    const id = uuidv7(ctx.now.getTime());
    const values = { role_code: role, permission, enabled: enabled ? 1 : 0 };
    const meta = await syncedCreate(ctx, 'role_option', id, values);
    await ctx.trx
      .insertInto('role_option')
      .values({ id, ...values, ...meta })
      .execute();
  } else {
    const meta = await syncedUpdate(ctx, 'role_option', row.id, row.version, {
      enabled: enabled ? 1 : 0,
    });
    await ctx.trx
      .updateTable('role_option')
      .set({ enabled: enabled ? 1 : 0, ...meta })
      .where('id', '=', row.id)
      .execute();
  }
}

// --- Login and throttling ----------------------------------------------------------------------

export const MAX_FAILED_ATTEMPTS = 5;
export const MAX_LOCK_MINUTES = 30;

/** Lock duration after the n-th consecutive failure: 1, 2, 4 … minutes, capped at 30. */
export function lockMinutesAfter(failedCount: number): number {
  if (failedCount < MAX_FAILED_ATTEMPTS) return 0;
  return Math.min(MAX_LOCK_MINUTES, 2 ** (failedCount - MAX_FAILED_ATTEMPTS));
}

export async function recordFailure(
  db: Kysely<Database> | Transaction<Database>,
  key: string,
  now: Date,
): Promise<string | null> {
  const row = await db
    .selectFrom('login_throttle')
    .selectAll()
    .where('username_key', '=', key)
    .executeTakeFirst();
  const failed = (row?.failed_count ?? 0) + 1;
  const minutes = lockMinutesAfter(failed);
  const lockedUntil = minutes > 0 ? new Date(now.getTime() + minutes * 60_000).toISOString() : null;
  await db
    .insertInto('login_throttle')
    .values({
      username_key: key,
      failed_count: failed,
      last_failed_at: now.toISOString(),
      locked_until: lockedUntil,
    })
    .onConflict((oc) =>
      oc.column('username_key').doUpdateSet({
        failed_count: failed,
        last_failed_at: now.toISOString(),
        locked_until: lockedUntil,
      }),
    )
    .execute();
  return lockedUntil;
}

export async function clearThrottle(
  db: Kysely<Database> | Transaction<Database>,
  key: string,
): Promise<void> {
  await db.deleteFrom('login_throttle').where('username_key', '=', key).execute();
}

export async function lockedUntil(
  db: Kysely<Database> | Transaction<Database>,
  key: string,
  now: Date,
): Promise<string | null> {
  const row = await db
    .selectFrom('login_throttle')
    .select('locked_until')
    .where('username_key', '=', key)
    .executeTakeFirst();
  return row?.locked_until && row.locked_until > now.toISOString() ? row.locked_until : null;
}

/** An administrator lifts a login lock. Audited with the account id only. */
export async function unlockUser(ctx: WriteContext, userId: string): Promise<void> {
  const user = await ctx.trx
    .selectFrom('user_account')
    .select('username')
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!user) throw new AccountError('user_not_found');
  await clearThrottle(ctx.trx, user.username);
  await appendAudit(
    ctx.trx,
    { deviceId: ctx.device.deviceId, hlc: await ctx.device.nextHlc(ctx.trx), now: ctx.now },
    {
      action: 'auth.unlocked_by_admin',
      userId: ctx.userId,
      entityType: 'user_account',
      entityId: userId,
    },
  );
}

export type LoginResult =
  | { ok: true; userId: string; mustChangePassword: boolean; rehash: string | null }
  | { ok: false; code: 'invalid_credentials' }
  | { ok: false; code: 'locked'; lockedUntil: string };

/**
 * Checks a username and password. Unknown users, disabled users and wrong passwords all give
 * `invalid_credentials` after a full hash verification. Failures are counted per normalised
 * username (also for unknown names) and persist across restarts.
 */
export async function authenticate(
  db: Kysely<Database>,
  device: { deviceId: string; nextHlc(trx: Transaction<Database>): Promise<string> },
  usernameInput: string,
  password: string,
  now: Date,
): Promise<LoginResult> {
  const key = normalizeUsername(usernameInput).slice(0, 64);
  const locked = await lockedUntil(db, key, now);
  if (locked) return { ok: false, code: 'locked', lockedUntil: locked };

  const user = await db
    .selectFrom('user_account')
    .innerJoin('user_credential', 'user_credential.user_id', 'user_account.id')
    .select([
      'user_account.id',
      'user_account.status',
      'user_account.must_change_password',
      'user_credential.password_hash',
    ])
    .where('user_account.username', '=', key)
    .executeTakeFirst();

  let valid = false;
  if (user) valid = await verifyPassword(user.password_hash, password);
  else await burnVerification(password);

  if (!user || !valid || user.status !== 'active') {
    const until = await recordFailure(db, key, now);
    await db.transaction().execute(async (trx) => {
      await appendAudit(
        trx,
        { deviceId: device.deviceId, hlc: await device.nextHlc(trx), now },
        {
          action: 'auth.login_failed',
          userId: user?.id ?? null,
          entityType: user ? 'user_account' : null,
          entityId: user?.id ?? null,
          details: { known_user: Boolean(user), locked: until !== null },
        },
      );
    });
    if (until) return { ok: false, code: 'locked', lockedUntil: until };
    return { ok: false, code: 'invalid_credentials' };
  }

  await clearThrottle(db, key);
  return {
    ok: true,
    userId: user.id,
    mustChangePassword: user.must_change_password === 1,
    rehash: needsRehash(user.password_hash) ? await hashPassword(password) : null,
  };
}

/** Verifies the password of an already identified user (unlock, re-authentication). */
export async function verifyUserPassword(
  db: Kysely<Database>,
  userId: string,
  password: string,
): Promise<boolean> {
  const row = await db
    .selectFrom('user_credential')
    .innerJoin('user_account', 'user_account.id', 'user_credential.user_id')
    .select(['user_credential.password_hash', 'user_account.status'])
    .where('user_credential.user_id', '=', userId)
    .executeTakeFirst();
  if (!row || row.status !== 'active') {
    await burnVerification(password);
    return false;
  }
  return verifyPassword(row.password_hash, password);
}

/** Stores an upgraded hash after a successful login with outdated parameters. */
export async function storeRehash(ctx: WriteContext, userId: string, hash: string): Promise<void> {
  const cred = await ctx.trx
    .selectFrom('user_credential')
    .select('version')
    .where('user_id', '=', userId)
    .executeTakeFirstOrThrow();
  const meta = await syncedUpdate(ctx, 'user_credential', userId, cred.version, {
    password_hash: hash,
  });
  await ctx.trx
    .updateTable('user_credential')
    .set({ password_hash: hash, ...meta })
    .where('user_id', '=', userId)
    .execute();
}
