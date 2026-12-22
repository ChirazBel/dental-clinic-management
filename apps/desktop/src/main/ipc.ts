import { BrowserWindow, ipcMain, webContents, type IpcMainInvokeEvent } from 'electron';
import { SESSION_CHANGED_EVENT } from '../shared/ipc';
import type { DiagnosticLog } from './diagnostics';
import { createIpcDispatcher, type AccessGuard, type IpcRoutes } from './ipc-dispatch';
import type { IpcSender } from './security/navigation';
import type { SessionManager } from './services/session-manager';

export type { IpcContext } from './ipc-routes';

function describeSender(event: IpcMainInvokeEvent): IpcSender {
  const frame = event.senderFrame;
  return {
    frameUrl: frame?.url ?? null,
    isMainFrame: frame !== null && frame.parent === null,
    isAppWindow:
      event.sender.getType() === 'window' && BrowserWindow.fromWebContents(event.sender) !== null,
    webContentsId: event.sender.id,
  };
}

export function registerIpcHandlers(
  input: {
    routes: IpcRoutes;
    guard: AccessGuard;
    gate?: (channel: string) => string | null;
    sessions?: SessionManager;
  },
  log: DiagnosticLog,
): void {
  const dispatch = createIpcDispatcher(input.routes, log, input.guard, {
    ...(input.gate ? { gate: input.gate } : {}),
  });
  for (const channel of Object.keys(input.routes)) {
    ipcMain.handle(channel, (event, ...args: unknown[]) =>
      dispatch(channel, describeSender(event), args),
    );
  }
  // Tell a window when its session changed (login, lock, expiry, disabled account…). The
  // message carries no data: the renderer asks for the new state through the checked route.
  input.sessions?.onChange((ownerId) => {
    const contents = webContents.fromId(ownerId);
    if (contents && !contents.isDestroyed()) contents.send(SESSION_CHANGED_EVENT);
  });
}
