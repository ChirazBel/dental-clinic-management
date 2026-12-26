/**
 * Audit log viewer (T2.10), security overview and clinic profile (T2.27) through the real
 * dispatcher: permissions, re-validation of input, what is recorded, and what never leaves the
 * main process. Synthetic data only.
 */
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  AuditFilterOptions,
  AuditListResult,
  AuditVerificationView,
  ClinicProfile,
  IpcResult,
  SecurityStatusView,
} from '../shared/ipc';
import { IPC_CHANNELS as C } from '../shared/ipc';
import { openDatabase } from './db/connection';
import { NULL_DIAGNOSTIC_LOG } from './diagnostics';
import { createIpcDispatcher } from './ipc-dispatch';
import { createAccessGuard, ipcRoutes } from './ipc-routes';
import { writeProtectedKeyFile, type KeyProtection } from './security/keystore';
import type { OsProtectionAssessment } from './security/os-protection';
import { ARGON2_PARAMS, PASSWORD_MIN_LENGTH } from './security/passwords';
import { DeviceContext } from './services/device';
import { IDLE_LOCK_MS, MAX_SESSION_MS, SessionManager } from './services/session-manager';
import { configureTrustedOrigins, type IpcSender } from './security/navigation';
import { testBackupContext } from './test-fixtures/backup-context';
import { fakeOs } from './test-fixtures/fake-os';
import { testSecurityProbe } from './test-fixtures/security-probe';
import { useTempDir } from './test-utils';

const ADMIN_PW = 'corail-velo-lampe-29';
const DENTIST_PW = 'olivier-sable-phare-7';
const sender = (id: number): IpcSender => ({
  frameUrl: 'app://renderer/index.html#/',
  isMainFrame: true,
  isAppWindow: true,
  webContentsId: id,
});
const denied = (code: string) => ({ ok: false, error: { code } });

