/**
 * Recovery-code lifecycle: creation at setup, acknowledgement, rotation, status for the
 * dashboard, and administrator password recovery (docs/PHASE2_PLAN.md §6.2, §13).
 *
 * The recovery code itself is returned exactly once, to the administrator who created it, and is
 * never stored, logged or audited.
 */
import { uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from '../db/schema';
import {
  cleanCodeInput,
  createRecoveryKey,
  groupOf,
  KdfParamsSchema,
  openWithRecoveryCode,
  pickConfirmationGroups,
  WrappedKeySchema,
} from '../security/recovery-code';
import { appendAudit } from './audit';
import {
  clearThrottle,
  lockedUntil,
  normalizeUsername,
  recordFailure,
  setPasswordByRecovery,
} from './accounts';
import type { DeviceContext } from './device';
import { syncedUpdate, type WriteContext } from './synced-write';

/** Throttle key for recovery attempts (not a valid username, so it cannot collide). */
export const RECOVERY_THROTTLE_KEY = '#recovery';

export class RecoveryError extends Error {
  constructor(
    readonly code:
      | 'not_configured'
      | 'invalid_code'
      | 'confirmation_mismatch'
      | 'not_an_administrator'
      | 'locked'
      | 'nothing_to_confirm',
  ) {
    super(code);
    this.name = 'RecoveryError';
  }
}

interface PendingConfirmation {
  keyId: string;
  groups: [number, number];
  expected: [string, string];
}

/**
 * The confirmation expected for the most recently issued code, kept in memory only (the code
 * itself is never stored). Only the latest code can be confirmed. After a restart there is
 * nothing to confirm: the unconfirmed code is abandoned and a new one must be issued, while the
 * previously confirmed code (if any) stays valid throughout.
 */
let pending: PendingConfirmation | null = null;

/** Forgets the in-memory confirmation, as an application restart does. Tests only. */
export function forgetPendingConfirmationForTests(): void {
  pending = null;
}

export interface IssuedRecoveryCode {
  keyId: string;
  /** Shown once. Never stored. */
  code: string;
  confirmGroups: [number, number];
}

/** The confirmed recovery key: the only one that can open backups or reset a password. */
async function activeKey(db: Kysely<Database> | Transaction<Database>) {
  return db
    .selectFrom('recovery_key')
    .selectAll()
    .where('retired_at', 'is', null)
    .where('acknowledged_at', 'is not', null)
    .executeTakeFirst();
}

/**
 * Issues a new recovery code. It stays *pending* until the administrator confirms it; until
 * then the previously confirmed code (if any) remains the valid one, so an interruption (restart,
 * crash, closed window) between issuing and confirming never leaves the clinic with a code
 * nobody wrote down. Issuing again abandons an earlier pending code.
 *
 * On rotation the backup master key stays the same, so existing scheduled backups continue;
 * backups made before the rotation still need the old code.
 */
export async function issueRecoveryCode(ctx: WriteContext): Promise<IssuedRecoveryCode> {
  const current = await activeKey(ctx.trx);
  const abandoned = await ctx.trx
    .updateTable('recovery_key')
    .set({ retired_at: ctx.now.toISOString() })
    .where('retired_at', 'is', null)
    .where('acknowledged_at', 'is', null)
    .executeTakeFirst();
  const keyId = uuidv7(ctx.now.getTime());
  const key = await createRecoveryKey(keyId, current ? Buffer.from(current.bmk, 'hex') : undefined);
  await ctx.trx
    .insertInto('recovery_key')
    .values({
      key_id: keyId,
      kdf: JSON.stringify(key.kdf),
      wrapped_bmk: JSON.stringify(key.wrappedBmk),
      bmk: key.bmk.toString('hex'),
      created_at: ctx.now.toISOString(),
      acknowledged_at: null,
      retired_at: null,
    })
    .execute();
  await appendAudit(
    ctx.trx,
    { deviceId: ctx.device.deviceId, hlc: await ctx.device.nextHlc(ctx.trx), now: ctx.now },
    {
      action: 'recovery.code_created',
      userId: ctx.userId,
      details: {
        key_id: keyId,
        replaces_confirmed: current !== undefined,
        abandoned_pending: Number(abandoned.numUpdatedRows) > 0,
      },
    },
  );
  const groups = pickConfirmationGroups();
  pending = {
    keyId,
    groups,
    expected: [groupOf(key.code, groups[0]), groupOf(key.code, groups[1])],
  };
  return { keyId, code: key.code, confirmGroups: groups };
}

/**
 * The administrator retypes the two requested groups and confirms that the code is stored
 * securely outside the computer. Only then does the new code replace the previous one, in a
 * single transaction.
 */
export async function acknowledgeRecoveryCode(
  ctx: WriteContext,
  keyId: string,
  typedGroups: [string, string],
): Promise<void> {
  const p = pending;
  if (p?.keyId !== keyId) throw new RecoveryError('nothing_to_confirm');
  const normalized = typedGroups.map(cleanCodeInput);
  if (normalized[0] !== p.expected[0] || normalized[1] !== p.expected[1]) {
    throw new RecoveryError('confirmation_mismatch');
  }
  const candidate = await ctx.trx
    .selectFrom('recovery_key')
    .select('key_id')
    .where('key_id', '=', keyId)
    .where('retired_at', 'is', null)
    .where('acknowledged_at', 'is', null)
    .executeTakeFirst();
  // Abandoned, or its transaction never committed.
  if (!candidate) throw new RecoveryError('nothing_to_confirm');
  const at = ctx.now.toISOString();
  const previous = await activeKey(ctx.trx);
  if (previous) {
    await ctx.trx
      .updateTable('recovery_key')
      .set({ retired_at: at })
      .where('key_id', '=', previous.key_id)
      .execute();
  }
  await ctx.trx
    .updateTable('recovery_key')
    .set({ acknowledged_at: at })
    .where('key_id', '=', keyId)
    .execute();
  await appendAudit(
    ctx.trx,
    { deviceId: ctx.device.deviceId, hlc: await ctx.device.nextHlc(ctx.trx), now: ctx.now },
    {
      action: previous ? 'recovery.code_rotated' : 'recovery.code_acknowledged',
      userId: ctx.userId,
      details: previous ? { key_id: keyId, retired_key_id: previous.key_id } : { key_id: keyId },
    },
  );
  // Cleared before the caller's transaction commits. If that commit failed, the administrator
  // would issue a new code; the previously confirmed code stays valid meanwhile.
  pending = null;
}

export interface RecoveryStatus {
  /** A confirmed recovery code exists (it can reset an administrator password). */
  configured: boolean;
  /** Same as configured: only confirmed codes count. Kept for the dashboard indicator. */
  acknowledged: boolean;
  /** When the confirmed code was created. */
  createdAt: string | null;
  /** Set when the code was rotated: backups made before this date need the previous code. */
  rotatedAt: string | null;
}

export async function recoveryStatus(
  db: Kysely<Database> | Transaction<Database>,
): Promise<RecoveryStatus> {
  const key = await activeKey(db);
  if (!key) return { configured: false, acknowledged: false, createdAt: null, rotatedAt: null };
  const replaced = await db
    .selectFrom('recovery_key')
    .select('key_id')
    .where('retired_at', 'is not', null)
    .where('acknowledged_at', 'is not', null)
    .executeTakeFirst();
  return {
    configured: true,
    acknowledged: true,
    createdAt: key.created_at,
    rotatedAt: replaced ? key.acknowledged_at : null,
  };
}

/**
 * Administrator recovery when every administrator is locked out: a correct recovery code allows
 * setting a new password for an administrator account. Attempts are throttled like logins.
 */
export async function recoverAdministrator(
  db: Kysely<Database>,
  device: DeviceContext,
  input: { recoveryCode: string; username: string; newPassword: string },
  now: Date,
): Promise<void> {
  if (await lockedUntil(db, RECOVERY_THROTTLE_KEY, now)) throw new RecoveryError('locked');
  const key = await activeKey(db);
  if (!key) throw new RecoveryError('not_configured');
  const bmk = await openWithRecoveryCode(input.recoveryCode, {
    keyId: key.key_id,
    kdf: KdfParamsSchema.parse(JSON.parse(key.kdf)),
    wrappedBmk: WrappedKeySchema.parse(JSON.parse(key.wrapped_bmk)),
  });
  if (!bmk) {
    await recordFailure(db, RECOVERY_THROTTLE_KEY, now);
    await db.transaction().execute(async (trx) => {
      await appendAudit(
        trx,
        { deviceId: device.deviceId, hlc: await device.nextHlc(trx), now },
        { action: 'recovery.admin_reset_failed', userId: null, details: {} },
      );
    });
    throw new RecoveryError('invalid_code');
  }
  await db.transaction().execute(async (trx) => {
    const user = await trx
      .selectFrom('user_account')
      .innerJoin('user_role', 'user_role.user_id', 'user_account.id')
      .select('user_account.id')
      .where('user_account.username', '=', normalizeUsername(input.username))
      .where('user_role.role_code', '=', 'administrator')
      .where('user_role.deleted_at', 'is', null)
      .executeTakeFirst();
    if (!user) throw new RecoveryError('not_an_administrator');
    const ctx: WriteContext = { trx, device, userId: null, now };
    await setPasswordByRecovery(ctx, user.id, input.newPassword);
    if (
      (
        await trx
          .selectFrom('user_account')
          .select('status')
          .where('id', '=', user.id)
          .executeTakeFirstOrThrow()
      ).status !== 'active'
    ) {
      const row = await trx
        .selectFrom('user_account')
        .select('version')
        .where('id', '=', user.id)
        .executeTakeFirstOrThrow();
      const meta = await syncedUpdate(ctx, 'user_account', user.id, row.version, {
        status: 'active',
      });
      await trx
        .updateTable('user_account')
        .set({ status: 'active', ...meta })
        .where('id', '=', user.id)
        .execute();
    }
    await clearThrottle(trx, RECOVERY_THROTTLE_KEY);
    await appendAudit(
      trx,
      { deviceId: device.deviceId, hlc: await device.nextHlc(trx), now },
      {
        action: 'recovery.admin_password_reset',
        userId: null,
        entityType: 'user_account',
        entityId: user.id,
        details: {},
      },
    );
  });
}
