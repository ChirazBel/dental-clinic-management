/**
 * S4 — generated authorization matrix (docs/PHASE2_PLAN.md §15).
 *
 * 1. Every IPC channel's declared access is pinned in EXPECTED_ACCESS below: adding a channel,
 *    or loosening one, fails this test until the table (and the security review) is updated.
 * 2. Every channel is then called as every kind of principal: nobody logged in, a locked
 *    session, each of the four roles, an owner holding two roles, and the assistant with and
 *    without the optional clinical rights. Arguments are deliberately invalid, so a granted call
 *    answers `invalid_input` without running anything; a refused call answers its refusal code.
 *    The expected outcome is derived from the approved role matrix in @dcm/shared.
 */
import {
  effectivePermissions,
  PERMISSIONS,
  ROLE_OPTIONS,
  type Permission,
  type Role,
} from '@dcm/shared';
import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS as C } from '../shared/ipc';
import type { LocalDatabase } from './db/connection';
import { NULL_DIAGNOSTIC_LOG } from './diagnostics';
import { createIpcDispatcher, type Access } from './ipc-dispatch';
import { createAccessGuard, ipcRoutes } from './ipc-routes';
import { configureTrustedOrigins } from './security/navigation';
import { createUser, setRoleOption } from './services/accounts';
import { getSetupStatus, markSetupComplete, saveClinicProfile } from './services/clinic';
import { DeviceContext } from './services/device';
import { acknowledgeRecoveryCode, issueRecoveryCode } from './services/recovery';
import { SessionManager } from './services/session-manager';
import { testBackupContext } from './test-fixtures/backup-context';
import { testSecurityProbe } from './test-fixtures/security-probe';
import { TEST_KEY, useTempDir, useTestDatabase } from './test-utils';

