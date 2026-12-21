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

/** Codes waiting for the "retype two groups" confirmation, kept in memory only. */
const pending = new Map<string, PendingConfirmation>();

export interface IssuedRecoveryCode {
  keyId: string;
  /** Shown once. Never stored. */
  code: string;
  confirmGroups: [number, number];
}

async function activeKey(db: Kysely<Database> | Transaction<Database>) {
  return db
    .selectFrom('recovery_key')
    .selectAll()
    .where('retired_at', 'is', null)
    .executeTakeFirst();
}

/**
 * Issues a new recovery code. On rotation the backup master key stays the same, so existing
 * scheduled backups continue; backups made before the rotation still need the old code.
 */
export async function issueRecoveryCode(ctx: WriteContext): Promise<IssuedRecoveryCode> {
  const current = await activeKey(ctx.trx);
  const keyId = uuidv7(ctx.now.getTime());
  const key = await createRecoveryKey(keyId, current ? Buffer.from(current.bmk, 'hex') : undefined);
  if (current) {
    await ctx.trx
      .updateTable('recovery_key')
      .set({ retired_at: ctx.now.toISOString() })
      .where('key_id', '=', current.key_id)
      .execute();
  }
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
      action: current ? 'recovery.code_rotated' : 'recovery.code_created',
      userId: ctx.userId,
      details: { key_id: keyId },
    },
  );
  const groups = pickConfirmationGroups();
  pending.set(keyId, {
    keyId,
    groups,
    expected: [groupOf(key.code, groups[0]), groupOf(key.code, groups[1])],
  });
  return { keyId, code: key.code, confirmGroups: groups };
}

/**
 * The administrator retypes the two requested groups and confirms that the code is stored
 * securely outside the computer. Only then is the code considered configured.
 */
export async function acknowledgeRecoveryCode(
  ctx: WriteContext,
  keyId: string,
  typedGroups: [string, string],
): Promise<void> {
  const p = pending.get(keyId);
  if (!p) throw new RecoveryError('nothing_to_confirm');
  const normalized = typedGroups.map(cleanCodeInput);
  if (normalized[0] !== p.expected[0] || normalized[1] !== p.expected[1]) {
    throw new RecoveryError('confirmation_mismatch');
  }
  pending.delete(keyId);
  await ctx.trx
    .updateTable('recovery_key')
    .set({ acknowledged_at: ctx.now.toISOString() })
    .where('key_id', '=', keyId)
    .where('retired_at', 'is', null)
    .execute();
  await appendAudit(
    ctx.trx,
    { deviceId: ctx.device.deviceId, hlc: await ctx.device.nextHlc(ctx.trx), now: ctx.now },
    { action: 'recovery.code_acknowledged', userId: ctx.userId, details: { key_id: keyId } },
  );
}

export interface RecoveryStatus {
  configured: boolean;
  acknowledged: boolean;
  createdAt: string | null;
  /** Set when the code was rotated: backups made before this date need the previous code. */
  rotatedAt: string | null;
}

export async function recoveryStatus(
  db: Kysely<Database> | Transaction<Database>,
): Promise<RecoveryStatus> {
  const key = await activeKey(db);
  if (!key) return { configured: false, acknowledged: false, createdAt: null, rotatedAt: null };
  const retired = await db
    .selectFrom('recovery_key')
    .select('key_id')
    .where('retired_at', 'is not', null)
    .executeTakeFirst();
  return {
    configured: true,
    acknowledged: key.acknowledged_at !== null,
    createdAt: key.created_at,
    rotatedAt: retired ? key.created_at : null,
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
