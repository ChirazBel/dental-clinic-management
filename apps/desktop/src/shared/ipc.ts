/**
 * Typed contract between the renderer and the main process.
 *
 * The renderer never touches Node.js, the filesystem or the database. It can only call
 * the functions listed here through the preload bridge; every argument is validated
 * again in the main process with the schemas below, and every call is checked against the
 * session of the calling window and its permissions (main/ipc-dispatch.ts).
 */
import { z } from 'zod';
import { SUPPORTED_LANGUAGES } from '@dcm/i18n';
import { Role, TOOTH_NOTATIONS, type Permission, type ToothNotation } from '@dcm/shared';
import { AUDIT_ACTION_GROUPS, type AuditDetailValue } from './audit-actions';
import type {
  ChosenDocument,
  DocumentContent,
  DocumentRecovery,
  DocumentInput,
  DocumentView,
  DocumentWithdrawReason,
} from './documents';
import type {
  AppointmentInput,
  AppointmentListQuery,
  AppointmentSaveResult,
  AppointmentStatusChange,
  AppointmentUpdateInput,
  AppointmentView,
  PatientVisits,
  BookingOptions,
  PractitionerView,
} from './appointments';
import type { AppointmentTypeInput, AppointmentTypeView } from './appointment-types';
import type { DraftInput, DraftTarget, DraftView } from './drafts';
import type { ExamInput, ExamView } from './exams';
import type { PlanInput, PlanStatus, PlanView } from './plans';
import type { ProcedureInput, ProcedureView } from './procedures';
import type { TreatmentInput, TreatmentView } from './treatments';
import type {
  ClosureInput,
  OpeningHours,
  OpeningQuery,
  OpeningView,
  PlannedClosureView,
  PlannedSeasonView,
  SeasonInput,
} from './opening';
import type { FindingEndReason, FindingInput, FindingView } from './chart';
import type { AmendmentInput, NoteInput, NoteView } from './notes';
import type { CallOutcome, ReminderList } from './reminders';
import type { FreeSlot, WaitingInput, WaitingUpdateInput, WaitingView } from './waiting';
import type {
  AllergyEndReason,
  AllergyInput,
  MedicalProfileInput,
  MedicalProfileView,
  MedicalRecordView,
} from './medical';
import type {
  MergeInput,
  PatientCreateResult,
  PatientInput,
  PatientSearchQuery,
  PatientSearchResult,
  PatientView,
  PossibleDuplicate,
} from './patients';

export { IPC_CHANNELS, RECOVERY_MODE_CHANNELS, SESSION_CHANGED_EVENT } from './channels';

export const ThemePreference = z.enum(['light', 'dark', 'system']);
export type ThemePreference = z.infer<typeof ThemePreference>;

export const UiPreferencesSchema = z.object({
  language: z.enum(SUPPORTED_LANGUAGES),
  theme: ThemePreference,
});
export type UiPreferences = z.infer<typeof UiPreferencesSchema>;

export const UiPreferencesPatchSchema = UiPreferencesSchema.partial().strict();
export type UiPreferencesPatch = z.infer<typeof UiPreferencesPatchSchema>;

/** What a user chooses for themselves, beyond what the login screen needs. */
export const UserPreferencesSchema = UiPreferencesSchema.extend({
  /** How teeth are numbered on screen. They are stored and sent as FDI codes. */
  toothNotation: z.enum(TOOTH_NOTATIONS),
});
export type UserPreferences = z.infer<typeof UserPreferencesSchema>;
export const DEFAULT_TOOTH_NOTATION: ToothNotation = 'fdi';

export const UserPreferencesPatchSchema = UserPreferencesSchema.partial().strict();
export type UserPreferencesPatch = z.infer<typeof UserPreferencesPatchSchema>;

export interface SystemStatus {
  appVersion: string;
  database: {
    ok: boolean;
    schemaVersion: string | null;
    /** `os`: key protected by Windows DPAPI / macOS Keychain. `insecure-dev`: plaintext key file, development only. */
    keyProtection: 'os' | 'insecure-dev';
  };
  deviceId: string;
  sync: {
    configured: boolean;
    pendingOutbox: number;
  };
}

// --- Input schemas (validated in the main process) ----------------------------------------------

