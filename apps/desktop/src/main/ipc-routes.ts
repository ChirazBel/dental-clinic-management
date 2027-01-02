/**
 * The IPC route table: what each channel may do, who may call it, and with which arguments.
 * Electron-free so the whole table can be exercised by integration tests
 * (./ipc-routes.test.ts) with real services and a real encrypted database.
 */
import { Permission, ROLE_OPTIONS, Role } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import { z } from 'zod';
import {
  AuditListQuerySchema,
  ClinicProfileSchema,
  ConfirmationGroupsSchema,
  DisplayNameInput,
  FileHandleInput,
  IdInput,
  IPC_CHANNELS,
  NewAdministratorSchema,
  NewUserSchema,
  PasswordInput,
  RecoveryResetSchema,
  UiPreferencesPatchSchema,
  UserPreferencesPatchSchema,
  UserStatusInput,
  UsernameInput,
  type AuditFilterOptions,
  type AuditVerificationView,
  type DataProtectionStatus,
  type LoginOutcome,
  type RoleOptionView,
  type SessionView,
  type UserView,
} from '../shared/ipc';
import {
  AppointmentInputSchema,
  AppointmentListQuerySchema,
  AppointmentStatusChangeSchema,
  AppointmentUpdateSchema,
  BookingOptionsSchema,
} from '../shared/appointments';
import { AppointmentTypeInputSchema } from '../shared/appointment-types';
import {
  DocumentInputSchema,
  DocumentWithdrawReason,
  type ChosenDocument,
} from '../shared/documents';
import {
  ClosureListSchema,
  OpeningHoursSchema,
  OpeningQuerySchema,
  SeasonInputSchema,
} from '../shared/opening';
import { CallOutcomeInput, ReminderDayInput } from '../shared/reminders';
import { FreeSlotSchema, WaitingInputSchema, WaitingUpdateSchema } from '../shared/waiting';
import { FindingEndReason, FindingInputSchema } from '../shared/chart';
import { AmendmentInputSchema, NoteInputSchema } from '../shared/notes';
import { DraftInputSchema, DraftTargetSchema, type DraftTarget } from '../shared/drafts';
import { ExamInputSchema } from '../shared/exams';
import { PlanInputSchema, PlanStatusInput } from '../shared/plans';
import { ProcedureInputSchema } from '../shared/procedures';
import { TreatmentInputSchema, WithdrawalReasonInput } from '../shared/treatments';
import { AllergyEndReason, AllergyInputSchema, MedicalProfileInputSchema } from '../shared/medical';
import {
  MergeInputSchema,
  PatientCreateOptionsSchema,
  PatientInputSchema,
  PatientSearchQuerySchema,
  VersionInput,
} from '../shared/patients';
import { recordAuditVerification, verifyAuditIntegrity } from './backup/audit-integrity';
import { BackupError } from './backup/backup-service';
import { backupHealth } from './backup/health';
import type { Database } from './db/schema';
import { readChosenDocument } from './documents/store';
import { backupRoutes, FileHandles, type BackupIpcContext } from './ipc-backup-routes';
import {
  DomainError,
  route,
  type AccessGuard,
  type CallContext,
  type IpcRoutes,
} from './ipc-dispatch';
import type { KeyProtection } from './security/keystore';
import {
  changeOwnPassword,
  countUsers,
  createUser,
  enabledRoleOptions,
  listUsers,
  resetPassword,
  setRoleOption,
  setRoles,
  setStatus,
  unlockUser,
  updateDisplayName,
} from './services/accounts';
import {
  createAppointment,
  getAppointment,
  listAppointments,
  listPatientVisits,
  listPractitioners,
  setAppointmentStatus,
  updateAppointment,
} from './services/appointments';
import {
  addAppointmentType,
  listAppointmentTypes,
  removeAppointmentType,
  updateAppointmentType,
} from './services/appointment-types';
import { appendAudit } from './services/audit';
import { auditFilterOptions, listAuditEntries } from './services/audit-review';
import {
  getClinicProfile,
  getSetupStatus,
  markSetupComplete,
  saveClinicProfile,
} from './services/clinic';
import { endFinding, getChart, recordFinding } from './services/chart';
import type { DeviceContext } from './services/device';
import {
  addDocument,
  correctDocument,
  listDocuments,
  readDocument,
  withdrawDocument,
} from './services/documents';
import {
  addClosures,
  addSeason,
  getOpening,
  listPlannedClosures,
  listPlannedSeasons,
  removeClosure,
  removeSeason,
  saveOpeningHours,
  updateSeason,
} from './services/opening';
import {
  addAllergy,
  endAllergy,
  getMedicalRecord,
  medicalHistoryVersions,
  saveMedicalProfile,
} from './services/medical';
import { addNote, amendNote, listNotes } from './services/notes';
import { discardDraft, listDrafts, saveDraft } from './services/drafts';
import { correctExam, listExams, recordExam, withdrawExam } from './services/exams';
import { createPlan, listPlans, setPlanStatus, updatePlan } from './services/plans';
import { listTreatments, recordTreatment, withdrawTreatment } from './services/treatments';
import {
  addProcedure,
  listProcedures,
  removeProcedure,
  updateProcedure,
} from './services/procedures';
import { searchPatients } from './services/patient-search';
import {
  createPatient,
  duplicatesOf,
  getPatient,
  mergePatients,
  separateFile,
  updatePatient,
} from './services/patients';
import { getPreferences, updatePreferences } from './services/preferences';
import {
  acknowledgeRecoveryCode,
  issueRecoveryCode,
  recoverAdministrator,
  recoveryStatus,
} from './services/recovery';
import type { SessionManager } from './services/session-manager';
import type { WriteContext } from './services/synced-write';
import { getSecurityStatus, type SecurityProbe } from './services/security-status';
import { getSystemStatus } from './services/system-status';
import { getUserPreferences, setUserPreferences } from './services/user-preferences';
import { listReminders, recordCall } from './services/reminders';
import {
  addWaiting,
  bookWaiting,
  listWaiting,
  matchWaiting,
  removeWaiting,
  updateWaiting,
} from './services/waiting';

