import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { IPC_CHANNELS, UiPreferencesPatchSchema } from '../shared/ipc';
import type { Database } from './db/schema';
import type { DiagnosticLog } from './diagnostics';
import { createIpcDispatcher, route, type IpcRoutes } from './ipc-dispatch';
import type { IpcSender } from './security/navigation';
import { getPreferences, updatePreferences } from './services/preferences';
import { getSystemStatus } from './services/system-status';
import type { KeyProtection } from './security/keystore';

/**
 * What IPC handlers may use. Deliberately excludes the database key: only its protection
 * mode is ever reported to the renderer.
 */
export interface IpcContext {
  db: Kysely<Database>;
  appVersion: string;
  deviceId: string;
  keyProtection: KeyProtection;
}

export function ipcRoutes(ctx: IpcContext): IpcRoutes {
  return {
    [IPC_CHANNELS.systemStatus]: route(z.tuple([]), () => getSystemStatus(ctx.db, ctx)),
    [IPC_CHANNELS.preferencesGet]: route(z.tuple([]), () => getPreferences(ctx.db)),
    [IPC_CHANNELS.preferencesSet]: route(z.tuple([UiPreferencesPatchSchema]), (patch) =>
      updatePreferences(ctx.db, patch),
    ),
  };
}

function describeSender(event: IpcMainInvokeEvent): IpcSender {
  const frame = event.senderFrame;
  return {
    frameUrl: frame?.url ?? null,
    isMainFrame: frame !== null && frame.parent === null,
    isAppWindow:
      event.sender.getType() === 'window' && BrowserWindow.fromWebContents(event.sender) !== null,
  };
}

export function registerIpcHandlers(ctx: IpcContext, log: DiagnosticLog): void {
  const routes = ipcRoutes(ctx);
  const dispatch = createIpcDispatcher(routes, log);
  for (const channel of Object.keys(routes)) {
    ipcMain.handle(channel, (event, ...args: unknown[]) =>
      dispatch(channel, describeSender(event), args),
    );
  }
}