/** Upper bounds only: the password policy itself is applied by the main process. */
export const PasswordInput = z.string().min(1).max(512);
export const UsernameInput = z.string().trim().min(1).max(64);
export const DisplayNameInput = z.string().trim().min(1).max(100);
export const IdInput = z.string().uuid();

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

export const ClinicProfileSchema = z
  .object({
    nameFr: optionalText(120),
    nameAr: optionalText(120),
    addressFr: optionalText(250),
    addressAr: optionalText(250),
    city: optionalText(80),
    phone: z
      .string()
      .trim()
      .max(30)
      .regex(/^[0-9+()\s.-]*$/)
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    email: z
      .string()
      .trim()
      .max(120)
      .transform((v) => (v === '' ? null : v))
      .pipe(z.email().nullable())
      .nullable()
      .optional(),
    taxId: optionalText(40),
    cnamConventionNumber: optionalText(40),
  })
  .strict()
  .refine((p) => Boolean(p.nameFr) || Boolean(p.nameAr), {
    message: 'name_required',
    path: ['nameFr'],
  });
export type ClinicProfileInput = z.input<typeof ClinicProfileSchema>;
export type ClinicProfile = z.output<typeof ClinicProfileSchema>;

export const NewAdministratorSchema = z
  .object({
    username: UsernameInput,
    displayName: DisplayNameInput,
    password: PasswordInput,
    /** The owner-dentist holds both roles. */
    alsoDentist: z.boolean(),
  })
  .strict();
export type NewAdministratorInput = z.infer<typeof NewAdministratorSchema>;

export const NewUserSchema = z
  .object({
    username: UsernameInput,
    displayName: DisplayNameInput,
    /** Temporary password: the user must change it at first login. */
    password: PasswordInput,
    roles: z.array(Role).min(1).max(4),
  })
  .strict();
export type NewUserInput = z.infer<typeof NewUserSchema>;

export const RecoveryResetSchema = z
  .object({
    recoveryCode: z.string().min(1).max(100),
    username: UsernameInput,
    newPassword: PasswordInput,
  })
  .strict();
export type RecoveryResetInput = z.infer<typeof RecoveryResetSchema>;

export const ConfirmationGroupsSchema = z.tuple([z.string().max(20), z.string().max(20)]);

export const UserStatusInput = z.enum(['active', 'disabled']);

// --- Views returned to the renderer -------------------------------------------------------------

export type SetupStep = 'profile' | 'administrator' | 'recovery' | 'complete';

export interface SessionUserView {
  id: string;
  username: string;
  displayName: string;
  roles: Role[];
  permissions: Permission[];
  mustChangePassword: boolean;
  preferences: UserPreferences;
}

/**
 * - `setup`: no account exists yet; the setup wizard runs (profile, then first administrator).
 * - `anonymous`: accounts exist, nobody is logged in on this window.
 * - `locked`: the session is locked (inactivity, OS lock); only that user can unlock.
 * - `active`: logged in. If `setupStep` is not `complete`, the wizard continues (recovery code).
 */
export interface SessionView {
  status: 'setup' | 'anonymous' | 'locked' | 'active';
  setupStep: SetupStep;
  user: SessionUserView | null;
  /** Workstation preferences: language and theme of the setup, login and lock screens. */
  workstation: UiPreferences;
}

export type LoginOutcome =
  | { ok: true; mustChangePassword: boolean }
  | { ok: false; code: 'invalid_credentials' }
  | { ok: false; code: 'locked'; lockedUntil: string };

export type PasswordCheckOutcome =
  | { ok: true }
  | { ok: false; code: 'invalid_credentials' | 'not_locked' }
  | { ok: false; code: 'locked'; lockedUntil: string };

export interface IssuedRecoveryCode {
  keyId: string;
  /** Shown once and never stored. Five groups separated by hyphens. */
  code: string;
  /** 1-based numbers of the two groups the administrator must retype. */
  confirmGroups: [number, number];
}

export interface DataProtectionStatus {
  recovery: {
    configured: boolean;
    acknowledged: boolean;
    createdAt: string | null;
    rotatedAt: string | null;
  };
  backup: BackupHealth;
}

