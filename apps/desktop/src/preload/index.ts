import { contextBridge, ipcRenderer } from 'electron';
import {
  IPC_CHANNELS as C,
  RECOVERY_MODE_CHANNELS as R,
  SESSION_CHANGED_EVENT,
} from '../shared/channels';
import type { DcmBridge, RestoreContext } from '../shared/ipc';

const RESTORE_CHANNELS: Record<RestoreContext, { choose: string; inspect: string; start: string }> =
  {
    setup: {
      choose: C.setupRestoreChooseFile,
      inspect: C.setupRestoreInspect,
      start: C.setupRestoreStart,
    },
    admin: { choose: C.restoreChooseFile, inspect: C.restoreInspect, start: C.restoreStart },
    recovery: { choose: R.chooseFile, inspect: R.inspect, start: R.restore },
  };
const restoreChannels = (context: RestoreContext) =>
  // Unknown contexts fall back to the most restricted (administrator) channels.
  Object.hasOwn(RESTORE_CHANNELS, context) ? RESTORE_CHANNELS[context] : RESTORE_CHANNELS.admin;

const bridge: DcmBridge = {
  system: { status: () => ipcRenderer.invoke(C.systemStatus) },
  preferences: {
    get: () => ipcRenderer.invoke(C.preferencesGet),
    set: (patch) => ipcRenderer.invoke(C.preferencesSet, patch),
  },
  session: {
    state: () => ipcRenderer.invoke(C.sessionState),
    login: (username, password) => ipcRenderer.invoke(C.sessionLogin, username, password),
    logout: () => ipcRenderer.invoke(C.sessionLogout),
    lock: () => ipcRenderer.invoke(C.sessionLock),
    unlock: (password) => ipcRenderer.invoke(C.sessionUnlock, password),
    reauth: (password) => ipcRenderer.invoke(C.sessionReauth, password),
    changePassword: (current, next) => ipcRenderer.invoke(C.sessionChangePassword, current, next),
    setPreferences: (patch) => ipcRenderer.invoke(C.sessionSetPreferences, patch),
    onChanged: (listener) => {
      // The event carries no data; the Electron event object never reaches the page.
      const handler = () => listener();
      ipcRenderer.on(SESSION_CHANGED_EVENT, handler);
      return () => void ipcRenderer.removeListener(SESSION_CHANGED_EVENT, handler);
    },
  },
  setup: {
    saveProfile: (profile) => ipcRenderer.invoke(C.setupSaveProfile, profile),
    createAdministrator: (input) => ipcRenderer.invoke(C.setupCreateAdministrator, input),
    complete: () => ipcRenderer.invoke(C.setupComplete),
  },
  recovery: {
    resetAdministrator: (input) => ipcRenderer.invoke(C.recoveryResetAdministrator, input),
    issue: () => ipcRenderer.invoke(C.recoveryIssue),
    acknowledge: (keyId, groups) => ipcRenderer.invoke(C.recoveryAcknowledge, keyId, groups),
  },
  dataProtection: { status: () => ipcRenderer.invoke(C.dataProtectionStatus) },
  app: {
    mode: () => ipcRenderer.invoke(C.appMode),
    restart: () => ipcRenderer.invoke(C.appRestart),
  },
  backup: {
    destinations: () => ipcRenderer.invoke(C.backupDestinations),
    addDestination: (label) => ipcRenderer.invoke(C.backupAddDestination, label),
    removeDestination: (id) => ipcRenderer.invoke(C.backupRemoveDestination, id),
    runNow: () => ipcRenderer.invoke(C.backupRunNow),
    history: () => ipcRenderer.invoke(C.backupHistory),
    verify: (id) => ipcRenderer.invoke(C.backupVerify, id),
    schedule: () => ipcRenderer.invoke(C.backupGetSchedule),
    setSchedule: (schedule) => ipcRenderer.invoke(C.backupSetSchedule, schedule),
    recoverDocuments: () => ipcRenderer.invoke(C.backupRecoverDocuments),
    recoverDocumentsFromFile: () => ipcRenderer.invoke(C.backupRecoverDocumentsFromFile),
  },
  restore: {
    chooseFile: (context) => ipcRenderer.invoke(restoreChannels(context).choose),
    inspect: (context, handle) => ipcRenderer.invoke(restoreChannels(context).inspect, handle),
    start: (context, handle, code, acceptMissingDocuments) =>
      ipcRenderer.invoke(restoreChannels(context).start, handle, code, acceptMissingDocuments),
  },
  clinic: {
    profile: () => ipcRenderer.invoke(C.clinicProfileGet),
    saveProfile: (profile) => ipcRenderer.invoke(C.clinicProfileSave, profile),
  },
  users: {
    list: () => ipcRenderer.invoke(C.usersList),
    create: (input) => ipcRenderer.invoke(C.usersCreate, input),
    setRoles: (userId, roles) => ipcRenderer.invoke(C.usersSetRoles, userId, roles),
    setStatus: (userId, status) => ipcRenderer.invoke(C.usersSetStatus, userId, status),
    resetPassword: (userId, temporary) =>
      ipcRenderer.invoke(C.usersResetPassword, userId, temporary),
    rename: (userId, name) => ipcRenderer.invoke(C.usersRename, userId, name),
    unlock: (userId) => ipcRenderer.invoke(C.usersUnlock, userId),
  },
  roleOptions: {
    list: () => ipcRenderer.invoke(C.roleOptionsList),
    set: (role, permission, enabled) =>
      ipcRenderer.invoke(C.roleOptionsSet, role, permission, enabled),
  },
  audit: {
    list: (query) => ipcRenderer.invoke(C.auditList, query),
    filters: () => ipcRenderer.invoke(C.auditFilters),
    verify: () => ipcRenderer.invoke(C.auditVerify),
  },
  security: {
    status: () => ipcRenderer.invoke(C.securityStatus),
  },
  documents: {
    list: (patientId) => ipcRenderer.invoke(C.documentsList, patientId),
    choose: () => ipcRenderer.invoke(C.documentsChoose),
    add: (patientId, handle, input) => ipcRenderer.invoke(C.documentsAdd, patientId, handle, input),
    correct: (id, amendmentId, input) =>
      ipcRenderer.invoke(C.documentsCorrect, id, amendmentId, input),
    withdraw: (id, amendmentId, reason) =>
      ipcRenderer.invoke(C.documentsWithdraw, id, amendmentId, reason),
    content: (id) => ipcRenderer.invoke(C.documentsContent, id),
    recover: (id) => ipcRenderer.invoke(C.documentsRecover, id),
  },
  medical: {
    get: (patientId) => ipcRenderer.invoke(C.medicalGet, patientId),
    versions: (patientId) => ipcRenderer.invoke(C.medicalVersions, patientId),
    save: (patientId, replacesId, input) =>
      ipcRenderer.invoke(C.medicalSave, patientId, replacesId, input),
    addAllergy: (patientId, input) => ipcRenderer.invoke(C.allergyAdd, patientId, input),
    endAllergy: (id, version, reason) => ipcRenderer.invoke(C.allergyEnd, id, version, reason),
  },
  chart: {
    get: (patientId) => ipcRenderer.invoke(C.chartGet, patientId),
    record: (patientId, input) => ipcRenderer.invoke(C.chartRecord, patientId, input),
    end: (id, version, reason) => ipcRenderer.invoke(C.chartEnd, id, version, reason),
  },
  drafts: {
    list: (patientId) => ipcRenderer.invoke(C.draftsList, patientId),
    save: (draft) => ipcRenderer.invoke(C.draftsSave, draft),
    discard: (target) => ipcRenderer.invoke(C.draftsDiscard, target),
  },
  notes: {
    list: (patientId) => ipcRenderer.invoke(C.notesList, patientId),
    add: (patientId, input) => ipcRenderer.invoke(C.notesAdd, patientId, input),
    amend: (noteId, input) => ipcRenderer.invoke(C.notesAmend, noteId, input),
  },
  plans: {
    procedures: () => ipcRenderer.invoke(C.plansProcedures),
    list: (patientId) => ipcRenderer.invoke(C.plansList, patientId),
    create: (patientId, input, optionOf) =>
      ipcRenderer.invoke(C.plansCreate, patientId, input, optionOf),
    update: (id, version, input) => ipcRenderer.invoke(C.plansUpdate, id, version, input),
    setStatus: (id, version, status) => ipcRenderer.invoke(C.plansSetStatus, id, version, status),
  },
  exams: {
    list: (patientId) => ipcRenderer.invoke(C.examsList, patientId),
    record: (patientId, input) => ipcRenderer.invoke(C.examsRecord, patientId, input),
    correct: (id, baseId, input) => ipcRenderer.invoke(C.examsCorrect, id, baseId, input),
    withdraw: (id, reason) => ipcRenderer.invoke(C.examsWithdraw, id, reason),
  },
  treatments: {
    procedures: () => ipcRenderer.invoke(C.treatmentsProcedures),
    list: (patientId) => ipcRenderer.invoke(C.treatmentsList, patientId),
    record: (patientId, input) => ipcRenderer.invoke(C.treatmentsRecord, patientId, input),
    withdraw: (id, reason) => ipcRenderer.invoke(C.treatmentsWithdraw, id, reason),
  },
  procedures: {
    list: () => ipcRenderer.invoke(C.proceduresList),
    add: (input) => ipcRenderer.invoke(C.proceduresAdd, input),
    update: (id, version, input) => ipcRenderer.invoke(C.proceduresUpdate, id, version, input),
    remove: (id, version) => ipcRenderer.invoke(C.proceduresRemove, id, version),
  },
  appointmentTypes: {
    list: () => ipcRenderer.invoke(C.appointmentTypesList),
    add: (input) => ipcRenderer.invoke(C.appointmentTypesAdd, input),
    update: (id, version, input) =>
      ipcRenderer.invoke(C.appointmentTypesUpdate, id, version, input),
    remove: (id, version) => ipcRenderer.invoke(C.appointmentTypesRemove, id, version),
  },
  opening: {
    get: (query) => ipcRenderer.invoke(C.openingGet, query),
    saveHours: (version, hours) => ipcRenderer.invoke(C.openingSaveHours, version, hours),
    seasons: () => ipcRenderer.invoke(C.seasonsList),
    addSeason: (input) => ipcRenderer.invoke(C.seasonsAdd, input),
    updateSeason: (id, version, input) => ipcRenderer.invoke(C.seasonsUpdate, id, version, input),
    removeSeason: (id, version) => ipcRenderer.invoke(C.seasonsRemove, id, version),
    closures: () => ipcRenderer.invoke(C.closuresList),
    addClosures: (closures) => ipcRenderer.invoke(C.closuresAdd, closures),
    removeClosure: (id, version) => ipcRenderer.invoke(C.closuresRemove, id, version),
  },
  waiting: {
    list: () => ipcRenderer.invoke(C.waitingList),
    match: (slot) => ipcRenderer.invoke(C.waitingMatch, slot),
    add: (input) => ipcRenderer.invoke(C.waitingAdd, input),
    update: (id, version, input) => ipcRenderer.invoke(C.waitingUpdate, id, version, input),
    remove: (id, version) => ipcRenderer.invoke(C.waitingRemove, id, version),
    book: (id, input, options) => ipcRenderer.invoke(C.waitingBook, id, input, options),
  },
  reminders: {
    list: (date) => ipcRenderer.invoke(C.remindersList, date),
    recordCall: (id, version, outcome) =>
      ipcRenderer.invoke(C.remindersRecordCall, id, version, outcome),
  },
  appointments: {
    list: (query) => ipcRenderer.invoke(C.appointmentsList, query),
    get: (id) => ipcRenderer.invoke(C.appointmentsGet, id),
    ofPatient: (patientId) => ipcRenderer.invoke(C.appointmentsOfPatient, patientId),
    practitioners: () => ipcRenderer.invoke(C.appointmentsPractitioners),
    create: (input, options) => ipcRenderer.invoke(C.appointmentsCreate, input, options),
    update: (id, version, input, options) =>
      ipcRenderer.invoke(C.appointmentsUpdate, id, version, input, options),
    setStatus: (id, version, change, options) =>
      ipcRenderer.invoke(C.appointmentsSetStatus, id, version, change, options),
  },
  patients: {
    search: (query) => ipcRenderer.invoke(C.patientsSearch, query),
    get: (id) => ipcRenderer.invoke(C.patientsGet, id),
    create: (input, options) => ipcRenderer.invoke(C.patientsCreate, input, options),
    update: (id, version, input) => ipcRenderer.invoke(C.patientsUpdate, id, version, input),
    duplicates: (id) => ipcRenderer.invoke(C.patientsDuplicates, id),
    merge: (input) => ipcRenderer.invoke(C.patientsMerge, input),
    separate: (id, version) => ipcRenderer.invoke(C.patientsSeparate, id, version),
  },
};

contextBridge.exposeInMainWorld('dcm', bridge);