const EXPECTED_ACCESS: Record<string, string> = {
  [C.systemStatus]: 'public',
  [C.preferencesGet]: 'public',
  [C.preferencesSet]: 'public',
  [C.sessionState]: 'public',
  [C.sessionLogin]: 'anonymous',
  [C.recoveryResetAdministrator]: 'anonymous',
  [C.setupSaveProfile]: 'setup',
  [C.setupCreateAdministrator]: 'setup',
  [C.sessionLogout]: 'session+locked+pwchange',
  [C.sessionUnlock]: 'session+locked',
  [C.sessionLock]: 'session+pwchange',
  [C.sessionChangePassword]: 'session+pwchange',
  [C.sessionSetPreferences]: 'session+pwchange',
  [C.sessionReauth]: 'session',
  [C.dataProtectionStatus]: 'session',
  [C.clinicProfileGet]: 'session',
  [C.setupComplete]: 'admin.recovery+setup',
  [C.recoveryIssue]: 'admin.recovery+setup',
  [C.recoveryAcknowledge]: 'admin.recovery+setup',
  [C.clinicProfileSave]: 'admin.settings',
  [C.openingGet]: 'session',
  [C.openingSaveHours]: 'admin.settings',
  [C.seasonsList]: 'admin.settings',
  [C.seasonsAdd]: 'admin.settings',
  [C.seasonsUpdate]: 'admin.settings',
  [C.seasonsRemove]: 'admin.settings',
  [C.closuresList]: 'admin.settings',
  [C.closuresAdd]: 'admin.settings',
  [C.closuresRemove]: 'admin.settings',
  [C.usersList]: 'admin.users',
  [C.usersCreate]: 'admin.users',
  [C.usersSetStatus]: 'admin.users',
  [C.usersRename]: 'admin.users',
  [C.usersUnlock]: 'admin.users',
  [C.usersSetRoles]: 'admin.users+reauth',
  [C.usersResetPassword]: 'admin.users+reauth',
  [C.roleOptionsList]: 'admin.users',
  [C.roleOptionsSet]: 'admin.users+reauth',
  [C.auditList]: 'admin.audit',
  [C.auditFilters]: 'admin.audit',
  [C.auditVerify]: 'admin.audit',
  [C.securityStatus]: 'admin.settings',
  [C.patientsSearch]: 'patient.admin.read',
  [C.patientsGet]: 'patient.admin.read',
  [C.patientsCreate]: 'patient.admin.write',
  [C.patientsUpdate]: 'patient.admin.write',
  [C.patientsDuplicates]: 'patient.merge',
  [C.patientsMerge]: 'patient.merge',
  [C.patientsSeparate]: 'patient.merge',
  [C.documentsList]: 'clinical.documents.read',
  [C.documentsContent]: 'clinical.documents.read',
  [C.documentsChoose]: 'clinical.documents.write',
  [C.documentsAdd]: 'clinical.documents.write',
  [C.documentsCorrect]: 'clinical.documents.write',
  [C.documentsWithdraw]: 'clinical.documents.write',
  [C.documentsRecover]: 'clinical.documents.write',
  [C.medicalGet]: 'clinical.history.read',
  [C.medicalVersions]: 'clinical.history.read',
  [C.medicalSave]: 'clinical.history.write',
  [C.allergyAdd]: 'clinical.history.write',
  [C.allergyEnd]: 'clinical.history.write',
  [C.chartGet]: 'clinical.chart.read',
  [C.chartRecord]: 'clinical.chart.write',
  [C.chartEnd]: 'clinical.chart.write',
  [C.draftsList]: 'clinical.notes.write',
  [C.draftsSave]: 'clinical.notes.write',
  [C.draftsDiscard]: 'clinical.notes.write',
  [C.notesList]: 'clinical.notes.read',
  [C.notesAdd]: 'clinical.notes.write',
  [C.notesAmend]: 'clinical.notes.write',
  [C.plansProcedures]: 'clinical.plan.write',
  [C.plansList]: 'clinical.plan.read',
  [C.plansCreate]: 'clinical.plan.write',
  [C.plansUpdate]: 'clinical.plan.write',
  [C.plansSetStatus]: 'clinical.plan.write',
  [C.examsList]: 'clinical.notes.read',
  [C.examsRecord]: 'clinical.notes.write',
  [C.examsCorrect]: 'clinical.notes.write',
  [C.examsWithdraw]: 'clinical.notes.write',
  [C.treatmentsProcedures]: 'clinical.chart.write',
  [C.treatmentsList]: 'clinical.chart.read',
  [C.treatmentsRecord]: 'clinical.chart.write',
  [C.treatmentsWithdraw]: 'clinical.chart.write',
  [C.proceduresList]: 'admin.settings',
  [C.proceduresAdd]: 'admin.settings',
  [C.proceduresUpdate]: 'admin.settings',
  [C.proceduresRemove]: 'admin.settings',
  [C.appointmentTypesList]: 'session',
  [C.appointmentTypesAdd]: 'admin.settings',
  [C.appointmentTypesUpdate]: 'admin.settings',
  [C.appointmentTypesRemove]: 'admin.settings',
  [C.appointmentsList]: 'appointment.read',
  [C.appointmentsGet]: 'appointment.read',
  [C.appointmentsOfPatient]: 'appointment.read',
  [C.appointmentsPractitioners]: 'appointment.read',
  [C.appointmentsCreate]: 'appointment.write',
  [C.appointmentsUpdate]: 'appointment.write',
  [C.appointmentsSetStatus]: 'appointment.write',
  [C.waitingList]: 'appointment.read',
  [C.waitingMatch]: 'appointment.read',
  [C.waitingAdd]: 'appointment.write',
  [C.waitingUpdate]: 'appointment.write',
  [C.waitingRemove]: 'appointment.write',
  [C.waitingBook]: 'appointment.write',
  [C.remindersList]: 'appointment.read',
  [C.remindersRecordCall]: 'appointment.write',
  [C.appMode]: 'public',
  [C.appRestart]: 'public',
  [C.backupDestinations]: 'admin.backup.run',
  [C.backupAddDestination]: 'admin.backup.run',
  [C.backupRemoveDestination]: 'admin.backup.run+reauth',
  [C.backupRunNow]: 'admin.backup.run',
  [C.backupHistory]: 'admin.backup.run',
  [C.backupVerify]: 'admin.backup.run',
  [C.backupGetSchedule]: 'admin.backup.run',
  [C.backupSetSchedule]: 'admin.backup.run',
  [C.backupRecoverDocuments]: 'admin.backup.run',
  [C.backupRecoverDocumentsFromFile]: 'admin.backup.run',
  [C.restoreChooseFile]: 'admin.backup.restore',
  [C.restoreInspect]: 'admin.backup.restore',
  [C.restoreStart]: 'admin.backup.restore+reauth',
  [C.setupRestoreChooseFile]: 'setup',
  [C.setupRestoreInspect]: 'setup',
  [C.setupRestoreStart]: 'setup',
};