/** Dashboard summary of encrypted backups (docs/PHASE2_PLAN.md §9a). */
export interface BackupHealth {
  available: true;
  /** ok: recent verified backup; attention: getting old or last attempt failed; critical: none. */
  state: 'ok' | 'attention' | 'critical';
  reason:
    | 'none'
    | 'recovery_not_configured'
    | 'no_destination'
    | 'never'
    | 'stale'
    | 'last_failed'
    | 'documents_missing'
    | 'destination_unavailable'
    | 'code_rotated';
  /** At least one destination is configured. */
  configured: boolean;
  lastSuccessAt: string | null;
  destinations: number;
  availableDestinations: number;
  schedule: BackupScheduleView;
}

export interface BackupScheduleView {
  enabled: boolean;
  /** "HH:MM", clinic time zone. */
  time: string;
}
export const BackupScheduleSchema = z
  .object({ enabled: z.boolean(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) })
  .strict();

export interface BackupDestinationView {
  id: string;
  label: string;
  path: string;
  createdAt: string;
  available: boolean;
}

export type BackupRecordStatus = 'running' | 'verified' | 'failed' | 'pruned' | 'missing';

/** `documents_missing`: the file is good, documents stored next to it are missing or damaged. */
export type BackupVerifyResult = 'verified' | 'missing' | 'documents_missing' | 'damaged';

export interface BackupRecordView {
  id: string;
  destinationId: string;
  fileName: string;
  kind: 'scheduled' | 'manual';
  startedAt: string;
  completedAt: string | null;
  status: BackupRecordStatus;
  size: number | null;
  errorCode: string | null;
  verifiedAt: string | null;
  missingDocuments: number;
}

export interface BackupRunResultView {
  destinationId: string;
  backupId: string;
  status: 'verified' | 'failed';
  errorCode: string | null;
  /** Documents missing or damaged on this computer, so not in the backup. */
  missingDocuments: number;
}

/** A backup file chosen in the native dialog; the path stays in the main process. */
export interface ChosenBackupFile {
  handle: string;
  fileName: string;
}

export interface BackupFileSummary {
  backupId: string;
  createdAt: string;
  appVersion: string;
  schemaVersion: string;
  compatible: boolean;
  needsRecoveryCode: boolean;
  sameClinic: boolean | null;
  /**
   * Where the patient documents are: in the file, in the folder next to it (automatic backups),
   * or in such a folder that is not there.
   */
  documents: 'included' | 'separate' | 'separate_folder_missing';
}

export const FileHandleInput = z.string().regex(/^[0-9a-f]{32}$/);
/** Recovery code as typed (normalised in the main process), or null when not needed. */
export const RecoveryCodeInput = z.string().min(1).max(200).nullable();

export type RestoreContext = 'setup' | 'admin' | 'recovery';

export type RecoveryReason =
  | 'key_unavailable'
  | 'database_unreadable'
  | 'integrity_failed'
  | 'migration_failed'
  | 'restore_journal_corrupt';

export type AppModeView =
  | {
      mode: 'normal';
      /** Outcome of a restore applied at this start, shown once to the user. */
      restore: { outcome: 'applied' | 'rolled_back'; backupId: string } | null;
    }
  | { mode: 'recovery'; reason: RecoveryReason }
  | { mode: 'restart_required' }
  /** New installation: the database key is being saved and verified (T2.32). */
  | { mode: 'preparing' }
  /** New installation whose key could not be shown to be saved: setup stays blocked. */
  | { mode: 'first_run_failed'; reason: FirstRunFailureReason };

export type FirstRunFailureReason = 'key_not_persisted' | 'key_verification_failed';

export interface UserView {
  id: string;
  username: string;
  displayName: string;
  status: 'active' | 'disabled';
  roles: Role[];
  mustChangePassword: boolean;
  lockedUntil: string | null;
}

export interface RoleOptionView {
  role: Role;
  permission: Permission;
  enabled: boolean;
}

// --- Audit log viewer (T2.10) --------------------------------------------------------------------

/** A calendar date (Africa/Tunis) typed in a date field: YYYY-MM-DD. */
export const LocalDateInput = z.iso.date();

