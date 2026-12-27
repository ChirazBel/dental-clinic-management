import { randomBytes } from 'node:crypto';
import { readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DataProtectionStatus, IpcResult } from '../shared/ipc';
import { IPC_CHANNELS as C, RECOVERY_MODE_CHANNELS as R } from '../shared/ipc';
import { BackupService } from './backup/backup-service';
import { memoryThrottle, RestoreService } from './backup/restore-service';
import { readJournal } from './backup/restore-journal';
import { openDatabase } from './db/connection';
import { NULL_DIAGNOSTIC_LOG } from './diagnostics';
import { createIpcDispatcher, type AccessGuard } from './ipc-dispatch';
import {
  AppModeState,
  FileHandles,
  firstRunRoutes,
  recoveryModeRoutes,
  restartGate,
} from './ipc-backup-routes';
import { createAccessGuard, ipcRoutes } from './ipc-routes';
import { configureTrustedOrigins, type IpcSender } from './security/navigation';
import { writeProtectedKeyFile } from './security/keystore';
import { verifyAuditChain } from './services/audit';
import { DeviceContext } from './services/device';
import { SessionManager } from './services/session-manager';
import { testBackupContext } from './test-fixtures/backup-context';
import { testSecurityProbe } from './test-fixtures/security-probe';
import { createClinicFixture } from './test-fixtures/clinic-fixture';
import { fakeOs } from './test-fixtures/fake-os';
import { useTempDir } from './test-utils';

const ADMIN_PW = 'corail-velo-lampe-29';
const RECEPTION_PW = 'palmier-orange-port';
const sender = (id: number): IpcSender => ({
  frameUrl: 'app://renderer/index.html#/',
  isMainFrame: true,
  isAppWindow: true,
  webContentsId: id,
});
const denied = (code: string) => ({ ok: false, error: { code } });