describe(
  'administration IPC: audit log, security overview, clinic profile',
  { timeout: 60_000 },
  () => {
    const tempDir = useTempDir();

    async function harness(
      options: { assessment?: OsProtectionAssessment; keyProtection?: KeyProtection } = {},
    ) {
      configureTrustedOrigins({ devServerUrl: null });
      const dataDir = tempDir();
      const keyHex = randomBytes(32).toString('hex');
      await writeProtectedKeyFile({
        file: join(dataDir, 'keystore.json'),
        hex: keyHex,
        os: fakeOs(),
        allowInsecureDevKey: false,
      });
      const local = await openDatabase({ file: join(dataDir, 'clinic.db'), keyHex });
      const device = await DeviceContext.load(local.db);
      let now = new Date('2026-12-21T08:00:00Z').getTime();
      const clock = () => new Date(now);
      const sessions = new SessionManager(local.db, device, clock);
      const guard = createAccessGuard(local.db, device, sessions, clock);
      const backup = testBackupContext({
        db: local.db,
        raw: local.raw,
        keyHex,
        device,
        dataDir,
        clock,
      });
      const probe = testSecurityProbe(options.assessment ?? { usable: true }, {
        platform: 'darwin',
        databaseFile: join(dataDir, 'clinic.db'),
      });
      const dispatch = createIpcDispatcher(
        ipcRoutes({
          db: local.db,
          device,
          appVersion: '0.0.0-test',
          keyProtection: options.keyProtection ?? 'os',
          sessions,
          guard,
          clock,
          backup,
          documentsDir: join(dataDir, 'documents'),
          security: probe,
        }),
        NULL_DIAGNOSTIC_LOG,
        guard,
      );
      const responses: unknown[] = [];
      const call = async <T = unknown>(win: number, channel: string, ...args: unknown[]) => {
        const r = (await dispatch(channel, sender(win), args)) as IpcResult<T>;
        responses.push(r);
        return r;
      };
      const value = async <T = unknown>(win: number, channel: string, ...args: unknown[]) => {
        const r = await call<T>(win, channel, ...args);
        if (!r.ok) throw new Error(`${channel}: ${r.error.code}`);
        return r.value;
      };

      // A configured clinic: administrator (window 1), dentist (window 2), one backup.
      await value(1, C.setupSaveProfile, { nameFr: 'Cabinet Exemple' });
      await value(1, C.setupCreateAdministrator, {
        username: 'admin.test',
        displayName: 'Admin Test',
        password: ADMIN_PW,
        alsoDentist: false,
      });
      const issued = await value<{ keyId: string; code: string; confirmGroups: [number, number] }>(
        1,
        C.recoveryIssue,
      );
      const g = issued.code.split('-');
      await value(1, C.recoveryAcknowledge, issued.keyId, [
        g[issued.confirmGroups[0] - 1],
        g[issued.confirmGroups[1] - 1],
      ]);
      await value(1, C.setupComplete);
      await value(1, C.usersCreate, {
        username: 'dentiste.test',
        displayName: 'Dentiste',
        password: 'temporaire-dentiste-1',
        roles: ['dentist'],
      });
      await value(2, C.sessionLogin, 'dentiste.test', 'temporaire-dentiste-1');
      await value(2, C.sessionChangePassword, 'temporaire-dentiste-1', DENTIST_PW);
      backup.dialogAnswers.folder = tempDir();
      await value(1, C.backupAddDestination, 'Clé USB');
      await value(1, C.backupRunNow);
      // The recovery code is shown once, at issue (by design); nothing after that may carry it.
      responses.length = 0;
      return {
        local,
        keyHex,
        probe,
        call,
        value,
        responses,
        recoveryCode: issued.code,
        backups: backup.backups,
        advance: (ms: number) => (now += ms),
      };
    }

    it('lets an administrator browse the audit log, with no hash, key or raw details', async () => {
      const h = await harness();
      const page = await h.value<AuditListResult>(1, C.auditList, { limit: 5 });
      expect(page.entries).toHaveLength(5);
      expect(page.nextBefore).toBe(page.entries[4]!.seq);
      const next = await h.value<AuditListResult>(1, C.auditList, {
        limit: 100,
        before: page.nextBefore,
      });
      expect(next.entries.every((e) => e.seq < page.nextBefore!)).toBe(true);
      const all = [...page.entries, ...next.entries];
      expect(all.map((e) => e.action)).toEqual(
        expect.arrayContaining(['auth.login', 'backup.created', 'recovery.code_acknowledged']),
      );

      // Everything the application itself wrote is shown: nothing it writes is withheld.
      expect(all.filter((e) => e.withheld > 0)).toEqual([]);

      const backups = await h.value<AuditListResult>(1, C.auditList, { group: 'backup' });
      expect(backups.entries.map((e) => e.action)).toEqual([
        'backup.created',
        'backup.destination_added',
      ]);
      expect(Object.keys(backups.entries[0]!.details)).not.toContain('anchors_sha256');

      const filters = await h.value<AuditFilterOptions>(1, C.auditFilters);
      expect(filters.users.map((u) => u.username).sort()).toEqual(['admin.test', 'dentiste.test']);
      expect(filters.devices).toEqual([filters.currentDeviceId]);

      // Input is validated again in the main process.
      for (const bad of [
        { limit: 1000 },
        { userId: 'admin' },
        { group: 'all' },
        { from: 'hier' },
      ]) {
        expect(await h.call(1, C.auditList, bad)).toMatchObject({
          ok: false,
          error: { code: 'invalid_input' },
        });
      }

      const text = JSON.stringify(h.responses);
      const hashes = h.local.raw.prepare('select hash from audit_log').all() as { hash: string }[];
      for (const { hash } of hashes) expect(text).not.toContain(hash);
      expect(text).not.toContain(h.keyHex);
      expect(text).not.toContain(h.recoveryCode);
      const keys = await h.local.db.selectFrom('recovery_key').select(['bmk']).execute();
      for (const k of keys) expect(text).not.toContain(k.bmk);
      expect(text).not.toMatch(/\$argon2id\$/);
      expect(text).not.toContain(ADMIN_PW);
      await h.local.close();
    });

    it('verifies the log against the backup on demand and records only that verification', async () => {
      const h = await harness();
      const count = () =>
        (
          h.local.raw
            .prepare(`select count(*) as n from audit_log where action = 'audit.verified'`)
            .get() as {
            n: number;
          }
        ).n;
      // Viewing records nothing (decision 3).
      await h.value(1, C.auditList, {});
      await h.value(1, C.auditFilters);
      expect(count()).toBe(0);

      const result = await h.value<AuditVerificationView>(1, C.auditVerify);
      expect(result).toMatchObject({
        status: 'intact',
        problem: null,
        files: { checked: 1, confirmed: 1, damaged: 0, missing: 0 },
      });
      expect(count()).toBe(1);
      const entry = (await h.value<AuditListResult>(1, C.auditList, { group: 'audit' }))
        .entries[0]!;
      expect(entry).toMatchObject({
        action: 'audit.verified',
        user: { username: 'admin.test' },
        details: { result: 'intact', files_confirmed: 1 },
        withheld: 0,
      });

      // Tampering is reported to the administrator, as codes.
      h.local.raw.exec('drop trigger audit_log_no_update;');
      h.local.raw.exec(
        `update audit_log set occurred_at = '2020-01-01T00:00:00.000Z' where action = 'auth.login'`,
      );
      const broken = await h.value<AuditVerificationView>(1, C.auditVerify);
      expect(broken).toMatchObject({ status: 'broken', problem: 'hash_mismatch' });
      expect(JSON.stringify(broken)).not.toMatch(/[0-9a-f]{64}/);
      expect(count()).toBe(2);
      await h.local.close();
    });

    it('never runs a verification during a backup, a backup during a verification, or two at once (M3)', async () => {
      const h = await harness();
      const busy = { ok: false, error: { code: 'busy' } };
      // A backup in progress: the folders change, so the verification is refused, not run.
      const backingUp = h.backups.run({ kind: 'manual', userId: null });
      expect(await h.call(1, C.auditVerify)).toEqual(busy);
      await backingUp;
      // Two verifications at once: one runs, the other is refused.
      const both = await Promise.all([h.call(1, C.auditVerify), h.call(1, C.auditVerify)]);
      expect(both.filter((r) => r.ok)).toHaveLength(1);
      expect(both.filter((r) => !r.ok)).toEqual([busy]);
      // A verification in progress: manual and scheduled backups wait.
      let release: () => void = () => undefined;
      const reading = h.backups.whileNoBackupRuns(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      expect(await h.call(1, C.backupRunNow)).toMatchObject(busy);
      expect(await h.backups.runScheduledIfDue()).toBeNull();
      release();
      await reading;
      expect((await h.call(1, C.backupRunNow)).ok).toBe(true);
      await h.local.close();
    });

    it('refuses the audit log and the security overview to other roles, and records the refusal', async () => {
      const h = await harness();
      for (const [channel, args] of [
        [C.auditList, [{}]],
        [C.auditFilters, []],
        [C.auditVerify, []],
        [C.securityStatus, []],
      ] as const) {
        expect(await h.call(2, channel, ...args)).toEqual(denied('forbidden'));
      }
      const refusals = await h.value<AuditListResult>(1, C.auditList, { group: 'auth' });
      const channels = refusals.entries
        .filter((e) => e.action === 'auth.denied')
        .map((e) => e.details['channel']);
      expect(channels).toEqual(
        expect.arrayContaining([C.auditList, C.auditFilters, C.auditVerify, C.securityStatus]),
      );
      // A locked administrator session cannot use them either.
      await h.value(1, C.sessionLock);
      expect(await h.call(1, C.auditVerify)).toMatchObject({ ok: false });
      expect(await h.call(1, C.securityStatus)).toMatchObject({ ok: false });
      await h.local.close();
    });

    it('shows the security configuration in force, read from the running code and the OS', async () => {
      const h = await harness();
      const status = await h.value<SecurityStatusView>(1, C.securityStatus);
      expect(status.policy).toEqual({
        passwordMinLength: PASSWORD_MIN_LENGTH,
        passwordMaxLength: 128,
        passwordHashing: {
          algorithm: 'argon2id',
          memoryKiB: ARGON2_PARAMS.memoryCost,
          iterations: ARGON2_PARAMS.timeCost,
          parallelism: ARGON2_PARAMS.parallelism,
        },
        lockout: { failedAttempts: 5, firstLockMinutes: 1, maxLockMinutes: 30 },
        idleLockMinutes: IDLE_LOCK_MS / 60_000,
        maxSessionHours: MAX_SESSION_MS / 3_600_000,
        reauthWindowMinutes: 5,
      });
      expect(status.policy.idleLockMinutes).toBe(5);
      expect(status.policy.maxSessionHours).toBe(12);
      // The configured cipher, and the files on disk: encrypted, WAL included (M1).
      expect(status.database.cipher).toBe('sqlcipher');
      expect(status.database.atRest).toEqual({ encrypted: true, wal: 'present' });
      expect(status.keyProtection).toMatchObject({
        mode: 'os',
        store: 'macos_keychain',
        check: { usable: true },
      });
      // The OS was asked now, not at startup.
      expect(h.probe.calls).toBe(1);
      await h.value(1, C.securityStatus);
      expect(h.probe.calls).toBe(2);
      expect(status.launchGuard).toEqual({ enforced: true });
      expect(status.recovery).toMatchObject({ configured: true, acknowledged: true });
      expect(status.accounts).toEqual({
        active: 2,
        administrators: 1,
        locked: 0,
        mustChangePassword: 0,
      });
      expect(status.lastAuditVerification).toBeNull();
      await h.value(1, C.auditVerify);
      expect(
        (await h.value<SecurityStatusView>(1, C.securityStatus)).lastAuditVerification,
      ).toMatchObject({
        result: 'intact',
        by: { username: 'admin.test' },
      });

      const text = JSON.stringify(h.responses);
      expect(text).not.toContain(h.keyHex);
      expect(text).not.toContain(h.recoveryCode);
      expect(text).not.toMatch(/[0-9a-f]{64}/);
      await h.local.close();
    });

    it('reports a failed OS protection check, and the development key store, as they are', async () => {
      const weak = await harness({ assessment: { usable: false, reason: 'public_key' } });
      expect(
        (await weak.value<SecurityStatusView>(1, C.securityStatus)).keyProtection.check,
      ).toEqual({
        usable: false,
        reason: 'public_key',
      });
      await weak.local.close();
      const dev = await harness({ keyProtection: 'insecure-dev' });
      const status = await dev.value<SecurityStatusView>(1, C.securityStatus);
      expect(status.keyProtection).toMatchObject({
        mode: 'insecure-dev',
        store: 'development_file',
        check: { usable: false, reason: 'insecure_development_key' },
      });
      // The development key store is never probed as if it were the OS.
      expect(dev.probe.calls).toBe(0);
      await dev.local.close();
    });

    it('has no write path: the security overview takes no argument and changes nothing', async () => {
      const h = await harness();
      const before = h.local.raw.prepare('select count(*) as n from audit_log').get() as {
        n: number;
      };
      expect(await h.call(1, C.securityStatus, { idleLockMinutes: 60 })).toMatchObject({
        ok: false,
        error: { code: 'invalid_input' },
      });
      await h.value(1, C.securityStatus);
      const after = h.local.raw.prepare('select count(*) as n from audit_log').get() as {
        n: number;
      };
      expect(after.n).toBe(before.n);
      await h.local.close();
    });

    it('lets an administrator edit the clinic profile; it is versioned and audited by field name', async () => {
      const h = await harness();
      const saved = await h.value<ClinicProfile>(1, C.clinicProfileSave, {
        nameFr: 'Cabinet Exemple',
        city: 'Sfax',
        phone: '+216 70 000 000',
        email: 'contact@example.test',
      });
      expect(saved).toMatchObject({ nameFr: 'Cabinet Exemple', city: 'Sfax' });
      expect(await h.value(2, C.clinicProfileGet)).toMatchObject({ city: 'Sfax' });
      const changes = await h.value<AuditListResult>(1, C.auditList, {
        entityType: 'clinic_profile',
      });
      const update = changes.entries.find((e) => e.action === 'clinic_profile.update')!;
      expect(update.user?.username).toBe('admin.test');
      expect(update.details['fields']).toEqual(expect.arrayContaining(['city', 'phone', 'email']));
      // Field names only: the values are not in the audit log.
      const raw = h.local.raw
        .prepare(`select details from audit_log where action = 'clinic_profile.update'`)
        .all() as { details: string }[];
      for (const r of raw) {
        expect(r.details).not.toContain('Sfax');
        expect(r.details).not.toContain('contact@example.test');
      }

      // Other roles may read it (letterheads) but not change it; invalid input is refused.
      expect(await h.call(2, C.clinicProfileSave, { city: 'Tunis' })).toEqual(denied('forbidden'));
      expect(await h.call(1, C.clinicProfileSave, { email: 'not-an-email' })).toMatchObject({
        ok: false,
        error: { code: 'invalid_input' },
      });
      expect(await h.call(1, C.clinicProfileSave, { phone: 'call me' })).toMatchObject({
        ok: false,
        error: { code: 'invalid_input' },
      });
      expect(await h.value(1, C.clinicProfileGet)).toMatchObject({ city: 'Sfax' });
      await h.local.close();
    });
  },
);