export const AuditListQuerySchema = z
  .object({
    /** Entries strictly older than this local sequence number (paging). */
    before: z.number().int().positive().optional(),
    limit: z.number().int().min(1).max(100).optional(),
    from: LocalDateInput.optional(),
    to: LocalDateInput.optional(),
    /** A user id, or 'system' for entries written without a logged-in user. */
    userId: z.union([z.literal('system'), z.uuid()]).optional(),
    deviceId: z.uuid().optional(),
    entityType: z
      .string()
      .regex(/^[a-z_]{1,64}$/)
      .optional(),
    group: z.enum(AUDIT_ACTION_GROUPS).optional(),
  })
  .strict()
  .refine((q) => !q.from || !q.to || q.from <= q.to, { path: ['to'], message: 'date_range' });
export type AuditListQuery = z.infer<typeof AuditListQuerySchema>;

/**
 * One audit entry as the viewer receives it: no hash, no link, no HLC and no raw details. Only
 * allow-listed detail fields with values of the expected shape (shared/audit-actions.ts);
 * `withheld` counts the others.
 */
export interface AuditEntryView {
  seq: number;
  occurredAt: string;
  deviceId: string;
  user: { id: string; username: string | null; displayName: string | null } | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  details: Record<string, AuditDetailValue>;
  withheld: number;
}

export interface AuditListResult {
  entries: AuditEntryView[];
  /** Pass as `before` to get the next (older) page; null on the last page. */
  nextBefore: number | null;
}

export interface AuditFilterOptions {
  users: { id: string; username: string; displayName: string }[];
  devices: string[];
  currentDeviceId: string;
}

/**
 * - `intact`: no alteration found, and every backup file of this installation that was read was
 *   authenticated and agreed (at least one); no recorded backup is missing from a connected folder.
 * - `attention`: no alteration found in the log, but a backup file that should have confirmed it is
 *   damaged, unauthenticated or missing from a connected folder: never reported as intact.
 * - `intact_unconfirmed`: no alteration found, nothing to compare with (no backup, folders away).
 * - `broken`: the log contradicts itself or an authenticated anchor.
 */
export type AuditIntegrityStatus = 'intact' | 'attention' | 'intact_unconfirmed' | 'broken';

export type AuditAttentionReason = 'damaged_files' | 'missing_files';

export type AuditIntegrityProblem =
  | 'broken_link'
  | 'hash_mismatch'
  | 'anchor_missing'
  | 'anchor_record_invalid'
  | 'anchor_record_mismatch'
  | 'backup_record_missing'
  | 'backup_entry_missing';

/** Result of an explicit verification. Codes, counts and dates only: never a hash. */
export interface AuditVerificationView {
  status: AuditIntegrityStatus;
  problem: AuditIntegrityProblem | null;
  deviceId: string | null;
  brokenAt: { seq: number; occurredAt: string | null } | null;
  unconfirmedReason: 'no_backups' | 'files_unavailable' | null;
  entries: number;
  devices: number;
  anchors: number;
  /** Why the result is `attention` (empty otherwise). */
  attention: AuditAttentionReason[];
  /**
   * Backup files: `checked` = files of this installation selected and read (newest per folder and
   * per computer); `confirmed` = authenticated and in agreement; `damaged` = present but unreadable,
   * unauthenticated or not matching their record; `missing` = recorded newest backups absent from
   * a folder that could be read; `ignored` = other installations' files and files that are not
   * backups (never take a place of this installation's files).
   */
  files: { checked: number; confirmed: number; damaged: number; missing: number; ignored: number };
  /** Active backup folders that could and could not be read now (an unplugged disk). */
  folders: { reachable: number; unreachable: number };
  /** Start of the newest backup the audit trail records (`backup.created`). */
  newestRecordedAt: string | null;
  confirmedUpTo: string | null;
  checkedAt: string;
}

// --- Security overview (read-only) ----------------------------------------------------------------

export type OsKeyStore =
  | 'windows_dpapi'
  | 'macos_keychain'
  | 'linux_secret_service'
  | 'linux_kwallet'
  | 'linux_other'
  | 'development_file';

/**
 * The security configuration in force, read from the running application: the fixed policy
 * constants the code enforces, the database cipher reported by SQLite, a live check of the OS
 * key protection, and counts. Never a key, a hash, a password or a recovery code.
 */
