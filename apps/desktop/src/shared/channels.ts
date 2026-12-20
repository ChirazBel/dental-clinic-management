/** IPC channel names. Kept dependency-free so the sandboxed preload script stays tiny. */
export const IPC_CHANNELS = {
  systemStatus: 'system:status',
  preferencesGet: 'preferences:get',
  preferencesSet: 'preferences:set',
} as const;
