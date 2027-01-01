import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChosenDocument, DocumentContent, DocumentView } from '../shared/documents';
import type { IpcResult, SessionView } from '../shared/ipc';
import { IPC_CHANNELS as C } from '../shared/ipc';
import type { LocalDatabase } from './db/connection';
import { NULL_DIAGNOSTIC_LOG } from './diagnostics';
import { createIpcDispatcher } from './ipc-dispatch';
import { createAccessGuard, ipcRoutes } from './ipc-routes';
import { configureTrustedOrigins, type IpcSender } from './security/navigation';
import { verifyAuditChain } from './services/audit';
import { DeviceContext } from './services/device';
import { SessionManager } from './services/session-manager';
import { testBackupContext } from './test-fixtures/backup-context';
import { testSecurityProbe } from './test-fixtures/security-probe';
import { syntheticPng } from './test-fixtures/synthetic-documents';
import { patientData } from './test-fixtures/synthetic-patients';
import { TEST_KEY, useTempDir, useTestDatabase } from './test-utils';

// Synthetic accounts only.
const ADMIN_PW = 'corail-velo-lampe-29';
const RECEPTION_TEMP = 'temporaire-accueil-1';
const RECEPTION_PW = 'palmier-orange-port';

function windowSender(id: number): IpcSender {
  return {
    frameUrl: 'app://renderer/index.html#/',
    isMainFrame: true,
    isAppWindow: true,
    webContentsId: id,
  };
}

async function harness(openDb: () => Promise<LocalDatabase>, dataDir: () => string) {
  const dir = dataDir();
  configureTrustedOrigins({ devServerUrl: null });
  const { db, raw } = await openDb();
  const device = await DeviceContext.load(db);
  let now = new Date('2026-12-21T08:00:00Z').getTime();
  const clock = () => new Date(now);
  const sessions = new SessionManager(db, device, clock);
  const guard = createAccessGuard(db, device, sessions, clock);
  const backup = testBackupContext({
    db,
    raw,
    keyHex: TEST_KEY,
    device,
    dataDir: dir,
    clock,
  });
  const dispatch = createIpcDispatcher(
    ipcRoutes({
      db,
      device,
      appVersion: '0.0.0-test',
      keyProtection: 'insecure-dev',
      sessions,
      guard,
      clock,
      backup,
      documentsDir: join(dir, 'documents'),
      security: testSecurityProbe(),
    }),
    NULL_DIAGNOSTIC_LOG,
    guard,
  );
  const call = <T = unknown>(win: number, channel: string, ...args: unknown[]) =>
    dispatch(channel, windowSender(win), args) as Promise<IpcResult<T>>;
  const value = async <T = unknown>(win: number, channel: string, ...args: unknown[]) => {
    const r = await call<T>(win, channel, ...args);
    if (!r.ok) throw new Error(`${channel}: ${r.error.code}`);
    return r.value;
  };
  const state = (win: number) => value<SessionView>(win, C.sessionState);
  const advance = (ms: number) => {
    now += ms;
  };
  return { db, sessions, call, value, state, advance, backup, dir };
}

const denied = (code: string) => ({ ok: false, error: { code } });

async function completeSetup(h: Awaited<ReturnType<typeof harness>>) {
  await h.value(1, C.setupSaveProfile, { nameFr: 'Cabinet Exemple' });
  await h.value(1, C.setupCreateAdministrator, {
    username: 'admin.test',
    displayName: 'Admin Test',
    password: ADMIN_PW,
    alsoDentist: true,
  });
  const issued = await h.value<{ keyId: string; code: string; confirmGroups: [number, number] }>(
    1,
    C.recoveryIssue,
  );
  const groups = issued.code.split('-');
  await h.value(1, C.recoveryAcknowledge, issued.keyId, [
    groups[issued.confirmGroups[0] - 1],
    groups[issued.confirmGroups[1] - 1],
  ]);
  await h.value(1, C.setupComplete);
  return issued;
}