describe('backup and restore IPC', () => {
  const tempDir = useTempDir();

  async function harness() {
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
    const routes = ipcRoutes({
      db: local.db,
      device,
      appVersion: '0.0.0-test',
      keyProtection: 'os',
      sessions,
      guard,
      clock,
      backup,
      documentsDir: join(dataDir, 'documents'),
      security: testSecurityProbe(),
    });
    const dispatch = createIpcDispatcher(routes, NULL_DIAGNOSTIC_LOG, guard, {
      gate: restartGate(backup.mode),
    });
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
    return {
      local,
      dataDir,
      keyHex,
      backup,
      documentsDir: join(dataDir, 'documents'),
      call,
      value,
      responses,
      advance: (ms: number) => (now += ms),
    };
  }

  async function setUp(h: Awaited<ReturnType<typeof harness>>) {
    await h.value(1, C.setupSaveProfile, { nameFr: 'Cabinet Exemple' });
    await h.value(1, C.setupCreateAdministrator, {
      username: 'admin.test',
      displayName: 'Admin Test',
      password: ADMIN_PW,
      alsoDentist: false,
    });
    const issued = await h.value<{ keyId: string; code: string; confirmGroups: [number, number] }>(
      1,
      C.recoveryIssue,
    );
    const g = issued.code.split('-');
    await h.value(1, C.recoveryAcknowledge, issued.keyId, [
      g[issued.confirmGroups[0] - 1],
      g[issued.confirmGroups[1] - 1],
    ]);
    await h.value(1, C.setupComplete);
    await h.value(1, C.usersCreate, {
      username: 'accueil.test',
      displayName: 'Accueil',
      password: 'temporaire-accueil-1',
      roles: ['receptionist'],
    });
    return issued.code;
  }

  it('lets an administrator manage destinations and back up, and shows it on the dashboard', async () => {
    const h = await harness();
    const code = await setUp(h);
    // The code is shown once, at issue (by design); nothing after that may carry it.
    h.responses.length = 0;
    let status = await h.value<DataProtectionStatus>(1, C.dataProtectionStatus);
    expect(status.backup).toMatchObject({ state: 'critical', reason: 'no_destination' });

    // Cancelled dialog: nothing added.
    expect(await h.value(1, C.backupAddDestination, null)).toBeNull();
    const dest = tempDir();
    h.backup.dialogAnswers.folder = dest;
    const added = await h.value<{ id: string }>(1, C.backupAddDestination, 'Clé USB');
    // Stored as the canonical real path (on macOS the temp folder is under /private/var).
    expect(added).toMatchObject({
      label: 'Clé USB',
      path: realpathSync.native(dest),
      available: true,
    });
    // A path can never be passed by the renderer.
    expect(await h.call(1, C.backupAddDestination, dest, 'x')).toEqual(denied('invalid_input'));

    const results = await h.value<{ status: string }[]>(1, C.backupRunNow);
    expect(results).toEqual([expect.objectContaining({ status: 'verified' })]);
    expect(readdirSync(dest)).toHaveLength(1);
    const history = await h.value<{ id: string; status: string }[]>(1, C.backupHistory);
    expect(history[0]).toMatchObject({ status: 'verified', kind: 'manual' });
    expect(await h.value(1, C.backupVerify, history[0]!.id)).toBe('verified');
    status = await h.value<DataProtectionStatus>(1, C.dataProtectionStatus);
    expect(status.backup).toMatchObject({ state: 'ok', reason: 'none', configured: true });

    expect(await h.value(1, C.backupGetSchedule)).toEqual({ enabled: true, time: '13:00' });
    expect(await h.value(1, C.backupSetSchedule, { enabled: true, time: '19:30' })).toEqual({
      enabled: true,
      time: '19:30',
    });
    expect(await h.call(1, C.backupSetSchedule, { enabled: true, time: '7pm' })).toEqual(
      denied('invalid_input'),
    );

    // Removing a destination needs a fresh password confirmation.
    h.advance(6 * 60_000);
    expect(await h.call(1, C.backupRemoveDestination, added.id)).toEqual(denied('reauth_required'));
    await h.value(1, C.sessionReauth, ADMIN_PW);
    expect(await h.value(1, C.backupRemoveDestination, added.id)).toBeNull();

    // No response ever carried a key or the recovery code.
    const all = JSON.stringify(h.responses);
    expect(all).not.toContain(h.keyHex);
    expect(all).not.toContain(code);
    const bmk = await h.local.db.selectFrom('recovery_key').select('bmk').execute();
    for (const r of bmk) expect(all).not.toContain(r.bmk);
    await h.local.close();
  });

  it('refuses backup and restore operations to users without the permissions', async () => {
    const h = await harness();
    await setUp(h);
    await h.value(2, C.sessionLogin, 'accueil.test', 'temporaire-accueil-1');
    await h.value(2, C.sessionChangePassword, 'temporaire-accueil-1', RECEPTION_PW);
    for (const channel of [
      C.backupDestinations,
      C.backupRunNow,
      C.backupHistory,
      C.backupGetSchedule,
      C.restoreChooseFile,
    ]) {
      expect(await h.call(2, channel)).toEqual(denied('forbidden'));
    }
    // The dashboard summary itself is visible to every user.
    expect((await h.value<DataProtectionStatus>(2, C.dataProtectionStatus)).backup.state).toBe(
      'critical',
    );
    const denials = await h.local.db
      .selectFrom('audit_log')
      .select('details')
      .where('action', '=', 'auth.denied')
      .execute();
    expect(denials.length).toBe(5);
    await h.local.close();
  });

  it('restores through the administrator routes, then refuses everything until restart', async () => {
    const h = await harness();
    await setUp(h);
    const dest = tempDir();
    h.backup.dialogAnswers.folder = dest;
    await h.value(1, C.backupAddDestination, null);
    await h.value(1, C.backupRunNow);

    h.backup.dialogAnswers.file = join(dest, readdirSync(dest)[0]!);
    const chosen = await h.value<{ handle: string; fileName: string }>(1, C.restoreChooseFile);
    expect(chosen.fileName).toMatch(/\.dcmbackup$/);
    expect(JSON.stringify(chosen)).not.toContain(dest);
    // Handles are bound to the window that chose the file.
    await h.value(3, C.sessionLogin, 'admin.test', ADMIN_PW);
    expect(await h.call(3, C.restoreInspect, chosen.handle)).toEqual(denied('file_not_found'));
    expect(await h.value(1, C.restoreInspect, chosen.handle)).toMatchObject({
      compatible: true,
      needsRecoveryCode: false,
      sameClinic: true,
    });
    h.advance(6 * 60_000);
    expect(await h.call(1, C.restoreStart, chosen.handle, null, false)).toEqual(
      denied('reauth_required'),
    );
    await h.value(1, C.sessionReauth, ADMIN_PW);
    expect(await h.value(1, C.restoreStart, chosen.handle, null, false)).toEqual({
      restartRequired: true,
    });
    expect(readJournal(h.dataDir)).toMatchObject({ state: 'staged', entry_point: 'admin' });

    expect(await h.value(1, C.appMode)).toEqual({ mode: 'restart_required' });
    expect(await h.call(1, C.backupRunNow)).toEqual(denied('restart_required'));
    expect(await h.call(1, C.usersList)).toEqual(denied('restart_required'));
    expect(await h.call(1, C.sessionState)).toEqual(denied('restart_required'));
    expect(await h.value(1, C.appRestart)).toBeNull();
    expect(h.backup.restarts()).toBe(1);
    const staged = await h.local.db
      .selectFrom('audit_log')
      .select('action')
      .where('action', '=', 'restore.staged')
      .execute();
    expect(staged).toHaveLength(1);
    expect(await verifyAuditChain(h.local.db)).toMatchObject({ valid: true });
    await h.local.close();
  });

  it('restores during first-run setup with the recovery code of another installation', async () => {
    const source = tempDir();
    const fixture = await createClinicFixture(source, randomBytes(32).toString('hex'));
    const dest = tempDir();
    const service = new BackupService({
      db: fixture.local.db,
      raw: fixture.local.raw,
      dbKeyHex: fixture.keyHex,
      dataDir: source,
      device: fixture.device,
      appVersion: '0.0.0-test',
    });
    await service.addDestination(null, { path: dest });
    await service.run({ kind: 'manual', userId: null });
    await fixture.local.close();

    const h = await harness();
    expect(await h.value(1, C.appMode)).toEqual({ mode: 'normal', restore: null });
    expect(await h.call(1, C.appRestart)).toEqual(denied('restart_not_required'));
    h.backup.dialogAnswers.file = join(dest, readdirSync(dest)[0]!);
    const chosen = await h.value<{ handle: string }>(1, C.setupRestoreChooseFile);
    expect(await h.value(1, C.setupRestoreInspect, chosen.handle)).toMatchObject({
      needsRecoveryCode: true,
      sameClinic: null,
    });
    expect(await h.call(1, C.setupRestoreStart, chosen.handle, null, false)).toEqual(
      denied('recovery_code_required'),
    );
    expect(await h.call(1, C.setupRestoreStart, chosen.handle, 'WRONG-CODE', false)).toEqual(
      denied('invalid_code'),
    );
    expect(
      await h.value(
        1,
        C.setupRestoreStart,
        chosen.handle,
        fixture.recoveryCode.toLowerCase(),
        false,
      ),
    ).toEqual({ restartRequired: true });
    expect(readJournal(h.dataDir)).toMatchObject({ entry_point: 'setup' });
    await h.local.close();
  }, 30_000);

  it('serves only the recovery routes in recovery mode; every other channel says so', async () => {
    configureTrustedOrigins({ devServerUrl: null });
    const source = tempDir();
    const fixture = await createClinicFixture(source, randomBytes(32).toString('hex'));
    const dest = tempDir();
    const service = new BackupService({
      db: fixture.local.db,
      raw: fixture.local.raw,
      dbKeyHex: fixture.keyHex,
      dataDir: source,
      device: fixture.device,
      appVersion: '0.0.0-test',
    });
    await service.addDestination(null, { path: dest });
    await service.run({ kind: 'manual', userId: null });
    await fixture.local.close();

    const dataDir = tempDir();
    const mode = new AppModeState({ mode: 'recovery', reason: 'database_unreadable' });
    let restarts = 0;
    const routes = recoveryModeRoutes({
      restore: new RestoreService({
        dataDir,
        os: fakeOs(),
        allowInsecureDevKey: false,
        current: null,
        throttle: memoryThrottle(),
      }),
      dialogs: {
        chooseFolder: () => Promise.resolve(null),
        chooseBackupFile: () => Promise.resolve(join(dest, readdirSync(dest)[0]!)),
        chooseDocument: () => Promise.resolve(null),
      },
      mode,
      restart: () => (restarts += 1),
      files: new FileHandles(),
    });
    expect(Object.keys(routes).sort()).toEqual(
      [...new Set([...Object.values(C), R.chooseFile, R.inspect, R.restore])].sort(),
    );
    const guard: AccessGuard = {
      setupState: () => Promise.resolve({ hasUsers: false, complete: false }),
      current: () => Promise.resolve(null),
      hasSession: () => false,
      denied: () => Promise.resolve(),
    };
    const dispatch = createIpcDispatcher(routes, NULL_DIAGNOSTIC_LOG, guard, {
      gate: restartGate(mode),
    });
    const call = (channel: string, ...args: unknown[]) => dispatch(channel, sender(1), args);
    for (const channel of [
      C.usersList,
      C.sessionState,
      C.backupRunNow,
      C.restoreStart,
      C.setupRestoreStart,
      C.recoveryIssue,
      C.dataProtectionStatus,
    ]) {
      expect(await call(channel)).toEqual(denied('recovery_mode'));
    }
    expect(await call(C.appMode)).toEqual({
      ok: true,
      value: { mode: 'recovery', reason: 'database_unreadable' },
    });
    const chosen = (await call(R.chooseFile)) as IpcResult<{ handle: string }>;
    if (!chosen.ok) throw new Error('choose');
    expect(await call(R.restore, chosen.value.handle, fixture.recoveryCode, false)).toEqual({
      ok: true,
      value: { restartRequired: true },
    });
    expect(await call(R.inspect, chosen.value.handle)).toEqual(denied('restart_required'));
    expect(await call(C.appRestart)).toEqual({ ok: true, value: null });
    expect(restarts).toBe(1);
  }, 30_000);

  it('first start (T2.32): only the mode, restart and defaults answer until the key is verified', async () => {
    configureTrustedOrigins({ devServerUrl: null });
    const mode = new AppModeState({ mode: 'preparing' });
    let restarts = 0;
    const routes = firstRunRoutes({ mode, restart: () => (restarts += 1) });
    expect(Object.keys(routes).sort()).toEqual([...new Set(Object.values(C))].sort());
    const guard: AccessGuard = {
      setupState: () => Promise.resolve({ hasUsers: false, complete: false }),
      current: () => Promise.resolve(null),
      hasSession: () => false,
      denied: () => Promise.resolve(),
    };
    const dispatch = createIpcDispatcher(routes, NULL_DIAGNOSTIC_LOG, guard);
    const call = (channel: string, ...args: unknown[]) => dispatch(channel, sender(1), args);
    for (const channel of [
      C.systemStatus,
      C.setupSaveProfile,
      C.setupCreateAdministrator,
      C.setupComplete,
      C.sessionState,
      C.usersList,
      C.backupRunNow,
      C.setupRestoreStart,
      C.dataProtectionStatus,
    ]) {
      expect(await call(channel)).toEqual(denied('first_run_pending'));
    }
    expect(await call(C.appMode)).toEqual({ ok: true, value: { mode: 'preparing' } });
    expect((await call(C.preferencesGet)) as IpcResult<unknown>).toMatchObject({ ok: true });
    mode.set({ mode: 'first_run_failed', reason: 'key_not_persisted' });
    expect(await call(C.appMode)).toEqual({
      ok: true,
      value: { mode: 'first_run_failed', reason: 'key_not_persisted' },
    });
    expect(await call(C.appRestart)).toEqual({ ok: true, value: null });
    expect(restarts).toBe(1);
  });
});
