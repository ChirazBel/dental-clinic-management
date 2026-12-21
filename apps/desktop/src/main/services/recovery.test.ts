import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../test-utils';
import { authenticate, createUser } from './accounts';
import { verifyAuditChain } from './audit';
import { getSetupStatus, markSetupComplete, saveClinicProfile, getClinicProfile } from './clinic';
import { DeviceContext } from './device';
import {
  acknowledgeRecoveryCode,
  issueRecoveryCode,
  recoverAdministrator,
  recoveryStatus,
  RECOVERY_THROTTLE_KEY,
} from './recovery';

const NOW = new Date('2026-12-21T09:00:00Z');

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
    expect(await recoveryStatus(db)).toMatchObject({ configured: true, acknowledged: false });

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

  it('rotation keeps the backup master key and invalidates the old code', async () => {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    const first = await db
      .transaction()
      .execute((trx) => issueRecoveryCode({ trx, device, userId: null, now: NOW }));
    const bmk1 = (await db.selectFrom('recovery_key').select('bmk').executeTakeFirstOrThrow()).bmk;
    const second = await db
      .transaction()
      .execute((trx) => issueRecoveryCode({ trx, device, userId: null, now: NOW }));
    expect(second.code).not.toBe(first.code);
    const active = await db
      .selectFrom('recovery_key')
      .selectAll()
      .where('retired_at', 'is', null)
      .execute();
    expect(active).toHaveLength(1);
    expect(active[0]!.bmk).toBe(bmk1);
    expect((await recoveryStatus(db)).rotatedAt).not.toBeNull();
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
    const issued = await db
      .transaction()
      .execute((trx) => issueRecoveryCode({ trx, device, userId: adminId, now: NOW }));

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
