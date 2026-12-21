import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS as C, SESSION_CHANGED_EVENT } from '../shared/channels';
import type { DcmBridge } from '../shared/ipc';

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
};

contextBridge.exposeInMainWorld('dcm', bridge);