function describeAccess(a: Access): string {
  switch (a.kind) {
    case 'public':
    case 'setup':
    case 'anonymous':
      return a.kind;
    case 'session':
      return [
        'session',
        a.whenLocked ? 'locked' : null,
        a.whenPasswordChangeRequired ? 'pwchange' : null,
      ]
        .filter(Boolean)
        .join('+');
    case 'permission':
      return [a.permission, a.reauth ? 'reauth' : null, a.duringSetup ? 'setup' : null]
        .filter(Boolean)
        .join('+');
  }
}

type Principal =
  | { name: string; kind: 'nobody' }
  | { name: string; kind: 'locked'; roles: Role[] }
  | { name: string; kind: 'active'; roles: Role[]; options: boolean };

const PRINCIPALS: Principal[] = [
  { name: 'nobody', kind: 'nobody' },
  { name: 'locked administrator', kind: 'locked', roles: ['administrator'] },
  { name: 'dentist', kind: 'active', roles: ['dentist'], options: false },
  { name: 'assistant', kind: 'active', roles: ['assistant'], options: false },
  { name: 'assistant with options', kind: 'active', roles: ['assistant'], options: true },
  { name: 'receptionist', kind: 'active', roles: ['receptionist'], options: false },
  { name: 'administrator', kind: 'active', roles: ['administrator'], options: false },
  {
    name: 'owner (administrator + dentist)',
    kind: 'active',
    roles: ['administrator', 'dentist'],
    options: false,
  },
];

/** Outcome required by the approved matrix: 'granted' or a refusal code. */
function expected(access: Access, p: Principal, stale: boolean): string {
  switch (access.kind) {
    case 'public':
      return 'granted';
    case 'setup':
      return 'setup_complete';
    case 'anonymous':
      return p.kind === 'nobody' ? 'granted' : 'already_authenticated';
    case 'session':
      if (p.kind === 'nobody') return 'not_authenticated';
      if (p.kind === 'locked') return access.whenLocked ? 'granted' : 'session_locked';
      return 'granted';
    case 'permission': {
      if (p.kind === 'nobody') return 'not_authenticated';
      if (p.kind === 'locked') return 'session_locked';
      const options = p.options
        ? Object.entries(ROLE_OPTIONS).flatMap(([role, perms]) =>
            perms.map((permission) => ({ role: role as Role, permission })),
          )
        : [];
      if (!effectivePermissions(p.roles, options).has(access.permission)) return 'forbidden';
      return access.reauth && stale ? 'reauth_required' : 'granted';
    }
  }
}

const INVALID_ARGS = ['__invalid__', { unexpected: true }, 1, 2, 3, 4, 5, 6];
const PASSWORD = 'olivier-sable-nuage';

