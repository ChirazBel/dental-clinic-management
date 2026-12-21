import type { Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';
import type { Database } from '../db/schema';
import { useTestDatabase } from '../test-utils';
import { authenticate, createUser } from './accounts';
import { verifyAuditChain } from './audit';
import { getSetupStatus, markSetupComplete, saveClinicProfile, getClinicProfile } from './clinic';
import { DeviceContext } from './device';
import {
  acknowledgeRecoveryCode,
  forgetPendingConfirmationForTests,
  issueRecoveryCode,
  recoverAdministrator,
  recoveryStatus,
  RECOVERY_THROTTLE_KEY,
  type IssuedRecoveryCode,
} from './recovery';

const NOW = new Date('2026-12-21T09:00:00Z');

async function issue(db: Kysely<Database>, device: DeviceContext, now = NOW) {
  return db.transaction().execute((trx) => issueRecoveryCode({ trx, device, userId: null, now }));
}

async function confirm(
  db: Kysely<Database>,
  device: DeviceContext,
  issued: IssuedRecoveryCode,
  now = NOW,
) {
  const groups = issued.code.split('-');
  const [g1, g2] = issued.confirmGroups;
  await db
    .transaction()
    .execute((trx) =>
      acknowledgeRecoveryCode({ trx, device, userId: null, now }, issued.keyId, [
        groups[g1 - 1]!,
        groups[g2 - 1]!,
      ]),
    );
}

/** Tries a code by resetting the administrator password with it. */
async function codeWorks(db: Kysely<Database>, device: DeviceContext, code: string) {
  try {
    await recoverAdministrator(
      db,
      device,
      { recoveryCode: code, username: 'admin.test', newPassword: 'nouveau-mot-de-passe' },
      NOW,
    );
    return true;
  } catch (error) {
    if ((error as { code?: string }).code === 'locked') throw error;
    return false;
  }
}

async function createAdmin(db: Kysely<Database>, device: DeviceContext) {
  return db.transaction().execute((trx) =>
    createUser(
      { trx, device, userId: null, now: NOW },
      {
        username: 'admin.test',
        displayName: 'Admin',
        password: 'corail-velo-lampe-29',
        roles: ['administrator'],
        mustChangePassword: false,
      },
    ),
  );
}

describe('clinic setup and recovery code', () => {
  const openDb = useTestDatabase();

  it('walks through the setup states and stores the clinic profile as a synced entity', async () => {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    expect(await getSetupStatus(db)).toEqual({ step: 'profile', hasUsers: false });
    await expect(
      db
        .transaction()
        .execute((trx) =>
          saveClinicProfile({ trx, device, userId: null, now: NOW }, { city: 'Sfax' }),
        ),
    ).rejects.toThrow();
    await db
      .transaction()
      .execute((trx) =>
        saveClinicProfile(
          { trx, device, userId: null, now: NOW },
          { nameFr: 'Cabinet Exemple', nameAr: 'عيادة مثال', email: '', phone: '+216 70 000 000' },
        ),
      );
    expect(await getClinicProfile(db)).toMatchObject({
      nameFr: 'Cabinet Exemple',
      nameAr: 'عيادة مثال',
      email: null,
    });
    expect(await getSetupStatus(db)).toEqual({ step: 'administrator', hasUsers: false });
    const adminId = await db.transaction().execute((trx) =>
      createUser(
        { trx, device, userId: null, now: NOW },
        {
          username: 'admin.test',
          displayName: 'Admin',
          password: 'corail-velo-lampe-29',
          roles: ['administrator'],
          mustChangePassword: false,
        },
      ),
    );
    expect(await getSetupStatus(db)).toEqual({ step: 'recovery', hasUsers: true });

    const issued = await db
      .transaction()
      .execute((trx) => issueRecoveryCode({ trx, device, userId: adminId, now: NOW }));
    expect(issued.code).toMatch(/^([0-9A-Z]{6}-){4}[0-9A-Z]{6}$/);
    // Not configured until confirmed.
    expect(await recoveryStatus(db)).toMatchObject({ configured: false, acknowledged: false });

    const groups = issued.code.split('-');
    await expect(
      db
        .transaction()
        .execute((trx) =>
          acknowledgeRecoveryCode({ trx, device, userId: adminId, now: NOW }, issued.keyId, [
            'AAAAAA',
            'BBBBBB',
          ]),
        ),
    ).rejects.toMatchObject({ code: 'confirmation_mismatch' });
    const [g1, g2] = issued.confirmGroups;
    await db
      .transaction()
      .execute((trx) =>
        acknowledgeRecoveryCode({ trx, device, userId: adminId, now: NOW }, issued.keyId, [
          groups[g1 - 1]!.toLowerCase(),
          ` ${groups[g2 - 1]!} `,
        ]),
      );
    expect(await recoveryStatus(db)).toMatchObject({
      configured: true,
      acknowledged: true,
      rotatedAt: null,
    });
    await markSetupComplete(db, NOW);
    expect(await getSetupStatus(db)).toEqual({ step: 'complete', hasUsers: true });

    // The code is never stored, logged or audited.
    const dump = JSON.stringify([
      await db.selectFrom('recovery_key').selectAll().execute(),
      await db.selectFrom('audit_log').selectAll().execute(),
      await db.selectFrom('sync_outbox').selectAll().execute(),
    ]);
    for (const g of groups) expect(dump).not.toContain(g);
    expect(await verifyAuditChain(db)).toMatchObject({ valid: true });
  });

  it('survives a restart during setup: the unconfirmed code is abandoned, setup cannot complete', async () => {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    await createAdmin(db, device);
    const first = await issue(db, device);
    // Application restart before the administrator confirmed the code.
    forgetPendingConfirmationForTests();
    await expect(confirm(db, device, first)).rejects.toMatchObject({ code: 'nothing_to_confirm' });
    expect(await recoveryStatus(db)).toMatchObject({ configured: false, acknowledged: false });
    expect(await getSetupStatus(db)).toEqual({ step: 'recovery', hasUsers: true });
    // An unconfirmed code cannot reset a password.
    expect(await codeWorks(db, device, first.code)).toBe(false);

    // The wizard issues a new code; the abandoned one is retired.
    const second = await issue(db, device);
    await confirm(db, device, second);
    expect(await recoveryStatus(db)).toMatchObject({ configured: true, rotatedAt: null });
    const rows = await db.selectFrom('recovery_key').selectAll().execute();
    const state = (keyId: string) => {
      const r = rows.find((row) => row.key_id === keyId)!;
      return { confirmed: r.acknowledged_at !== null, retired: r.retired_at !== null };
    };
    expect(rows).toHaveLength(2);
    expect(state(first.keyId)).toEqual({ confirmed: false, retired: true });
    expect(state(second.keyId)).toEqual({ confirmed: true, retired: false });
    expect(await codeWorks(db, device, first.code)).toBe(false);
    expect(await codeWorks(db, device, second.code)).toBe(true);
    expect(await verifyAuditChain(db)).toMatchObject({ valid: true });
  });

  it('only the latest issued code can be confirmed (double issue, superseded window)', async () => {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    const a = await issue(db, device);
    const b = await issue(db, device);
    await expect(confirm(db, device, a)).rejects.toMatchObject({ code: 'nothing_to_confirm' });
    await confirm(db, device, b);
    await expect(confirm(db, device, b)).rejects.toMatchObject({ code: 'nothing_to_confirm' });
    const live = await db
      .selectFrom('recovery_key')
      .select('key_id')
      .where('retired_at', 'is', null)
      .execute();
    expect(live.map((r) => r.key_id)).toEqual([b.keyId]);
  });

  it('rotation keeps the old code valid until the new one is confirmed, even across a restart', async () => {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    await createAdmin(db, device);
    const first = await issue(db, device);
    await confirm(db, device, first);
    const bmk1 = (await db.selectFrom('recovery_key').select('bmk').executeTakeFirstOrThrow()).bmk;

    // Rotation started, then the application restarts before confirmation.
    const interrupted = await issue(db, device);
    expect(await recoveryStatus(db)).toMatchObject({ acknowledged: true, rotatedAt: null });
    forgetPendingConfirmationForTests();
    await expect(confirm(db, device, interrupted)).rejects.toMatchObject({
      code: 'nothing_to_confirm',
    });
    // The confirmed code still works; the unconfirmed one never did.
    expect(await codeWorks(db, device, interrupted.code)).toBe(false);
    expect(await codeWorks(db, device, first.code)).toBe(true);

    // A completed rotation replaces the code atomically and keeps the backup master key.
    const later = new Date('2026-12-22T09:00:00Z');
    const second = await issue(db, device, later);
    expect(second.code).not.toBe(first.code);
    await confirm(db, device, second, later);
    const live = await db
      .selectFrom('recovery_key')
      .selectAll()
      .where('retired_at', 'is', null)
      .execute();
    expect(live).toHaveLength(1);
    expect(live[0]!.key_id).toBe(second.keyId);
    expect(live[0]!.bmk).toBe(bmk1);
    expect((await recoveryStatus(db)).rotatedAt).toBe(later.toISOString());
    expect(await codeWorks(db, device, first.code)).toBe(false);
    expect(await codeWorks(db, device, second.code)).toBe(true);
    expect(await verifyAuditChain(db)).toMatchObject({ valid: true });
  });

  it('the database allows at most one confirmed and one pending key', async () => {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    await confirm(db, device, await issue(db, device));
    await issue(db, device);
    const row = await db.selectFrom('recovery_key').selectAll().executeTakeFirstOrThrow();
    for (const acknowledged of [NOW.toISOString(), null]) {
      await expect(
        db
          .insertInto('recovery_key')
          .values({ ...row, key_id: 'x', acknowledged_at: acknowledged, retired_at: null })
          .execute(),
      ).rejects.toThrow(/UNIQUE/);
    }
  });

  it('resets an administrator password with the recovery code, throttled (S13)', async () => {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    const adminId = await db.transaction().execute((trx) =>
      createUser(
        { trx, device, userId: null, now: NOW },
        {
          username: 'admin.test',
          displayName: 'Admin',
          password: 'corail-velo-lampe-29',
          roles: ['administrator'],
          mustChangePassword: false,
        },
      ),
    );
    await db.transaction().execute((trx) =>
      createUser(
        { trx, device, userId: adminId, now: NOW },
        {
          username: 'dr.test',
          displayName: 'Dr',
          password: 'olivier-sable-nuage',
          roles: ['dentist'],
          mustChangePassword: false,
        },
      ),
    );
    const issued = await issue(db, device);
    await confirm(db, device, issued);

    // A wrong (but well-formed) code fails; so does a non-administrator account.
    const wrong = '000000-000000-000000-000000-000000';
    await expect(
      recoverAdministrator(
        db,
        device,
        { recoveryCode: wrong, username: 'admin.test', newPassword: 'nouveau-mot-de-passe' },
        NOW,
      ),
    ).rejects.toMatchObject({ code: 'invalid_code' });
    await expect(
      recoverAdministrator(
        db,
        device,
        { recoveryCode: issued.code, username: 'dr.test', newPassword: 'nouveau-mot-de-passe' },
        NOW,
      ),
    ).rejects.toMatchObject({ code: 'not_an_administrator' });

    await recoverAdministrator(
      db,
      device,
      {
        recoveryCode: issued.code.toLowerCase().replaceAll('-', ' '),
        username: 'Admin.Test',
        newPassword: 'nouveau-mot-de-passe',
      },
      NOW,
    );
    expect(await authenticate(db, device, 'admin.test', 'nouveau-mot-de-passe', NOW)).toMatchObject(
      { ok: true, userId: adminId, mustChangePassword: false },
    );

    for (let i = 0; i < 5; i++) {
      await recoverAdministrator(
        db,
        device,
        { recoveryCode: wrong, username: 'admin.test', newPassword: 'nouveau-mot-de-passe' },
        NOW,
      ).catch(() => undefined);
    }
    await expect(
      recoverAdministrator(
        db,
        device,
        { recoveryCode: issued.code, username: 'admin.test', newPassword: 'encore-un-autre-pw' },
        NOW,
      ),
    ).rejects.toMatchObject({ code: 'locked' });
    expect(
      await db
        .selectFrom('login_throttle')
        .select('failed_count')
        .where('username_key', '=', RECOVERY_THROTTLE_KEY)
        .executeTakeFirst(),
    ).toMatchObject({ failed_count: 5 });
  });
});