export interface SecurityStatusView {
  policy: {
    passwordMinLength: number;
    passwordMaxLength: number;
    passwordHashing: {
      algorithm: 'argon2id';
      memoryKiB: number;
      iterations: number;
      parallelism: number;
    };
    lockout: { failedAttempts: number; firstLockMinutes: number; maxLockMinutes: number };
    idleLockMinutes: number;
    maxSessionHours: number;
    reauthWindowMinutes: number;
  };
  database: {
    /** The cipher the connection is configured with; not proof on its own. */
    cipher: string | null;
    /** Checked on the files: plaintext header, plaintext WAL pages, readable without the key. */
    atRest:
      | { encrypted: true; wal: 'absent' | 'present' }
      | {
          encrypted: false;
          problem:
            'plaintext_database' | 'plaintext_wal' | 'readable_without_key' | 'unreadable_database';
        };
  };
  keyProtection: {
    mode: 'os' | 'insecure-dev';
    store: OsKeyStore;
    /** Checked when the page asks: the OS encrypts a random probe now. */
    check: { usable: true } | { usable: false; reason: string };
    checkedAt: string;
  };
  launchGuard: { enforced: boolean };
  recovery: DataProtectionStatus['recovery'];
  accounts: {
    active: number;
    administrators: number;
    locked: number;
    mustChangePassword: number;
  };
  lastAuditVerification: {
    at: string;
    result: string;
    by: { username: string; displayName: string } | null;
  } | null;
}

/** Result envelope: errors cross the bridge as stable codes, never as stack traces. */
export type IpcResult<T> =
  { ok: true; value: T } | { ok: false; error: { code: string; issues?: string[] } };