describe('IPC routes with sessions and permissions', () => {
  const openDb = useTestDatabase();
  const tempDir = useTempDir();

  it('runs first-run setup once and closes it afterwards (S4)', async () => {
    const h = await harness(openDb, tempDir);
    expect(await h.state(1)).toMatchObject({ status: 'setup', setupStep: 'profile', user: null });
    expect(await h.call(1, C.sessionLogin, 'admin.test', ADMIN_PW)).toEqual(
      denied('setup_required'),
    );
    expect(await h.call(1, C.usersList)).toEqual(denied('not_authenticated'));
    // The administrator step requires the clinic profile first.
    expect(
      await h.call(1, C.setupCreateAdministrator, {
        username: 'admin.test',
        displayName: 'Admin',
        password: ADMIN_PW,
        alsoDentist: false,
      }),
    ).toEqual(denied('setup_required'));

    await h.value(1, C.setupSaveProfile, { nameFr: 'Cabinet Exemple' });
    // A weak password is refused with the policy issues.
    expect(
      await h.call(1, C.setupCreateAdministrator, {
        username: 'admin.test',
        displayName: 'Admin',
        password: 'admin.test-123',
        alsoDentist: false,
      }),
    ).toEqual({ ok: false, error: { code: 'password_policy', issues: ['contains_username'] } });
    await h.value(1, C.setupCreateAdministrator, {
      username: 'admin.test',
      displayName: 'Admin Test',
      password: ADMIN_PW,
      alsoDentist: true,
    });
    const afterAdmin = await h.state(1);
    expect(afterAdmin).toMatchObject({ status: 'active', setupStep: 'recovery' });
    expect(afterAdmin.user?.roles).toEqual(['administrator', 'dentist']);

    // Normal administration is closed until the recovery code is confirmed.
    expect(await h.call(1, C.usersList)).toEqual(denied('setup_required'));
    expect(await h.call(1, C.setupComplete)).toEqual(denied('recovery_not_acknowledged'));
    const issued = await h.value<{ keyId: string; code: string; confirmGroups: [number, number] }>(
      1,
      C.recoveryIssue,
    );
    expect(await h.call(1, C.recoveryAcknowledge, issued.keyId, ['000000', '000000'])).toEqual(
      denied('confirmation_mismatch'),
    );
    const groups = issued.code.split('-');
    await h.value(1, C.recoveryAcknowledge, issued.keyId, [
      groups[issued.confirmGroups[0] - 1],
      groups[issued.confirmGroups[1] - 1],
    ]);
    await h.value(1, C.setupComplete);
    expect(await h.state(1)).toMatchObject({ status: 'active', setupStep: 'complete' });

    // Setup can never be re-run, from this window or another one.
    for (const win of [1, 2]) {
      expect(await h.call(win, C.setupSaveProfile, { nameFr: 'Autre' })).toEqual(
        denied('setup_complete'),
      );
      expect(
        await h.call(win, C.setupCreateAdministrator, {
          username: 'intrus',
          displayName: 'X',
          password: 'mot-de-passe-long-1',
          alsoDentist: false,
        }),
      ).toEqual(denied('setup_complete'));
    }
    expect(await verifyAuditChain(h.db)).toMatchObject({ valid: true });
  });

  it('creates exactly one first administrator under concurrent calls (S6)', async () => {
    const h = await harness(openDb, tempDir);
    await h.value(1, C.setupSaveProfile, { nameFr: 'Cabinet Exemple' });
    const attempt = (win: number, username: string) =>
      h.call(win, C.setupCreateAdministrator, {
        username,
        displayName: username,
        password: ADMIN_PW,
        alsoDentist: false,
      });
    const results = await Promise.all([attempt(1, 'premier.admin'), attempt(2, 'second.admin')]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.error.code)).toEqual([
      'setup_complete',
    ]);
    expect(await h.db.selectFrom('user_account').select('id').execute()).toHaveLength(1);
  });

  it('lets an administrator lift a login lock (S3)', async () => {
    const h = await harness(openDb, tempDir);
    await completeSetup(h);
    const { id } = await h.value<{ id: string }>(1, C.usersCreate, {
      username: 'accueil.test',
      displayName: 'Accueil',
      password: RECEPTION_TEMP,
      roles: ['receptionist'],
    });
    for (let i = 0; i < 5; i++) await h.call(2, C.sessionLogin, 'accueil.test', 'not-the-password');
    expect(await h.value(2, C.sessionLogin, 'accueil.test', RECEPTION_TEMP)).toMatchObject({
      code: 'locked',
    });
    const users = await h.value<{ username: string; lockedUntil: string | null }[]>(1, C.usersList);
    expect(users.find((u) => u.username === 'accueil.test')?.lockedUntil).not.toBeNull();
    await h.value(1, C.usersUnlock, id);
    expect(await h.value(2, C.sessionLogin, 'accueil.test', RECEPTION_TEMP)).toMatchObject({
      ok: true,
    });
    const audit = await h.db
      .selectFrom('audit_log')
      .select('entity_id')
      .where('action', '=', 'auth.unlocked_by_admin')
      .execute();
    expect(audit).toEqual([{ entity_id: id }]);
  });

  it('enforces roles in the main process and audits refusals (S5, S6)', async () => {
    const h = await harness(openDb, tempDir);
    await completeSetup(h);
    const { id: receptionId } = await h.value<{ id: string }>(1, C.usersCreate, {
      username: 'accueil.test',
      displayName: 'Accueil',
      password: RECEPTION_TEMP,
      roles: ['receptionist'],
    });

    // Window 2 is another window: it does not share window 1's session.
    expect(await h.state(2)).toMatchObject({ status: 'anonymous', user: null });
    expect(await h.call(2, C.usersList)).toEqual(denied('not_authenticated'));

    expect(await h.value(2, C.sessionLogin, 'accueil.test', RECEPTION_TEMP)).toEqual({
      ok: true,
      mustChangePassword: true,
    });
    expect(await h.call(2, C.sessionLogin, 'accueil.test', RECEPTION_TEMP)).toEqual(
      denied('already_authenticated'),
    );
    expect(await h.call(2, C.dataProtectionStatus)).toEqual(denied('password_change_required'));
    await h.value(2, C.sessionChangePassword, RECEPTION_TEMP, RECEPTION_PW);
    const reception = await h.state(2);
    expect(reception.user?.permissions.filter((p) => p.startsWith('clinical.'))).toEqual([]);
    expect(reception.user?.permissions).toContain('finance.payment.record');

    // The dashboard card is visible to everyone; administration is not.
    expect(await h.call(2, C.dataProtectionStatus)).toMatchObject({ ok: true });
    for (const [channel, args] of [
      [C.usersList, []],
      [C.roleOptionsList, []],
      [C.clinicProfileSave, [{ nameFr: 'Renommé' }]],
      [C.recoveryIssue, []],
      [C.usersSetStatus, [receptionId, 'disabled']],
    ] as const) {
      expect(await h.call(2, channel, ...args)).toEqual(denied('forbidden'));
    }
    const refusals = await h.db
      .selectFrom('audit_log')
      .select(['user_id', 'details'])
      .where('action', '=', 'auth.denied')
      .execute();
    expect(refusals).toHaveLength(5);
    expect(refusals.every((r) => r.user_id === receptionId)).toBe(true);
    expect(refusals[0]!.details).toContain('admin.users');

    // Disabling the account ends its session at once.
    await h.value(1, C.usersSetStatus, receptionId, 'disabled');
    expect(await h.state(2)).toMatchObject({ status: 'anonymous' });
    expect(await h.value(2, C.sessionLogin, 'accueil.test', RECEPTION_PW)).toEqual({
      ok: false,
      code: 'invalid_credentials',
    });
  });

  it('adds a chosen document through an opaque handle of the window that chose it', async () => {
    const h = await harness(openDb, tempDir);
    await completeSetup(h);
    const { id: colleague } = await h.value<{ id: string }>(1, C.usersCreate, {
      username: 'dentiste.test',
      displayName: 'Dr Test',
      password: RECEPTION_TEMP,
      roles: ['dentist'],
    });
    expect(colleague).toBeTruthy();
    await h.value(2, C.sessionLogin, 'dentiste.test', RECEPTION_TEMP);
    await h.value(2, C.sessionChangePassword, RECEPTION_TEMP, RECEPTION_PW);
    const { patient } = await h.value<{ patient: { id: string } }>(
      1,
      C.patientsCreate,
      patientData({}),
      { confirmedNew: true },
    );

    expect(await h.value(1, C.documentsChoose)).toBeNull(); // cancelled
    const path = join(tempDir(), 'image inventée.png');
    const content = syntheticPng();
    writeFileSync(path, content);
    h.backup.dialogAnswers.document = path;
    const chosen = await h.value<ChosenDocument>(1, C.documentsChoose);
    expect(chosen).toEqual({
      handle: expect.stringMatching(/^[0-9a-f]{32}$/) as string,
      fileName: 'image inventée.png',
      type: 'image/png',
      size: content.length,
    });

    const input = { category: 'photo', title: null, capturedOn: null };
    // Neither a path, nor the handle of another window, nor a document as a backup.
    expect(await h.call(1, C.documentsAdd, patient.id, path, input)).toEqual(
      denied('invalid_input'),
    );
    expect(await h.call(2, C.documentsAdd, patient.id, chosen.handle, input)).toEqual(
      denied('file_not_found'),
    );
    expect(await h.call(1, C.restoreInspect, chosen.handle)).toEqual(denied('file_not_found'));

    const added = await h.value<DocumentView>(1, C.documentsAdd, patient.id, chosen.handle, input);
    expect(added).toMatchObject({ category: 'photo', addedBy: 'Admin Test' });
    // A handle is used once.
    expect(await h.call(1, C.documentsAdd, patient.id, chosen.handle, input)).toEqual(
      denied('file_not_found'),
    );
    const read = await h.value<DocumentContent>(2, C.documentsContent, added.id);
    expect(Buffer.from(read.bytes).equals(content)).toBe(true);
    expect(JSON.stringify(await h.value(2, C.documentsList, patient.id))).not.toMatch(
      /key|sha256|dcmdoc|image inventée/,
    );

    h.backup.dialogAnswers.document = join(h.dir, 'absent.png');
    expect(await h.call(1, C.documentsChoose)).toEqual(denied('document_unreadable'));
  });

  it('requires a recent password confirmation for sensitive changes (S7)', async () => {
    const h = await harness(openDb, tempDir);
    await completeSetup(h);
    const { id } = await h.value<{ id: string }>(1, C.usersCreate, {
      username: 'assist.test',
      displayName: 'Assistant',
      password: 'jasmin-bleu-horizon',
      roles: ['assistant'],
    });
    h.advance(6 * 60_000);
    expect(await h.call(1, C.usersSetRoles, id, ['assistant', 'receptionist'])).toEqual(
      denied('reauth_required'),
    );
    expect(await h.call(1, C.roleOptionsSet, 'assistant', 'clinical.chart.write', true)).toEqual(
      denied('reauth_required'),
    );
    expect(await h.call(1, C.recoveryIssue)).toEqual(denied('reauth_required'));
    expect(await h.value(1, C.sessionReauth, 'wrong-password-xyz')).toEqual({
      ok: false,
      code: 'invalid_credentials',
    });
    expect(await h.value(1, C.sessionReauth, ADMIN_PW)).toEqual({ ok: true });
    await h.value(1, C.usersSetRoles, id, ['assistant', 'receptionist']);
    await h.value(1, C.roleOptionsSet, 'assistant', 'clinical.chart.write', true);
    expect(await h.call(1, C.roleOptionsSet, 'assistant', 'finance.reports', true)).toEqual(
      denied('role_option_not_allowed'),
    );
    const options = await h.value<{ permission: string; enabled: boolean }[]>(1, C.roleOptionsList);
    expect(options.find((o) => o.permission === 'clinical.chart.write')?.enabled).toBe(true);
    // Rotation is allowed right after confirming the password.
    const rotated = await h.value<{ code: string }>(1, C.recoveryIssue);
    expect(rotated.code).toMatch(/^[0-9A-Z-]{34}$/);
  });

  it('locks after 5 minutes of inactivity and expires after 12 hours (S8)', async () => {
    const h = await harness(openDb, tempDir);
    await completeSetup(h);
    await h.sessions.tick(4 * 60_000);
    expect((await h.state(1)).status).toBe('active');
    await h.sessions.tick(5 * 60_000);
    const locked = await h.state(1);
    expect(locked.status).toBe('locked');
    expect(locked.user?.permissions).toEqual([]);
    expect(await h.call(1, C.usersList)).toEqual(denied('session_locked'));
    expect(await h.call(1, C.dataProtectionStatus)).toEqual(denied('session_locked'));
    expect(await h.value(1, C.sessionUnlock, 'wrong-password-xyz')).toEqual({
      ok: false,
      code: 'invalid_credentials',
    });
    expect(await h.value(1, C.sessionUnlock, ADMIN_PW)).toEqual({ ok: true });
    expect((await h.state(1)).status).toBe('active');

    // OS lock screen / sleep lock immediately.
    await h.sessions.lockAll('os_lock');
    expect((await h.state(1)).status).toBe('locked');
    // "Switch user" from the lock screen ends the session.
    await h.value(1, C.sessionLogout);
    expect((await h.state(1)).status).toBe('anonymous');

    await h.value(1, C.sessionLogin, 'admin.test', ADMIN_PW);
    h.advance(12 * 60 * 60_000);
    expect(await h.call(1, C.usersList)).toEqual(denied('not_authenticated'));
    expect((await h.state(1)).status).toBe('anonymous');
    const ends = await h.db
      .selectFrom('auth_session')
      .select('end_reason')
      .where('ended_at', 'is not', null)
      .execute();
    expect(ends.map((e) => e.end_reason).sort()).toEqual(['expired', 'switch_user']);
  });

  it('keeps a draft through a lock, for its author, until the note is saved (T4.9)', async () => {
    const h = await harness(openDb, tempDir);
    await completeSetup(h);
    const created = await h.value<{ patient: { id: string } }>(
      1,
      C.patientsCreate,
      patientData({ lastName: 'Exemple' }),
      { confirmedNew: true },
    );
    const { id } = created.patient;
    const draft = { form: 'note', targetId: id, body: 'À moitié', appointmentId: null };
    await h.value(1, C.draftsSave, draft);
    await h.value(1, C.sessionLock);
    for (const [channel, arg] of [
      [C.draftsList, id],
      [C.draftsSave, draft],
      [C.draftsDiscard, { form: 'note', targetId: id }],
    ] as const) {
      expect(await h.call(1, channel, arg)).toEqual(denied('session_locked'));
    }
    await h.value(1, C.sessionUnlock, ADMIN_PW);
    expect(await h.value(1, C.draftsList, id)).toMatchObject([{ body: 'À moitié' }]);
    // A note that is refused leaves the draft; a saved one takes its place.
    const input = { body: 'Complète', appointmentId: id };
    expect(await h.call(1, C.notesAdd, id, input)).toEqual(denied('visit_unavailable'));
    expect(await h.value(1, C.draftsList, id)).toHaveLength(1);
    await h.value(1, C.notesAdd, id, { ...input, appointmentId: null });
    expect(await h.value(1, C.draftsList, id)).toEqual([]);
  });

  it('lets the owner reset an administrator password with the recovery code (S13)', async () => {
    const h = await harness(openDb, tempDir);
    const issued = await completeSetup(h);
    await h.value(1, C.sessionLogout);
    expect(
      await h.call(1, C.recoveryResetAdministrator, {
        recoveryCode: '000000-000000-000000-000000-000000',
        username: 'admin.test',
        newPassword: 'nouveau-mot-de-passe',
      }),
    ).toEqual(denied('invalid_code'));
    await h.value(1, C.recoveryResetAdministrator, {
      recoveryCode: issued.code,
      username: 'admin.test',
      newPassword: 'nouveau-mot-de-passe',
    });
    expect(await h.value(1, C.sessionLogin, 'admin.test', 'nouveau-mot-de-passe')).toMatchObject({
      ok: true,
    });
    // Not available while someone is logged in on the window.
    expect(
      await h.call(1, C.recoveryResetAdministrator, {
        recoveryCode: issued.code,
        username: 'admin.test',
        newPassword: 'encore-un-autre-pw',
      }),
    ).toEqual(denied('already_authenticated'));
  });
});
