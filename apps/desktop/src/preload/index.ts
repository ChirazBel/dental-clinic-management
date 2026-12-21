import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../shared/channels';
import type { DcmBridge } from '../shared/ipc';

const bridge: DcmBridge = {
  system: {
    status: () => ipcRenderer.invoke(IPC_CHANNELS.systemStatus),
  },
  preferences: {
    get: () => ipcRenderer.invoke(IPC_CHANNELS.preferencesGet),
    set: (patch) => ipcRenderer.invoke(IPC_CHANNELS.preferencesSet, patch),
  },
};

contextBridge.exposeInMainWorld('dcm', bridge);