export interface DcmBridge {
  system: {
    status(): Promise<IpcResult<SystemStatus>>;
  };
  /** Workstation defaults (setup, login and lock screens). */
  preferences: {
    get(): Promise<IpcResult<UiPreferences>>;
    set(patch: UiPreferencesPatch): Promise<IpcResult<UiPreferences>>;
  };
  session: {
    state(): Promise<IpcResult<SessionView>>;
    login(username: string, password: string): Promise<IpcResult<LoginOutcome>>;
    logout(): Promise<IpcResult<null>>;
    lock(): Promise<IpcResult<null>>;
    unlock(password: string): Promise<IpcResult<PasswordCheckOutcome>>;
    reauth(password: string): Promise<IpcResult<PasswordCheckOutcome>>;
    changePassword(current: string, next: string): Promise<IpcResult<null>>;
    /** Preferences of the logged-in user. */
    setPreferences(patch: UserPreferencesPatch): Promise<IpcResult<UserPreferences>>;
    /** Called whenever this window's session changes (login, lock, expiry…). */
    onChanged(listener: () => void): () => void;
  };
  setup: {
    saveProfile(profile: ClinicProfileInput): Promise<IpcResult<null>>;
    createAdministrator(input: NewAdministratorInput): Promise<IpcResult<null>>;
    /** Requires an acknowledged recovery code. */
    complete(): Promise<IpcResult<null>>;
  };
  recovery: {
    /** From the login screen, when no administrator can log in. */
    resetAdministrator(input: RecoveryResetInput): Promise<IpcResult<null>>;
    /** First code (setup) or a new one (rotation; needs a recent password confirmation). */
    issue(): Promise<IpcResult<IssuedRecoveryCode>>;
    /** The administrator retyped the requested groups and stored the code safely. */
    acknowledge(keyId: string, groups: [string, string]): Promise<IpcResult<null>>;
  };
  dataProtection: {
    status(): Promise<IpcResult<DataProtectionStatus>>;
  };
  app: {
    mode(): Promise<IpcResult<AppModeView>>;
    /** Only after a restore was staged or in recovery mode. */
    restart(): Promise<IpcResult<null>>;
  };
  backup: {
    destinations(): Promise<IpcResult<BackupDestinationView[]>>;
    /** Opens the native folder dialog; null when cancelled. */
    addDestination(label: string | null): Promise<IpcResult<BackupDestinationView | null>>;
    removeDestination(id: string): Promise<IpcResult<null>>;
    runNow(): Promise<IpcResult<BackupRunResultView[]>>;
    history(): Promise<IpcResult<BackupRecordView[]>>;
    verify(id: string): Promise<IpcResult<BackupVerifyResult>>;
    schedule(): Promise<IpcResult<BackupScheduleView>>;
    setSchedule(schedule: BackupScheduleView): Promise<IpcResult<BackupScheduleView>>;
    /** Brings missing or damaged documents back from the backup folders. */
    recoverDocuments(): Promise<IpcResult<DocumentRecovery>>;
    /** The same from one backup, chosen in the native dialog; null when cancelled. */
    recoverDocumentsFromFile(): Promise<IpcResult<DocumentRecovery | null>>;
  };
  restore: {
    /** Opens the native file dialog; null when cancelled. */
    chooseFile(context: RestoreContext): Promise<IpcResult<ChosenBackupFile | null>>;
    inspect(context: RestoreContext, handle: string): Promise<IpcResult<BackupFileSummary>>;
    /**
     * Prepares the restore; the application must then restart. `documents_missing`: documents
     * stored next to the backup were not found, and `acceptMissingDocuments` was false.
     */
    start(
      context: RestoreContext,
      handle: string,
      recoveryCode: string | null,
      acceptMissingDocuments: boolean,
    ): Promise<IpcResult<{ restartRequired: true }>>;
  };
  clinic: {
    profile(): Promise<IpcResult<ClinicProfile | null>>;
    saveProfile(profile: ClinicProfileInput): Promise<IpcResult<ClinicProfile>>;
  };
  /** Opening hours and closed days: read by every user, changed by administrators. */
  opening: {
    get(query: OpeningQuery): Promise<IpcResult<OpeningView>>;
    /** `version`: the hours they are based on, or null for the first time. */
    saveHours(version: number | null, hours: OpeningHours): Promise<IpcResult<null>>;
    /** Periods with their own hours, not over yet, and the appointments these leave outside. */
    seasons(): Promise<IpcResult<PlannedSeasonView[]>>;
    addSeason(input: SeasonInput): Promise<IpcResult<null>>;
    updateSeason(id: string, version: number, input: SeasonInput): Promise<IpcResult<null>>;
    removeSeason(id: string, version: number): Promise<IpcResult<null>>;
    /** Closures not over yet, with the number of appointments booked meanwhile. */
    closures(): Promise<IpcResult<PlannedClosureView[]>>;
    addClosures(closures: ClosureInput[]): Promise<IpcResult<null>>;
    removeClosure(id: string, version: number): Promise<IpcResult<null>>;
  };
  users: {
    list(): Promise<IpcResult<UserView[]>>;
    create(input: NewUserInput): Promise<IpcResult<{ id: string }>>;
    setRoles(userId: string, roles: Role[]): Promise<IpcResult<null>>;
    setStatus(userId: string, status: 'active' | 'disabled'): Promise<IpcResult<null>>;
    resetPassword(userId: string, temporaryPassword: string): Promise<IpcResult<null>>;
    rename(userId: string, displayName: string): Promise<IpcResult<null>>;
    /** Lifts the lock after repeated failed logins. */
    unlock(userId: string): Promise<IpcResult<null>>;
  };
  roleOptions: {
    list(): Promise<IpcResult<RoleOptionView[]>>;
    set(role: Role, permission: Permission, enabled: boolean): Promise<IpcResult<null>>;
  };
  audit: {
    list(query: AuditListQuery): Promise<IpcResult<AuditListResult>>;
    filters(): Promise<IpcResult<AuditFilterOptions>>;
    /** Explicit verification; recorded in the audit log as `audit.verified`. */
    verify(): Promise<IpcResult<AuditVerificationView>>;
  };
  security: {
    status(): Promise<IpcResult<SecurityStatusView>>;
  };
  /** Patient documents: clinical roles only. */
  documents: {
    list(patientId: string): Promise<IpcResult<DocumentView[]>>;
    /** Opens the native file dialog; null when cancelled. */
    choose(): Promise<IpcResult<ChosenDocument | null>>;
    add(patientId: string, handle: string, input: DocumentInput): Promise<IpcResult<DocumentView>>;
    /** `amendmentId`: the state the user was looking at. Refused with `stale_version` if older. */
    correct(
      id: string,
      amendmentId: string | null,
      input: DocumentInput,
    ): Promise<IpcResult<DocumentView>>;
    withdraw(
      id: string,
      amendmentId: string | null,
      reason: DocumentWithdrawReason,
    ): Promise<IpcResult<DocumentView>>;
    content(id: string): Promise<IpcResult<DocumentContent>>;
    /** Brings this document back from the backup folders. */
    recover(id: string): Promise<IpcResult<DocumentRecovery>>;
  };
  /** Medical history and allergies: clinical roles only. */
  medical: {
    get(patientId: string): Promise<IpcResult<MedicalRecordView>>;
    /** Every saved version of the medical history, the latest first. */
    versions(patientId: string): Promise<IpcResult<MedicalProfileView[]>>;
    /** Adds a version. `replacesId`: the version it is based on, or null for the first. */
    save(
      patientId: string,
      replacesId: string | null,
      input: MedicalProfileInput,
    ): Promise<IpcResult<MedicalRecordView>>;
    addAllergy(patientId: string, input: AllergyInput): Promise<IpcResult<MedicalRecordView>>;
    endAllergy(
      id: string,
      version: number,
      reason: AllergyEndReason,
    ): Promise<IpcResult<MedicalRecordView>>;
  };
  /** Dental chart: clinical roles only. Each call returns every finding, ended ones included. */
  chart: {
    get(patientId: string): Promise<IpcResult<FindingView[]>>;
    record(patientId: string, input: FindingInput): Promise<IpcResult<FindingView[]>>;
    end(id: string, version: number, reason: FindingEndReason): Promise<IpcResult<FindingView[]>>;
  };
  /** Clinical notes: clinical roles only. Each call returns every note, the latest first. */
  notes: {
    list(patientId: string): Promise<IpcResult<NoteView[]>>;
    add(patientId: string, input: NoteInput): Promise<IpcResult<NoteView[]>>;
    /** Adds to a note, corrects it or withdraws it; the note itself never changes. */
    amend(noteId: string, input: AmendmentInput): Promise<IpcResult<NoteView[]>>;
  };
  /** Treatment plans: clinical roles only. Each write returns every plan, the latest first. */
  plans: {
    /** What can be added to a plan, with the usual fees. */
    procedures(): Promise<IpcResult<ProcedureView[]>>;
    list(patientId: string): Promise<IpcResult<PlanView[]>>;
    /** `optionOf`: the plan that this one is another option of. */
    create(
      patientId: string,
      input: PlanInput,
      optionOf: string | null,
    ): Promise<IpcResult<PlanView[]>>;
    /** Drafts only. */
    update(id: string, version: number, input: PlanInput): Promise<IpcResult<PlanView[]>>;
    /** Accepting a plan declines its other options that are still drafts. */
    setStatus(id: string, version: number, status: PlanStatus): Promise<IpcResult<PlanView[]>>;
  };
  /** What the logged-in user is typing about a patient; never that of someone else. */
  drafts: {
    list(patientId: string): Promise<IpcResult<DraftView[]>>;
    save(draft: DraftInput): Promise<IpcResult<null>>;
    discard(target: DraftTarget): Promise<IpcResult<null>>;
  };
  /** Clinical examinations: clinical roles only. Each write returns them all, the latest first. */
  exams: {
    list(patientId: string): Promise<IpcResult<ExamView[]>>;
    record(patientId: string, input: ExamInput): Promise<IpcResult<ExamView[]>>;
    /** `baseId`: the version being corrected, which stays readable. */
    correct(id: string, baseId: string, input: ExamInput): Promise<IpcResult<ExamView[]>>;
    /** For an examination recorded by mistake. Final. */
    withdraw(id: string, reason: string): Promise<IpcResult<ExamView[]>>;
  };
  /** Treatments done: clinical roles only. Each write returns them all, the last done first. */
  treatments: {
    /** What can be recorded, with the usual fees. */
    procedures(): Promise<IpcResult<ProcedureView[]>>;
    list(patientId: string): Promise<IpcResult<TreatmentView[]>>;
    record(patientId: string, input: TreatmentInput): Promise<IpcResult<TreatmentView[]>>;
    /** For a treatment recorded by mistake. Final. */
    withdraw(id: string, reason: string): Promise<IpcResult<TreatmentView[]>>;
  };
  /** Procedures of the clinic: administrators. Each call returns the whole list. */
  procedures: {
    list(): Promise<IpcResult<ProcedureView[]>>;
    add(input: ProcedureInput): Promise<IpcResult<ProcedureView[]>>;
    update(id: string, version: number, input: ProcedureInput): Promise<IpcResult<ProcedureView[]>>;
    remove(id: string, version: number): Promise<IpcResult<ProcedureView[]>>;
  };
  /** Types of appointments: read by every user, changed by administrators. */
  appointmentTypes: {
    /** The types that can be chosen, by name. */
    list(): Promise<IpcResult<AppointmentTypeView[]>>;
    add(input: AppointmentTypeInput): Promise<IpcResult<null>>;
    update(id: string, version: number, input: AppointmentTypeInput): Promise<IpcResult<null>>;
    /** Appointments that have it keep it. */
    remove(id: string, version: number): Promise<IpcResult<null>>;
  };
  /** Create, update and setStatus answer `overlap` (nothing saved) until the user confirms it. */
  appointments: {
    list(query: AppointmentListQuery): Promise<IpcResult<AppointmentView[]>>;
    get(id: string): Promise<IpcResult<AppointmentView>>;
    /** Every appointment of a patient, past and to come. */
    ofPatient(patientId: string): Promise<IpcResult<PatientVisits>>;
    /** Dentists who can be given appointments. */
    practitioners(): Promise<IpcResult<PractitionerView[]>>;
    create(
      input: AppointmentInput,
      options: BookingOptions,
    ): Promise<IpcResult<AppointmentSaveResult>>;
    /** Moves or edits. Refused with `stale_version` if it changed since `version` was read. */
    update(
      id: string,
      version: number,
      input: AppointmentUpdateInput,
      options: BookingOptions,
    ): Promise<IpcResult<AppointmentSaveResult>>;
    setStatus(
      id: string,
      version: number,
      change: AppointmentStatusChange,
      options: BookingOptions,
    ): Promise<IpcResult<AppointmentSaveResult>>;
  };
  /** Patients waiting for an appointment or an earlier one. */
  waiting: {
    /** Urgent first, then whoever has waited longest. */
    list(): Promise<IpcResult<WaitingView[]>>;
    /** Patients who could be offered that time. */
    match(slot: FreeSlot): Promise<IpcResult<WaitingView[]>>;
    add(input: WaitingInput): Promise<IpcResult<WaitingView>>;
    update(id: string, version: number, input: WaitingUpdateInput): Promise<IpcResult<WaitingView>>;
    remove(id: string, version: number): Promise<IpcResult<null>>;
    /** Books an appointment and takes the patient off the list, or neither. */
    book(
      id: string,
      input: AppointmentUpdateInput,
      options: BookingOptions,
    ): Promise<IpcResult<AppointmentSaveResult>>;
  };
  /** Whom to call about the appointments of a day. */
  reminders: {
    /** Null: the next day the clinic works. */
    list(date: string | null): Promise<IpcResult<ReminderList>>;
    /** A call that reached nobody, about the appointment as it was in that version. */
    recordCall(
      appointmentId: string,
      version: number,
      outcome: CallOutcome,
    ): Promise<IpcResult<null>>;
  };
  patients: {
    search(query: PatientSearchQuery): Promise<IpcResult<PatientSearchResult>>;
    get(id: string): Promise<IpcResult<PatientView>>;
    create(
      input: PatientInput,
      options: { confirmedNew: boolean },
    ): Promise<IpcResult<PatientCreateResult>>;
    /** Refused with `stale_version` if the patient changed since `version` was read. */
    update(id: string, version: number, input: PatientInput): Promise<IpcResult<PatientView>>;
    /** Files that may be the same person as this one. */
    duplicates(id: string): Promise<IpcResult<PossibleDuplicate[]>>;
    /** Merges a duplicate into the file that is kept, and returns the latter. */
    merge(input: MergeInput): Promise<IpcResult<PatientView>>;
    /** Undoes a merge; `id` is the merged file. Returns the file it was merged into. */
    separate(id: string, version: number): Promise<IpcResult<PatientView>>;
  };
}
