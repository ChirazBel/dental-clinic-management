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

  usersList: 'users:list',
  usersCreate: 'users:create',
  usersSetRoles: 'users:set-roles',
  usersSetStatus: 'users:set-status',
  usersResetPassword: 'users:reset-password',
  usersRename: 'users:rename',
  usersUnlock: 'users:unlock',
  roleOptionsList: 'role-options:list',
  roleOptionsSet: 'role-options:set',
} as const;

/** Main → renderer notification: the session of this window changed; ask for the new state. */
export const SESSION_CHANGED_EVENT = 'session:changed';
