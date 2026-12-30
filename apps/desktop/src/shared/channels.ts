/** IPC channel names. Kept dependency-free so the sandboxed preload script stays tiny. */
export const IPC_CHANNELS = {
  systemStatus: 'system:status',
  preferencesGet: 'preferences:get',
  preferencesSet: 'preferences:set',

  sessionState: 'session:state',
  sessionLogin: 'session:login',
  sessionLogout: 'session:logout',
  sessionLock: 'session:lock',
  sessionUnlock: 'session:unlock',
  sessionReauth: 'session:reauth',
  sessionChangePassword: 'session:change-password',
  sessionSetPreferences: 'session:set-preferences',

  setupSaveProfile: 'setup:save-profile',
  setupCreateAdministrator: 'setup:create-administrator',
  setupComplete: 'setup:complete',

  recoveryResetAdministrator: 'recovery:reset-administrator',
  recoveryIssue: 'recovery:issue',
  recoveryAcknowledge: 'recovery:acknowledge',
  dataProtectionStatus: 'data-protection:status',

  clinicProfileGet: 'clinic:profile-get',
  clinicProfileSave: 'clinic:profile-save',
  openingGet: 'clinic:opening-get',
  openingSaveHours: 'clinic:opening-save-hours',
  seasonsList: 'clinic:seasons-list',
  seasonsAdd: 'clinic:seasons-add',
  seasonsUpdate: 'clinic:seasons-update',
  seasonsRemove: 'clinic:seasons-remove',
  closuresList: 'clinic:closures-list',
  closuresAdd: 'clinic:closures-add',
  closuresRemove: 'clinic:closures-remove',

  usersList: 'users:list',
  usersCreate: 'users:create',
  usersSetRoles: 'users:set-roles',
  usersSetStatus: 'users:set-status',
  usersResetPassword: 'users:reset-password',
  usersRename: 'users:rename',
  usersUnlock: 'users:unlock',
  roleOptionsList: 'role-options:list',
  roleOptionsSet: 'role-options:set',

  auditList: 'audit:list',
  auditFilters: 'audit:filters',
  auditVerify: 'audit:verify',
  securityStatus: 'security:status',

  patientsSearch: 'patients:search',
  patientsGet: 'patients:get',
  patientsCreate: 'patients:create',
  patientsUpdate: 'patients:update',
  patientsDuplicates: 'patients:duplicates',
  patientsMerge: 'patients:merge',
  patientsSeparate: 'patients:separate',
  documentsList: 'documents:list',
  documentsChoose: 'documents:choose',
  documentsAdd: 'documents:add',
  documentsCorrect: 'documents:correct',
  documentsWithdraw: 'documents:withdraw',
  documentsContent: 'documents:content',
  medicalGet: 'medical:get',
  medicalVersions: 'medical:versions',
  medicalSave: 'medical:save',
  allergyAdd: 'medical:allergy-add',
  allergyEnd: 'medical:allergy-end',
  chartGet: 'chart:get',
  chartRecord: 'chart:record',
  chartEnd: 'chart:end',
  notesList: 'notes:list',
  notesAdd: 'notes:add',
  notesAmend: 'notes:amend',

  plansProcedures: 'plans:procedures',
  plansList: 'plans:list',
  plansCreate: 'plans:create',
  plansUpdate: 'plans:update',
  plansSetStatus: 'plans:set-status',
  proceduresList: 'procedures:list',
  proceduresAdd: 'procedures:add',
  proceduresUpdate: 'procedures:update',
  proceduresRemove: 'procedures:remove',
  appointmentTypesList: 'appointment-types:list',
  appointmentTypesAdd: 'appointment-types:add',
  appointmentTypesUpdate: 'appointment-types:update',
  appointmentTypesRemove: 'appointment-types:remove',

  appointmentsList: 'appointments:list',
  appointmentsGet: 'appointments:get',
  appointmentsOfPatient: 'appointments:of-patient',
  appointmentsPractitioners: 'appointments:practitioners',
  appointmentsCreate: 'appointments:create',
  appointmentsUpdate: 'appointments:update',
  appointmentsSetStatus: 'appointments:set-status',

  waitingList: 'waiting:list',
  waitingMatch: 'waiting:match',
  waitingAdd: 'waiting:add',
  waitingUpdate: 'waiting:update',
  waitingRemove: 'waiting:remove',
  waitingBook: 'waiting:book',

  remindersList: 'reminders:list',
  remindersRecordCall: 'reminders:record-call',

  appMode: 'app:mode',
  appRestart: 'app:restart',

  backupDestinations: 'backup:list-destinations',
  backupAddDestination: 'backup:add-destination',
  backupRemoveDestination: 'backup:remove-destination',
  backupRunNow: 'backup:run-now',
  backupHistory: 'backup:history',
  backupVerify: 'backup:verify',
  backupGetSchedule: 'backup:get-schedule',
  backupSetSchedule: 'backup:set-schedule',

  restoreChooseFile: 'restore:choose-file',
  restoreInspect: 'restore:inspect',
  restoreStart: 'restore:start',

  setupRestoreChooseFile: 'setup:restore-choose-file',
  setupRestoreInspect: 'setup:restore-inspect',
  setupRestoreStart: 'setup:restore-start',
} as const;

/**
 * Channels served only in recovery mode (the database could not be opened). In that mode no
 * other channel exists except app:mode, app:restart and preferences:get.
 */
export const RECOVERY_MODE_CHANNELS = {
  chooseFile: 'recovery-mode:choose-file',
  inspect: 'recovery-mode:inspect',
  restore: 'recovery-mode:restore',
} as const;

/** Main → renderer notification: the session of this window changed; ask for the new state. */
export const SESSION_CHANGED_EVENT = 'session:changed';
