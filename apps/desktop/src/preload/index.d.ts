import type { DcmBridge } from '../shared/ipc';

declare global {
  interface Window {
    dcm: DcmBridge;
  }
}

export {};