/**
 * What IPC handlers may use. Deliberately excludes the database key: only its protection
 * mode is ever reported to the renderer.
 */
export interface IpcContext {
  db: Kysely<Database>;
  device: DeviceContext;
  appVersion: string;
  keyProtection: KeyProtection;
  sessions: SessionManager;
  guard: AccessGuard;
  clock?: () => Date;
  backup: BackupIpcContext;
  /** Folder of the encrypted patient documents. */
  documentsDir: string;
  /** Live OS key-protection probe and launch mode, for the read-only security page. */
  security: SecurityProbe;
}

/** The access guard backed by the session manager, the setup state and the audit log. */
export function createAccessGuard(
  db: Kysely<Database>,
  device: DeviceContext,
  sessions: SessionManager,
  clock: () => Date = () => new Date(),
): AccessGuard {
  return {
    async setupState() {
      const s = await getSetupStatus(db);
      return { hasUsers: s.hasUsers, complete: s.step === 'complete' };
    },
    current: (ownerId) => sessions.current(ownerId),
    hasSession: (ownerId) => sessions.hasSession(ownerId),
    async denied({ channel, code, userId, permission }) {
      const now = clock();
      await db.transaction().execute(async (trx) => {
        await appendAudit(
          trx,
          { deviceId: device.deviceId, hlc: await device.nextHlc(trx), now },
          {
            action: 'auth.denied',
            userId,
            details: { channel, code, permission },
          },
        );
      });
    },
  };
}