async function world(local: LocalDatabase, dataDir: () => string) {
  const { db, raw } = local;
  configureTrustedOrigins({ devServerUrl: null });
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
    dataDir: dataDir(),
    clock,
  });
  const routes = ipcRoutes({
    db,
    device,
    appVersion: '0.0.0-test',
    keyProtection: 'insecure-dev',
    sessions,
    guard,
    clock,
    backup,
    documentsDir: dataDir(),
    security: testSecurityProbe(),
  });
  const dispatch = createIpcDispatcher(routes, NULL_DIAGNOSTIC_LOG, guard);

  // A clinic whose setup is complete, with one account per principal.
  const ctx = () => ({ device, userId: null, now: clock() });
  await db
    .transaction()
    .execute((trx) => saveClinicProfile({ trx, ...ctx() }, { nameFr: 'Cabinet Matrice' }));
  const windows = new Map<string, number>();
  let windowId = 100;
  for (const p of PRINCIPALS) {
    const id = windowId++;
    windows.set(p.name, id);
    if (p.kind === 'nobody') continue;
    const userId = await db.transaction().execute((trx) =>
      createUser(
        { trx, ...ctx() },
        {
          username: `u${id}`,
          displayName: p.name,
          password: PASSWORD,
          roles: p.roles,
          mustChangePassword: false,
        },
      ),
    );
    await sessions.start(id, userId, false);
    if (p.kind === 'locked') await sessions.lock(id, 'manual');
  }
  const issued = await db.transaction().execute((trx) => issueRecoveryCode({ trx, ...ctx() }));
  const groups = issued.code.split('-');
  await db
    .transaction()
    .execute((trx) =>
      acknowledgeRecoveryCode({ trx, ...ctx() }, issued.keyId, [
        groups[issued.confirmGroups[0] - 1]!,
        groups[issued.confirmGroups[1] - 1]!,
      ]),
    );
  await markSetupComplete(db, clock());
  expect((await getSetupStatus(db)).step).toBe('complete');

  const outcome = async (channel: string, p: Principal) => {
    const result = await dispatch(
      channel,
      {
        frameUrl: 'app://renderer/index.html',
        isMainFrame: true,
        isAppWindow: true,
        webContentsId: windows.get(p.name)!,
      },
      INVALID_ARGS,
    );
    if (result.ok) return 'ran';
    return result.error.code === 'invalid_input' ? 'granted' : result.error.code;
  };
  const setOptions = async (enabled: boolean) => {
    for (const permission of ROLE_OPTIONS.assistant) {
      await db
        .transaction()
        .execute((trx) => setRoleOption({ trx, ...ctx() }, 'assistant', permission, enabled));
    }
  };
  return { routes, outcome, setOptions, advance: (ms: number) => (now += ms) };
}

// Every test here builds a clinic with one account per principal, and each
// account pays the deliberately slow password hash; the matrix tests then
// dispatch every channel for every principal. That is ~2-4 s on a quiet
// machine and has measured 5.8 s on a GitHub Windows runner, past Vitest's
// 5 s default, so the suite gets an explicit budget instead.
describe('IPC authorization matrix (S4)', { timeout: 30_000 }, () => {
  const openDb = useTestDatabase();
  const tempDir = useTempDir();

  it('pins the declared access of every channel', async () => {
    const { routes } = await world(await openDb(), tempDir);
    const actual = Object.fromEntries(
      Object.entries(routes).map(([channel, r]) => [channel, describeAccess(r.access)]),
    );
    expect(actual).toEqual(EXPECTED_ACCESS);
    expect(Object.keys(routes).sort()).toEqual(Object.values(C).sort());
    for (const r of Object.values(routes)) {
      if (r.access.kind === 'permission') expect(PERMISSIONS).toContain(r.access.permission);
    }
  });

  for (const stale of [false, true]) {
    it(`gives every principal exactly the approved outcome on every channel (${
      stale ? 'password confirmed more than 5 minutes ago' : 'just logged in'
    })`, async () => {
      const { routes, outcome, setOptions, advance } = await world(await openDb(), tempDir);
      if (stale) advance(6 * 60_000);
      const mismatches: string[] = [];
      for (const p of PRINCIPALS) {
        await setOptions(p.kind === 'active' && p.options);
        for (const [channel, r] of Object.entries(routes)) {
          const want = expected(r.access, p, stale);
          const got = await outcome(channel, p);
          if (got !== want) mismatches.push(`${p.name} × ${channel}: expected ${want}, got ${got}`);
        }
      }
      expect(mismatches).toEqual([]);
    });
  }

  it('never grants a clinical or financial permission to the administrator role alone', () => {
    const admin = effectivePermissions(['administrator'], []);
    const leaked = [...admin].filter((p: Permission) => !p.startsWith('admin.'));
    expect(leaked).toEqual([]);
  });
});
