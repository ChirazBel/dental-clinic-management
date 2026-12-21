import { findSecretMaterial } from '@dcm/shared';
import { describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { Database } from '../db/schema';
import { useTestDatabase } from '../test-utils';
import {
  AccountError,
  authenticate,
  changeOwnPassword,
  createUser,
  listUsers,
  lockMinutesAfter,
  permissionsOf,
  resetPassword,
  setRoleOption,
  setRoles,
  setStatus,
  verifyUserPassword,
} from './accounts';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import type { WriteContext } from './synced-write';

// Synthetic accounts only.
async function perms(db: Kysely<Database>, userId: string): Promise<string[]> {
  const p = await permissionsOf(db, userId);
  return p ? [...p.permissions] : [];
}

const ADMIN_PW = 'corail-velo-lampe-29';
const DENTIST_PW = 'olivier-sable-nuage';

async function withCtx<T>(
  db: Kysely<Database>,
  device: DeviceContext,
  userId: string | null,
  fn: (ctx: WriteContext) => Promise<T>,
  now = new Date('2026-12-21T09:00:00Z'),
): Promise<T> {
  return db.transaction().execute((trx) => fn({ trx, device, userId, now }));
}

async function seed(db: Kysely<Database>) {
  const device = await DeviceContext.load(db);
  const adminId = await withCtx(db, device, null, (ctx) =>
    createUser(ctx, {
      username: 'Admin.Test',
      displayName: 'Admin Test',
      password: ADMIN_PW,
      roles: ['administrator'],
      mustChangePassword: false,
    }),
  );
  const dentistId = await withCtx(db, device, adminId, (ctx) =>
    createUser(ctx, {
      username: 'dr.test',
      displayName: 'Dr Test',
      password: DENTIST_PW,
      roles: ['dentist'],
      mustChangePassword: true,
    }),
  );
  return { device, adminId, dentistId };
}

describe('accounts', () => {
  const openDb = useTestDatabase();

  it('stores only Argon2id hashes: no plaintext in tables, outbox or audit (S1)', async () => {
    const { db } = await openDb();
    await seed(db);
    const cred = await db.selectFrom('user_credential').selectAll().execute();
    expect(cred).toHaveLength(2);
    for (const c of cred) expect(c.password_hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    const dump = JSON.stringify([
      await db.selectFrom('user_account').selectAll().execute(),
      cred,
      await db.selectFrom('sync_outbox').selectAll().execute(),
      await db.selectFrom('audit_log').selectAll().execute(),
    ]);
    expect(dump).not.toContain(ADMIN_PW);
    expect(dump).not.toContain(DENTIST_PW);
    // Audit details never contain the hash either.
    const audit = JSON.stringify(await db.selectFrom('audit_log').selectAll().execute());
    expect(audit).not.toContain('$argon2id$');
    expect(await verifyAuditChain(db)).toMatchObject({ valid: true });
  });

  it('normalises usernames and refuses duplicates and invalid names', async () => {
    const { db } = await openDb();
    const { device, adminId } = await seed(db);
    const users = await listUsers(db, new Date('2026-12-21T09:00:00Z'));
    expect(users.map((u) => u.username).sort()).toEqual(['admin.test', 'dr.test']);
    expect(JSON.stringify(users)).not.toContain('argon2');
    const make = (username: string) =>
      withCtx(db, device, adminId, (ctx) =>
        createUser(ctx, {
          username,
          displayName: 'X',
          password: 'cerise-montagne-77',
          roles: ['receptionist'],
          mustChangePassword: true,
        }),
      );
    await expect(make('DR.TEST')).rejects.toMatchObject({ code: 'username_taken' });
    await expect(make('ab')).rejects.toMatchObject({ code: 'invalid_username' });
    await expect(make('with space')).rejects.toMatchObject({ code: 'invalid_username' });
    await expect(make('سارة')).rejects.toMatchObject({ code: 'invalid_username' });
    await expect(
      withCtx(db, device, adminId, (ctx) =>
        createUser(ctx, {
          username: 'short.pw',
          displayName: 'X',
          password: 'trop-court',
          roles: ['receptionist'],
          mustChangePassword: true,
        }),
      ),
    ).rejects.toMatchObject({ code: 'password_policy' });
  });

  it('gives the same answer for unknown user, wrong password and disabled user (S2)', async () => {
    const { db } = await openDb();
    const { device, adminId, dentistId } = await seed(db);
    const now = new Date('2026-12-21T10:00:00Z');
    expect(await authenticate(db, device, 'nobody', ADMIN_PW, now)).toEqual({
      ok: false,
      code: 'invalid_credentials',
    });
    expect(await authenticate(db, device, 'admin.test', 'wrong-password-1', now)).toEqual({
      ok: false,
      code: 'invalid_credentials',
    });
    await withCtx(db, device, adminId, (ctx) => setStatus(ctx, dentistId, 'disabled', adminId));
    expect(await authenticate(db, device, 'dr.test', DENTIST_PW, now)).toEqual({
      ok: false,
      code: 'invalid_credentials',
    });
    expect(await verifyUserPassword(db, dentistId, DENTIST_PW)).toBe(false);
    expect(await permissionsOf(db, dentistId)).toBeNull();

    const ok = await authenticate(db, device, '  ADMIN.test ', ADMIN_PW, now);
    expect(ok).toMatchObject({
      ok: true,
      userId: adminId,
      mustChangePassword: false,
      rehash: null,
    });
    const failures = await db
      .selectFrom('audit_log')
      .select('details')
      .where('action', '=', 'auth.login_failed')
      .execute();
    expect(failures).toHaveLength(3);
    expect(JSON.stringify(failures)).not.toContain('nobody');
  });

  it('locks after 5 failures with doubling delays, persisted per username (S3)', async () => {
    expect([4, 5, 6, 7, 10, 20].map(lockMinutesAfter)).toEqual([0, 1, 2, 4, 30, 30]);
    const { db } = await openDb();
    const { device } = await seed(db);
    const t0 = new Date('2026-12-21T10:00:00Z');
    for (let i = 0; i < 4; i++) {
      expect(await authenticate(db, device, 'admin.test', 'not-the-password', t0)).toMatchObject({
        code: 'invalid_credentials',
      });
    }
    const fifth = await authenticate(db, device, 'admin.test', 'not-the-password', t0);
    expect(fifth).toEqual({
      ok: false,
      code: 'locked',
      lockedUntil: '2026-12-21T10:01:00.000Z',
    });
    // Even the right password is refused while locked.
    expect(await authenticate(db, device, 'admin.test', ADMIN_PW, t0)).toMatchObject({
      code: 'locked',
    });
    const t1 = new Date('2026-12-21T10:01:30Z');
    expect(await authenticate(db, device, 'admin.test', 'not-the-password', t1)).toMatchObject({
      code: 'locked',
      lockedUntil: '2026-12-21T10:03:30.000Z',
    });
    // Unknown usernames are throttled the same way.
    for (let i = 0; i < 5; i++) await authenticate(db, device, 'ghost', 'x', t0);
    expect(await authenticate(db, device, 'ghost', 'x', t0)).toMatchObject({ code: 'locked' });
    // A successful login after the lock clears the counter.
    const t2 = new Date('2026-12-21T10:10:00Z');
    expect(await authenticate(db, device, 'admin.test', ADMIN_PW, t2)).toMatchObject({ ok: true });
    expect(
      await db
        .selectFrom('login_throttle')
        .selectAll()
        .where('username_key', '=', 'admin.test')
        .execute(),
    ).toEqual([]);
  });

  it('protects the last administrator and the administrator’s own role (S5)', async () => {
    const { db } = await openDb();
    const { device, adminId, dentistId } = await seed(db);
    const run = <T>(fn: (ctx: WriteContext) => Promise<T>) => withCtx(db, device, adminId, fn);
    await expect(run((ctx) => setRoles(ctx, adminId, ['dentist'], adminId))).rejects.toMatchObject({
      code: 'cannot_change_own_admin_role',
    });
    await expect(run((ctx) => setStatus(ctx, adminId, 'disabled', adminId))).rejects.toMatchObject({
      code: 'cannot_disable_self',
    });
    await expect(run((ctx) => setRoles(ctx, dentistId, [], adminId))).rejects.toMatchObject({
      code: 'no_roles',
    });
    // Owner-dentist: holds both roles; permissions are the union.
    await run((ctx) => setRoles(ctx, dentistId, ['dentist', 'administrator'], adminId));
    const both = await perms(db, dentistId);
    expect(both).toContain('clinical.notes.write');
    expect(both).toContain('admin.users');
    // With two administrators, one can remove the other's admin role…
    await run((ctx) => setRoles(ctx, dentistId, ['dentist'], adminId));
    expect(await perms(db, dentistId)).not.toContain('admin.users');
    // …but the last one cannot be removed by anyone.
    await withCtx(db, device, adminId, (ctx) =>
      setRoles(ctx, dentistId, ['dentist', 'administrator'], adminId),
    );
    await withCtx(db, device, dentistId, (ctx) => setStatus(ctx, adminId, 'disabled', dentistId));
    await expect(
      withCtx(db, device, dentistId, (ctx) => setRoles(ctx, dentistId, ['dentist'], dentistId)),
    ).rejects.toBeInstanceOf(AccountError);
    // Role history is kept: removed roles are soft-deleted, never erased.
    const roles = await db
      .selectFrom('user_role')
      .selectAll()
      .where('user_id', '=', dentistId)
      .execute();
    expect(roles.filter((r) => r.deleted_at !== null)).toHaveLength(1);
  });

  it('applies the assistant options allow-list; the receptionist never gets clinical access (S5b)', async () => {
    const { db } = await openDb();
    const { device, adminId } = await seed(db);
    const run = <T>(fn: (ctx: WriteContext) => Promise<T>) => withCtx(db, device, adminId, fn);
    const assistantId = await run((ctx) =>
      createUser(ctx, {
        username: 'assist.test',
        displayName: 'Assistant',
        password: 'jasmin-bleu-horizon',
        roles: ['assistant'],
        mustChangePassword: true,
      }),
    );
    const receptionId = await run((ctx) =>
      createUser(ctx, {
        username: 'accueil.test',
        displayName: 'Accueil',
        password: 'palmier-orange-port',
        roles: ['receptionist'],
        mustChangePassword: true,
      }),
    );
    expect(await perms(db, assistantId)).not.toContain('clinical.chart.write');
    await run((ctx) => setRoleOption(ctx, 'assistant', 'clinical.chart.write', true));
    expect(await perms(db, assistantId)).toContain('clinical.chart.write');
    await run((ctx) => setRoleOption(ctx, 'assistant', 'clinical.chart.write', false));
    expect(await perms(db, assistantId)).not.toContain('clinical.chart.write');
    for (const forbidden of ['finance.reports', 'admin.backup.run', 'admin.users']) {
      await expect(
        run((ctx) => setRoleOption(ctx, 'assistant', forbidden, true)),
      ).rejects.toMatchObject({ code: 'role_option_not_allowed' });
    }
    await expect(
      run((ctx) => setRoleOption(ctx, 'receptionist', 'clinical.history.read', true)),
    ).rejects.toMatchObject({ code: 'role_option_not_allowed' });
    const reception = await perms(db, receptionId);
    expect(reception.filter((p) => p.startsWith('clinical.'))).toEqual([]);
    expect(reception).toContain('finance.payment.record');
  });

  it('never queues a password hash for synchronisation, whatever the credential operation (T6.7)', async () => {
    const { db } = await openDb();
    const { device, adminId, dentistId } = await seed(db);
    const now = new Date('2026-12-21T11:00:00Z');
    await withCtx(db, device, dentistId, (ctx) =>
      changeOwnPassword(ctx, dentistId, DENTIST_PW, 'figuier-soleil-2027'),
    );
    await withCtx(db, device, adminId, (ctx) =>
      resetPassword(ctx, dentistId, 'temporaire-2026-xy'),
    );
    expect(await authenticate(db, device, 'dr.test', 'temporaire-2026-xy', now)).toMatchObject({
      ok: true,
    });
    const outbox = await db.selectFrom('sync_outbox').selectAll().execute();
    // Accounts, roles and the like are queued; credentials never are.
    expect(outbox.some((e) => e.entity_type === 'user_account')).toBe(true);
    expect(outbox.filter((e) => e.entity_type === 'user_credential')).toEqual([]);
    const dump = JSON.stringify(outbox);
    expect(dump).not.toMatch(/\$argon2/);
    expect(dump).not.toContain('password_hash');
    for (const e of outbox) expect(findSecretMaterial(JSON.parse(e.payload))).toBeNull();
    // The credential changes are still versioned and audited locally.
    const credentialAudit = await db
      .selectFrom('audit_log')
      .select('action')
      .where('entity_type', '=', 'user_credential')
      .execute();
    expect(credentialAudit.map((a) => a.action).sort()).toEqual([
      'user_credential.create',
      'user_credential.create',
      'user_credential.update',
      'user_credential.update',
    ]);
    const cred = await db
      .selectFrom('user_credential')
      .select('version')
      .where('user_id', '=', dentistId)
      .executeTakeFirstOrThrow();
    expect(cred.version).toBe(3);
  });

  it('resets, changes and forces password changes', async () => {
    const { db } = await openDb();
    const { device, adminId, dentistId } = await seed(db);
    const now = new Date('2026-12-21T11:00:00Z');
    expect(await authenticate(db, device, 'dr.test', DENTIST_PW, now)).toMatchObject({
      mustChangePassword: true,
    });
    await expect(
      withCtx(db, device, dentistId, (ctx) =>
        changeOwnPassword(ctx, dentistId, 'wrong-current-pw', 'figuier-soleil-2027'),
      ),
    ).rejects.toMatchObject({ code: 'invalid_credentials' });
    await withCtx(db, device, dentistId, (ctx) =>
      changeOwnPassword(ctx, dentistId, DENTIST_PW, 'figuier-soleil-2027'),
    );
    expect(await authenticate(db, device, 'dr.test', DENTIST_PW, now)).toMatchObject({ ok: false });
    expect(await authenticate(db, device, 'dr.test', 'figuier-soleil-2027', now)).toMatchObject({
      ok: true,
      mustChangePassword: false,
    });
    await withCtx(db, device, adminId, (ctx) =>
      resetPassword(ctx, dentistId, 'temporaire-2026-xy'),
    );
    expect(await authenticate(db, device, 'dr.test', 'temporaire-2026-xy', now)).toMatchObject({
      ok: true,
      mustChangePassword: true,
    });
  });
});