export function ipcRoutes(ctx: IpcContext): IpcRoutes {
  const clock = ctx.clock ?? (() => new Date());
  const { db, device, sessions } = ctx;
  // Its own handles: a file chosen as a document can never be used as a backup, or the reverse.
  const chosenDocuments = new FileHandles();

  /** Runs a write in one transaction, attributed to the calling user. */
  const write = <T>(call: CallContext, fn: (w: WriteContext) => Promise<T>): Promise<T> =>
    db
      .transaction()
      .execute((trx: Transaction<Database>) =>
        fn({ trx, device, userId: call.user?.userId ?? null, now: clock() }),
      );

  /** A write that turns a draft of the calling user into a record: both happen, or neither. */
  const writeFromDraft = <T>(
    call: CallContext,
    draft: DraftTarget,
    fn: (w: WriteContext) => Promise<T>,
  ): Promise<T> =>
    write(call, async (w) => {
      const result = await fn(w);
      await discardDraft(w.trx, call.user!.userId, draft);
      return result;
    });

  async function sessionView(ownerId: number): Promise<SessionView> {
    const setup = await getSetupStatus(db);
    const workstation = await getPreferences(db);
    const user = await sessions.current(ownerId);
    if (!user) {
      return {
        status: setup.hasUsers ? 'anonymous' : 'setup',
        setupStep: setup.step,
        user: null,
        workstation,
      };
    }
    const account = await db
      .selectFrom('user_account')
      .select(['username', 'display_name'])
      .where('id', '=', user.userId)
      .executeTakeFirstOrThrow();
    return {
      status: user.locked ? 'locked' : 'active',
      setupStep: setup.step,
      workstation,
      user: {
        id: user.userId,
        username: account.username,
        displayName: account.display_name,
        roles: user.roles,
        // A locked session reveals who is logged in, but not what they may do.
        permissions: user.locked ? [] : [...user.permissions].sort(),
        mustChangePassword: user.mustChangePassword,
        preferences: await getUserPreferences(db, user.userId),
      },
    };
  }

  const none = z.tuple([]);

  return {
    ...backupRoutes(ctx.backup),
    [IPC_CHANNELS.systemStatus]: route({ kind: 'public' }, none, () =>
      getSystemStatus(db, { ...ctx, deviceId: device.deviceId }),
    ),
    [IPC_CHANNELS.preferencesGet]: route({ kind: 'public' }, none, () => getPreferences(db)),
    // Workstation language/theme can be changed from the setup and login screens; it holds no
    // patient data and grants nothing.
    [IPC_CHANNELS.preferencesSet]: route(
      { kind: 'public' },
      z.tuple([UiPreferencesPatchSchema]),
      (_call, patch) => updatePreferences(db, patch, clock()),
    ),

    // --- Session -------------------------------------------------------------------------------
    [IPC_CHANNELS.sessionState]: route({ kind: 'public' }, none, (call) =>
      sessionView(call.ownerId),
    ),
    [IPC_CHANNELS.sessionLogin]: route(
      { kind: 'anonymous' },
      z.tuple([UsernameInput, PasswordInput]),
      async (call, username, password): Promise<LoginOutcome> => {
        if (!(await getSetupStatus(db)).hasUsers) throw new DomainError('setup_required');
        const r = await sessions.login(call.ownerId, username, password);
        return r.ok ? { ok: true, mustChangePassword: r.mustChangePassword } : r;
      },
    ),
    [IPC_CHANNELS.sessionLogout]: route(
      { kind: 'session', whenLocked: true, whenPasswordChangeRequired: true },
      none,
      async (call) => {
        await sessions.end(call.ownerId, call.user?.locked ? 'switch_user' : 'logout');
        return null;
      },
    ),
    [IPC_CHANNELS.sessionLock]: route(
      { kind: 'session', whenPasswordChangeRequired: true },
      none,
      async (call) => {
        await sessions.lock(call.ownerId, 'manual');
        return null;
      },
    ),
    [IPC_CHANNELS.sessionUnlock]: route(
      { kind: 'session', whenLocked: true },
      z.tuple([PasswordInput]),
      (call, password) => sessions.unlock(call.ownerId, password),
    ),
    [IPC_CHANNELS.sessionReauth]: route(
      { kind: 'session' },
      z.tuple([PasswordInput]),
      (call, password) => sessions.reauthenticate(call.ownerId, password),
    ),
    [IPC_CHANNELS.sessionChangePassword]: route(
      { kind: 'session', whenPasswordChangeRequired: true },
      z.tuple([PasswordInput, PasswordInput]),
      async (call, current, next) => {
        const userId = call.user!.userId;
        await write(call, (w) => changeOwnPassword(w, userId, current, next));
        sessions.markPasswordChanged(call.ownerId);
        return null;
      },
    ),
    [IPC_CHANNELS.sessionSetPreferences]: route(
      { kind: 'session', whenPasswordChangeRequired: true },
      z.tuple([UserPreferencesPatchSchema]),
      async (call, patch) => {
        const next = await write(call, (w) => setUserPreferences(w, call.user!.userId, patch));
        return next;
      },
    ),

    // --- First-run setup -----------------------------------------------------------------------
    [IPC_CHANNELS.setupSaveProfile]: route(
      { kind: 'setup' },
      z.tuple([ClinicProfileSchema]),
      async (call, profile) => {
        await write(call, (w) => saveClinicProfile(w, profile));
        return null;
      },
    ),
    [IPC_CHANNELS.setupCreateAdministrator]: route(
      { kind: 'setup' },
      z.tuple([NewAdministratorSchema]),
      async (call, input) => {
        const userId = await write(call, async (w) => {
          // Re-checked inside the transaction: two concurrent calls cannot both succeed.
          if ((await countUsers(w.trx)) > 0) throw new DomainError('setup_complete');
          if (!(await getClinicProfile(w.trx))) throw new DomainError('setup_required');
          return createUser(w, {
            username: input.username,
            displayName: input.displayName,
            password: input.password,
            roles: input.alsoDentist ? ['administrator', 'dentist'] : ['administrator'],
            mustChangePassword: false,
          });
        });
        // The new administrator continues the wizard (recovery code) logged in.
        await sessions.start(call.ownerId, userId, false);
        return null;
      },
    ),
    [IPC_CHANNELS.setupComplete]: route(
      { kind: 'permission', permission: 'admin.recovery', duringSetup: true },
      none,
      async () => {
        const status = await recoveryStatus(db);
        if (!status.acknowledged) throw new DomainError('recovery_not_acknowledged');
        await markSetupComplete(db, clock());
        return null;
      },
    ),

    // --- Recovery code -------------------------------------------------------------------------
    [IPC_CHANNELS.recoveryResetAdministrator]: route(
      { kind: 'anonymous' },
      z.tuple([RecoveryResetSchema]),
      async (_call, input) => {
        await recoverAdministrator(db, device, input, clock());
        return null;
      },
    ),
    [IPC_CHANNELS.recoveryIssue]: route(
      { kind: 'permission', permission: 'admin.recovery', duringSetup: true },
      none,
      async (call) => {
        const setup = await getSetupStatus(db);
        const status = await recoveryStatus(db);
        // Replacing an acknowledged code (rotation) needs a recent password confirmation.
        if (status.acknowledged && !call.user!.recentlyAuthenticated) {
          throw new DomainError('reauth_required');
        }
        if (setup.step === 'complete' && !call.user!.recentlyAuthenticated) {
          throw new DomainError('reauth_required');
        }
        return write(call, (w) => issueRecoveryCode(w));
      },
    ),
    [IPC_CHANNELS.recoveryAcknowledge]: route(
      { kind: 'permission', permission: 'admin.recovery', duringSetup: true },
      z.tuple([IdInput, ConfirmationGroupsSchema]),
      async (call, keyId, groups) => {
        await write(call, (w) => acknowledgeRecoveryCode(w, keyId, groups));
        return null;
      },
    ),
    [IPC_CHANNELS.dataProtectionStatus]: route(
      { kind: 'session' },
      none,
      async (): Promise<DataProtectionStatus> => {
        const recovery = await recoveryStatus(db);
        const overview = await ctx.backup.backups.overview();
        return { recovery, backup: backupHealth(overview, recovery.configured, clock()) };
      },
    ),

    // --- Clinic profile ------------------------------------------------------------------------
    [IPC_CHANNELS.clinicProfileGet]: route({ kind: 'session' }, none, () => getClinicProfile(db)),
    [IPC_CHANNELS.clinicProfileSave]: route(
      { kind: 'permission', permission: 'admin.settings' },
      z.tuple([ClinicProfileSchema]),
      (call, profile) => write(call, (w) => saveClinicProfile(w, profile)),
    ),

    // --- Opening hours and closed days (T3.7) ----------------------------------------------------
    [IPC_CHANNELS.openingGet]: route(
      { kind: 'session' },
      z.tuple([OpeningQuerySchema]),
      (_call, query) => getOpening(db, query),
    ),
    [IPC_CHANNELS.openingSaveHours]: route(
      { kind: 'permission', permission: 'admin.settings' },
      z.tuple([VersionInput.nullable(), OpeningHoursSchema]),
      async (call, version, hours) => {
        await write(call, (w) => saveOpeningHours(w, version, hours));
        return null;
      },
    ),
    [IPC_CHANNELS.seasonsList]: route(
      { kind: 'permission', permission: 'admin.settings' },
      none,
      () => listPlannedSeasons(db, clock()),
    ),
    [IPC_CHANNELS.seasonsAdd]: route(
      { kind: 'permission', permission: 'admin.settings' },
      z.tuple([SeasonInputSchema]),
      async (call, input) => {
        await write(call, (w) => addSeason(w, input));
        return null;
      },
    ),
    [IPC_CHANNELS.seasonsUpdate]: route(
      { kind: 'permission', permission: 'admin.settings' },
      z.tuple([IdInput, VersionInput, SeasonInputSchema]),
      async (call, id, version, input) => {
        await write(call, (w) => updateSeason(w, id, version, input));
        return null;
      },
    ),
    [IPC_CHANNELS.seasonsRemove]: route(
      { kind: 'permission', permission: 'admin.settings' },
      z.tuple([IdInput, VersionInput]),
      async (call, id, version) => {
        await write(call, (w) => removeSeason(w, id, version));
        return null;
      },
    ),
    [IPC_CHANNELS.closuresList]: route(
      { kind: 'permission', permission: 'admin.settings' },
      none,
      () => listPlannedClosures(db, clock()),
    ),
    [IPC_CHANNELS.closuresAdd]: route(
      { kind: 'permission', permission: 'admin.settings' },
      z.tuple([ClosureListSchema]),
      async (call, closures) => {
        await write(call, (w) => addClosures(w, closures));
        return null;
      },
    ),
    [IPC_CHANNELS.closuresRemove]: route(
      { kind: 'permission', permission: 'admin.settings' },
      z.tuple([IdInput, VersionInput]),
      async (call, id, version) => {
        await write(call, (w) => removeClosure(w, id, version));
        return null;
      },
    ),

    // --- Appointment types (T3.13) ---------------------------------------------------------------
    [IPC_CHANNELS.appointmentTypesList]: route({ kind: 'session' }, none, () =>
      listAppointmentTypes(db),
    ),
    [IPC_CHANNELS.appointmentTypesAdd]: route(
      { kind: 'permission', permission: 'admin.settings' },
      z.tuple([AppointmentTypeInputSchema]),
      async (call, input) => {
        await write(call, (w) => addAppointmentType(w, input));
        return null;
      },
    ),
    [IPC_CHANNELS.appointmentTypesUpdate]: route(
      { kind: 'permission', permission: 'admin.settings' },
      z.tuple([IdInput, VersionInput, AppointmentTypeInputSchema]),
      async (call, id, version, input) => {
        await write(call, (w) => updateAppointmentType(w, id, version, input));
        return null;
      },
    ),
    [IPC_CHANNELS.appointmentTypesRemove]: route(
      { kind: 'permission', permission: 'admin.settings' },
      z.tuple([IdInput, VersionInput]),
      async (call, id, version) => {
        await write(call, (w) => removeAppointmentType(w, id, version));
        return null;
      },
    ),

    // --- Procedures of the clinic (T4.2) ---------------------------------------------------------
    [IPC_CHANNELS.proceduresList]: route(
      { kind: 'permission', permission: 'admin.settings' },
      none,
      () => listProcedures(db),
    ),
    [IPC_CHANNELS.proceduresAdd]: route(
      { kind: 'permission', permission: 'admin.settings' },
      z.tuple([ProcedureInputSchema]),
      (call, input) => write(call, (w) => addProcedure(w, input)),
    ),
    [IPC_CHANNELS.proceduresUpdate]: route(
      { kind: 'permission', permission: 'admin.settings' },
      z.tuple([IdInput, VersionInput, ProcedureInputSchema]),
      (call, id, version, input) => write(call, (w) => updateProcedure(w, id, version, input)),
    ),
    [IPC_CHANNELS.proceduresRemove]: route(
      { kind: 'permission', permission: 'admin.settings' },
      z.tuple([IdInput, VersionInput]),
      (call, id, version) => write(call, (w) => removeProcedure(w, id, version)),
    ),

    // --- Audit log (T2.10) and security overview (read-only) --------------------------------------
    [IPC_CHANNELS.auditList]: route(
      { kind: 'permission', permission: 'admin.audit' },
      z.tuple([AuditListQuerySchema]),
      (_call, query) => listAuditEntries(db, query),
    ),
    [IPC_CHANNELS.auditFilters]: route(
      { kind: 'permission', permission: 'admin.audit' },
      none,
      async (): Promise<AuditFilterOptions> => ({
        ...(await auditFilterOptions(db)),
        currentDeviceId: device.deviceId,
      }),
    ),
    [IPC_CHANNELS.auditVerify]: route(
      { kind: 'permission', permission: 'admin.audit' },
      none,
      async (call): Promise<AuditVerificationView> => {
        const now = clock();
        let result: AuditVerificationView;
        try {
          // One at a time, and never while a backup changes the folders it reads (M3).
          result = await ctx.backup.backups.whileNoBackupRuns(() =>
            verifyAuditIntegrity(db, { now }),
          );
        } catch (error) {
          if (error instanceof BackupError && error.code === 'busy') throw new DomainError('busy');
          throw error;
        }
        // Only an explicit verification is recorded, never a mere viewing (decision 3).
        await recordAuditVerification(db, device, call.user!.userId, result, now);
        return result;
      },
    ),
    [IPC_CHANNELS.securityStatus]: route(
      { kind: 'permission', permission: 'admin.settings' },
      none,
      () =>
        getSecurityStatus(db, {
          keyProtection: ctx.keyProtection,
          probe: ctx.security,
          now: clock(),
        }),
    ),

    // --- Patients (Phase 3) ----------------------------------------------------------------------
    [IPC_CHANNELS.patientsSearch]: route(
      { kind: 'permission', permission: 'patient.admin.read' },
      z.tuple([PatientSearchQuerySchema]),
      (_call, query) => searchPatients(db, query),
    ),
    [IPC_CHANNELS.patientsGet]: route(
      { kind: 'permission', permission: 'patient.admin.read' },
      z.tuple([IdInput]),
      (_call, id) => getPatient(db, id),
    ),
    [IPC_CHANNELS.patientsCreate]: route(
      { kind: 'permission', permission: 'patient.admin.write' },
      z.tuple([PatientInputSchema, PatientCreateOptionsSchema]),
      (call, input, { confirmedNew }) => write(call, (w) => createPatient(w, input, confirmedNew)),
    ),
    [IPC_CHANNELS.patientsUpdate]: route(
      { kind: 'permission', permission: 'patient.admin.write' },
      z.tuple([IdInput, VersionInput, PatientInputSchema]),
      (call, id, version, input) => write(call, (w) => updatePatient(w, id, version, input)),
    ),
    [IPC_CHANNELS.patientsDuplicates]: route(
      { kind: 'permission', permission: 'patient.merge' },
      z.tuple([IdInput]),
      (_call, id) => duplicatesOf(db, id),
    ),
    [IPC_CHANNELS.patientsMerge]: route(
      { kind: 'permission', permission: 'patient.merge' },
      z.tuple([MergeInputSchema]),
      (call, { kept, duplicate }) => write(call, (w) => mergePatients(w, kept, duplicate)),
    ),
    [IPC_CHANNELS.patientsSeparate]: route(
      { kind: 'permission', permission: 'patient.merge' },
      z.tuple([IdInput, VersionInput]),
      (call, id, version) => write(call, (w) => separateFile(w, id, version)),
    ),

    // --- Appointments (T3.5) ---------------------------------------------------------------------
    [IPC_CHANNELS.appointmentsList]: route(
      { kind: 'permission', permission: 'appointment.read' },
      z.tuple([AppointmentListQuerySchema]),
      (_call, query) => listAppointments(db, query),
    ),
    [IPC_CHANNELS.appointmentsGet]: route(
      { kind: 'permission', permission: 'appointment.read' },
      z.tuple([IdInput]),
      (_call, id) => getAppointment(db, id),
    ),
    [IPC_CHANNELS.appointmentsOfPatient]: route(
      { kind: 'permission', permission: 'appointment.read' },
      z.tuple([IdInput]),
      (_call, patientId) => listPatientVisits(db, patientId, clock()),
    ),
    [IPC_CHANNELS.appointmentsPractitioners]: route(
      { kind: 'permission', permission: 'appointment.read' },
      none,
      () => listPractitioners(db),
    ),
    [IPC_CHANNELS.appointmentsCreate]: route(
      { kind: 'permission', permission: 'appointment.write' },
      z.tuple([AppointmentInputSchema, BookingOptionsSchema]),
      (call, input, options) => write(call, (w) => createAppointment(w, input, options)),
    ),
    [IPC_CHANNELS.appointmentsUpdate]: route(
      { kind: 'permission', permission: 'appointment.write' },
      z.tuple([IdInput, VersionInput, AppointmentUpdateSchema, BookingOptionsSchema]),
      (call, id, version, input, options) =>
        write(call, (w) => updateAppointment(w, id, version, input, options)),
    ),
    [IPC_CHANNELS.appointmentsSetStatus]: route(
      { kind: 'permission', permission: 'appointment.write' },
      z.tuple([IdInput, VersionInput, AppointmentStatusChangeSchema, BookingOptionsSchema]),
      (call, id, version, change, options) =>
        write(call, (w) => setAppointmentStatus(w, id, version, change, options)),
    ),

    // --- Waiting list (T3.17) --------------------------------------------------------------------
    [IPC_CHANNELS.waitingList]: route(
      { kind: 'permission', permission: 'appointment.read' },
      none,
      () => listWaiting(db, clock()),
    ),
    [IPC_CHANNELS.waitingMatch]: route(
      { kind: 'permission', permission: 'appointment.read' },
      z.tuple([FreeSlotSchema]),
      (_call, slot) => matchWaiting(db, slot, clock()),
    ),
    [IPC_CHANNELS.waitingAdd]: route(
      { kind: 'permission', permission: 'appointment.write' },
      z.tuple([WaitingInputSchema]),
      (call, input) => write(call, (w) => addWaiting(w, input)),
    ),
    [IPC_CHANNELS.waitingUpdate]: route(
      { kind: 'permission', permission: 'appointment.write' },
      z.tuple([IdInput, VersionInput, WaitingUpdateSchema]),
      (call, id, version, input) => write(call, (w) => updateWaiting(w, id, version, input)),
    ),
    [IPC_CHANNELS.waitingRemove]: route(
      { kind: 'permission', permission: 'appointment.write' },
      z.tuple([IdInput, VersionInput]),
      async (call, id, version) => {
        await write(call, (w) => removeWaiting(w, id, version));
        return null;
      },
    ),
    [IPC_CHANNELS.waitingBook]: route(
      { kind: 'permission', permission: 'appointment.write' },
      z.tuple([IdInput, AppointmentUpdateSchema, BookingOptionsSchema]),
      (call, id, input, options) => write(call, (w) => bookWaiting(w, id, input, options)),
    ),

    // --- Reminder list (T3.9) --------------------------------------------------------------------
    [IPC_CHANNELS.remindersList]: route(
      { kind: 'permission', permission: 'appointment.read' },
      z.tuple([ReminderDayInput]),
      (_call, date) => listReminders(db, date, clock()),
    ),
    [IPC_CHANNELS.remindersRecordCall]: route(
      { kind: 'permission', permission: 'appointment.write' },
      z.tuple([IdInput, VersionInput, CallOutcomeInput]),
      async (call, id, version, outcome) => {
        await write(call, (w) => recordCall(w, id, version, outcome));
        return null;
      },
    ),

    // --- Patient documents (T3.6, clinical roles only) -------------------------------------------
    [IPC_CHANNELS.documentsList]: route(
      { kind: 'permission', permission: 'clinical.documents.read' },
      z.tuple([IdInput]),
      (_call, patientId) => listDocuments(db, patientId),
    ),
    [IPC_CHANNELS.documentsContent]: route(
      { kind: 'permission', permission: 'clinical.documents.read' },
      z.tuple([IdInput]),
      (_call, id) => readDocument(db, ctx.documentsDir, id),
    ),
    // From the clinic's own backup folders only: whoever adds documents may ask for it.
    [IPC_CHANNELS.documentsRecover]: route(
      { kind: 'permission', permission: 'clinical.documents.write' },
      z.tuple([IdInput]),
      (call, documentId) => ctx.backup.backups.recoverDocuments(call.user!.userId, { documentId }),
    ),
    [IPC_CHANNELS.documentsChoose]: route(
      { kind: 'permission', permission: 'clinical.documents.write' },
      none,
      async (call): Promise<ChosenDocument | null> => {
        const path = await ctx.backup.dialogs.chooseDocument(call.ownerId);
        if (!path) return null;
        const { type, content } = await readChosenDocument(path);
        return {
          ...chosenDocuments.register(call.ownerId, path),
          type,
          size: content.length,
        };
      },
    ),
    [IPC_CHANNELS.documentsAdd]: route(
      { kind: 'permission', permission: 'clinical.documents.write' },
      z.tuple([IdInput, FileHandleInput, DocumentInputSchema]),
      async (call, patientId, handle, input) => {
        const path = chosenDocuments.resolve(call.ownerId, handle);
        const document = await addDocument(
          { db, device, dir: ctx.documentsDir, userId: call.user!.userId, now: clock() },
          patientId,
          path,
          input,
        );
        chosenDocuments.release(handle);
        return document;
      },
    ),
    [IPC_CHANNELS.documentsCorrect]: route(
      { kind: 'permission', permission: 'clinical.documents.write' },
      z.tuple([IdInput, IdInput.nullable(), DocumentInputSchema]),
      (call, id, amendmentId, input) =>
        write(call, (w) => correctDocument(w, id, amendmentId, input)),
    ),
    [IPC_CHANNELS.documentsWithdraw]: route(
      { kind: 'permission', permission: 'clinical.documents.write' },
      z.tuple([IdInput, IdInput.nullable(), DocumentWithdrawReason]),
      (call, id, amendmentId, reason) =>
        write(call, (w) => withdrawDocument(w, id, amendmentId, reason)),
    ),

    // --- Medical history and allergies (clinical roles only) -------------------------------------
    [IPC_CHANNELS.medicalGet]: route(
      { kind: 'permission', permission: 'clinical.history.read' },
      z.tuple([IdInput]),
      (_call, patientId) => getMedicalRecord(db, patientId),
    ),
    [IPC_CHANNELS.medicalVersions]: route(
      { kind: 'permission', permission: 'clinical.history.read' },
      z.tuple([IdInput]),
      (_call, patientId) => medicalHistoryVersions(db, patientId),
    ),
    [IPC_CHANNELS.medicalSave]: route(
      { kind: 'permission', permission: 'clinical.history.write' },
      z.tuple([IdInput, IdInput.nullable(), MedicalProfileInputSchema]),
      (call, patientId, replacesId, input) =>
        write(call, (w) => saveMedicalProfile(w, patientId, replacesId, input)),
    ),
    [IPC_CHANNELS.allergyAdd]: route(
      { kind: 'permission', permission: 'clinical.history.write' },
      z.tuple([IdInput, AllergyInputSchema]),
      (call, patientId, input) => write(call, (w) => addAllergy(w, patientId, input)),
    ),
    [IPC_CHANNELS.allergyEnd]: route(
      { kind: 'permission', permission: 'clinical.history.write' },
      z.tuple([IdInput, VersionInput, AllergyEndReason]),
      (call, id, version, reason) => write(call, (w) => endAllergy(w, id, version, reason)),
    ),

    // --- Dental chart (clinical roles only) ------------------------------------------------------
    [IPC_CHANNELS.chartGet]: route(
      { kind: 'permission', permission: 'clinical.chart.read' },
      z.tuple([IdInput]),
      (_call, patientId) => getChart(db, patientId),
    ),
    [IPC_CHANNELS.chartRecord]: route(
      { kind: 'permission', permission: 'clinical.chart.write' },
      z.tuple([IdInput, FindingInputSchema]),
      (call, patientId, input) => write(call, (w) => recordFinding(w, patientId, input)),
    ),
    [IPC_CHANNELS.chartEnd]: route(
      { kind: 'permission', permission: 'clinical.chart.write' },
      z.tuple([IdInput, VersionInput, FindingEndReason]),
      (call, id, version, reason) => write(call, (w) => endFinding(w, id, version, reason)),
    ),

    // --- Clinical notes (clinical roles only) ----------------------------------------------------
    [IPC_CHANNELS.notesList]: route(
      { kind: 'permission', permission: 'clinical.notes.read' },
      z.tuple([IdInput]),
      (_call, patientId) => listNotes(db, patientId),
    ),
    [IPC_CHANNELS.notesAdd]: route(
      { kind: 'permission', permission: 'clinical.notes.write' },
      z.tuple([IdInput, NoteInputSchema]),
      (call, patientId, input) =>
        writeFromDraft(call, { form: 'note', targetId: patientId }, (w) =>
          addNote(w, patientId, input),
        ),
    ),
    [IPC_CHANNELS.notesAmend]: route(
      { kind: 'permission', permission: 'clinical.notes.write' },
      z.tuple([IdInput, AmendmentInputSchema]),
      (call, noteId, input) =>
        writeFromDraft(call, { form: 'amendment', targetId: noteId }, (w) =>
          amendNote(w, noteId, input),
        ),
    ),

    // --- Treatment plans (clinical roles only; written by dentists) ------------------------------
    [IPC_CHANNELS.plansProcedures]: route(
      { kind: 'permission', permission: 'clinical.plan.write' },
      none,
      () => listProcedures(db),
    ),
    [IPC_CHANNELS.plansList]: route(
      { kind: 'permission', permission: 'clinical.plan.read' },
      z.tuple([IdInput]),
      (_call, patientId) => listPlans(db, patientId),
    ),
    [IPC_CHANNELS.plansCreate]: route(
      { kind: 'permission', permission: 'clinical.plan.write' },
      z.tuple([IdInput, PlanInputSchema, IdInput.nullable()]),
      (call, patientId, input, optionOf) =>
        write(call, (w) => createPlan(w, patientId, input, optionOf)),
    ),
    [IPC_CHANNELS.plansUpdate]: route(
      { kind: 'permission', permission: 'clinical.plan.write' },
      z.tuple([IdInput, VersionInput, PlanInputSchema]),
      (call, id, version, input) => write(call, (w) => updatePlan(w, id, version, input)),
    ),
    [IPC_CHANNELS.plansSetStatus]: route(
      { kind: 'permission', permission: 'clinical.plan.write' },
      z.tuple([IdInput, VersionInput, PlanStatusInput]),
      (call, id, version, status) => write(call, (w) => setPlanStatus(w, id, version, status)),
    ),

    // --- Drafts of these forms: each user reaches only their own ---------------------------------
    [IPC_CHANNELS.draftsList]: route(
      { kind: 'permission', permission: 'clinical.notes.write' },
      z.tuple([IdInput]),
      (call, patientId) => listDrafts(db, call.user!.userId, patientId),
    ),
    [IPC_CHANNELS.draftsSave]: route(
      { kind: 'permission', permission: 'clinical.notes.write' },
      z.tuple([DraftInputSchema]),
      async (call, draft) => {
        await write(call, (w) => saveDraft(w.trx, call.user!.userId, draft, w.now));
        return null;
      },
    ),
    [IPC_CHANNELS.draftsDiscard]: route(
      { kind: 'permission', permission: 'clinical.notes.write' },
      z.tuple([DraftTargetSchema]),
      async (call, target) => {
        await write(call, (w) => discardDraft(w.trx, call.user!.userId, target));
        return null;
      },
    ),

    // --- Clinical examinations (clinical roles only) --------------------------------------------
    [IPC_CHANNELS.examsList]: route(
      { kind: 'permission', permission: 'clinical.notes.read' },
      z.tuple([IdInput]),
      (_call, patientId) => listExams(db, patientId),
    ),
    [IPC_CHANNELS.examsRecord]: route(
      { kind: 'permission', permission: 'clinical.notes.write' },
      z.tuple([IdInput, ExamInputSchema]),
      (call, patientId, input) =>
        writeFromDraft(call, { form: 'exam', targetId: patientId }, (w) =>
          recordExam(w, patientId, input),
        ),
    ),
    [IPC_CHANNELS.examsCorrect]: route(
      { kind: 'permission', permission: 'clinical.notes.write' },
      z.tuple([IdInput, IdInput, ExamInputSchema]),
      (call, id, baseId, input) =>
        writeFromDraft(call, { form: 'correction', targetId: id }, (w) =>
          correctExam(w, id, baseId, input),
        ),
    ),
    [IPC_CHANNELS.examsWithdraw]: route(
      { kind: 'permission', permission: 'clinical.notes.write' },
      z.tuple([IdInput, WithdrawalReasonInput]),
      (call, id, reason) =>
        // A correction that was begun has no use any more.
        writeFromDraft(call, { form: 'correction', targetId: id }, (w) =>
          withdrawExam(w, id, reason),
        ),
    ),

    // --- Treatments done (clinical roles only) --------------------------------------------------
    [IPC_CHANNELS.treatmentsProcedures]: route(
      { kind: 'permission', permission: 'clinical.chart.write' },
      none,
      () => listProcedures(db),
    ),
    [IPC_CHANNELS.treatmentsList]: route(
      { kind: 'permission', permission: 'clinical.chart.read' },
      z.tuple([IdInput]),
      (_call, patientId) => listTreatments(db, patientId),
    ),
    [IPC_CHANNELS.treatmentsRecord]: route(
      { kind: 'permission', permission: 'clinical.chart.write' },
      z.tuple([IdInput, TreatmentInputSchema]),
      (call, patientId, input) => write(call, (w) => recordTreatment(w, patientId, input)),
    ),
    [IPC_CHANNELS.treatmentsWithdraw]: route(
      { kind: 'permission', permission: 'clinical.chart.write' },
      z.tuple([IdInput, WithdrawalReasonInput]),
      (call, id, reason) => write(call, (w) => withdrawTreatment(w, id, reason)),
    ),

    // --- Users ---------------------------------------------------------------------------------
    [IPC_CHANNELS.usersList]: route(
      { kind: 'permission', permission: 'admin.users' },
      none,
      async (): Promise<UserView[]> => listUsers(db, clock()),
    ),
    [IPC_CHANNELS.usersCreate]: route(
      { kind: 'permission', permission: 'admin.users' },
      z.tuple([NewUserSchema]),
      async (call, input) => {
        const id = await write(call, (w) => createUser(w, { ...input, mustChangePassword: true }));
        return { id };
      },
    ),
    [IPC_CHANNELS.usersSetRoles]: route(
      { kind: 'permission', permission: 'admin.users', reauth: true },
      z.tuple([IdInput, z.array(Role).min(1).max(4)]),
      async (call, userId, roles) => {
        await write(call, (w) => setRoles(w, userId, roles, call.user!.userId));
        return null;
      },
    ),
    [IPC_CHANNELS.usersSetStatus]: route(
      { kind: 'permission', permission: 'admin.users' },
      z.tuple([IdInput, UserStatusInput]),
      async (call, userId, status) => {
        await write(call, (w) => setStatus(w, userId, status, call.user!.userId));
        if (status === 'disabled') await sessions.endUserSessions(userId, 'user_disabled');
        return null;
      },
    ),
    [IPC_CHANNELS.usersResetPassword]: route(
      { kind: 'permission', permission: 'admin.users', reauth: true },
      z.tuple([IdInput, PasswordInput]),
      async (call, userId, temporary) => {
        if (userId === call.user!.userId) throw new DomainError('use_change_password');
        await write(call, (w) => resetPassword(w, userId, temporary));
        await sessions.endUserSessions(userId, 'password_changed');
        return null;
      },
    ),
    [IPC_CHANNELS.usersRename]: route(
      { kind: 'permission', permission: 'admin.users' },
      z.tuple([IdInput, DisplayNameInput]),
      async (call, userId, name) => {
        await write(call, (w) => updateDisplayName(w, userId, name));
        return null;
      },
    ),
    [IPC_CHANNELS.usersUnlock]: route(
      { kind: 'permission', permission: 'admin.users' },
      z.tuple([IdInput]),
      async (call, userId) => {
        await write(call, (w) => unlockUser(w, userId));
        return null;
      },
    ),
    [IPC_CHANNELS.roleOptionsList]: route(
      { kind: 'permission', permission: 'admin.users' },
      none,
      async (): Promise<RoleOptionView[]> => {
        const enabled = await enabledRoleOptions(db);
        return Object.entries(ROLE_OPTIONS).flatMap(([role, perms]) =>
          perms.map((permission) => ({
            role: role as Role,
            permission,
            enabled: enabled.some((e) => e.role === role && e.permission === permission),
          })),
        );
      },
    ),
    [IPC_CHANNELS.roleOptionsSet]: route(
      { kind: 'permission', permission: 'admin.users', reauth: true },
      z.tuple([Role, Permission, z.boolean()]),
      async (call, role, permission, enabled) => {
        await write(call, (w) => setRoleOption(w, role, permission, enabled));
        return null;
      },
    ),
  };
}
