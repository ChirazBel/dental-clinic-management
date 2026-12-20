import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import type { Kysely } from 'kysely';
import { ZodError } from 'zod';
import { IPC_CHANNELS, type IpcResult } from '../shared/ipc';
import type { Database } from './db/schema';
import { getPreferences, updatePreferences } from './services/preferences';
import { getSystemStatus } from './services/system-status';
import type { KeyProtection } from './security/keystore';
import { isTrustedRendererUrl } from './security/navigation';

export interface IpcContext {
  db: Kysely<Database>;
  appVersion: string;
  deviceId: string;
  keyProtection: KeyProtection;
}

let rendererConnected = false;

/**
 * Wraps a handler: rejects calls from untrusted frames and converts failures into stable
 * error codes. Error details are written to the main-process log without patient data.
 */
function handle<T>(channel: string, fn: (...args: unknown[]) => Promise<T>): void {
  ipcMain.handle(
    channel,
    async (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<IpcResult<T>> => {
      const url = event.senderFrame?.url ?? '';
      if (!isTrustedRendererUrl(url)) {
        return { ok: false, error: { code: 'forbidden' } };
      }
      try {
        const value = await fn(...args);
        if (!rendererConnected) {
          rendererConnected = true;
          // Startup marker read by scripts/smoke-packaged.mjs. Contains no data.
          process.stdout.write('[dcm] renderer connected\n');
        }
        return { ok: true, value };
      } catch (error) {
        if (error instanceof ZodError) return { ok: false, error: { code: 'invalid_input' } };
        console.error(`[ipc] ${channel} failed:`, error instanceof Error ? error.name : 'unknown');
        return { ok: false, error: { code: 'internal' } };
      }
    },
  );
}

export function registerIpcHandlers(ctx: IpcContext): void {
  handle(IPC_CHANNELS.systemStatus, () => getSystemStatus(ctx.db, ctx));
  handle(IPC_CHANNELS.preferencesGet, () => getPreferences(ctx.db));
  handle(IPC_CHANNELS.preferencesSet, (patch) => updatePreferences(ctx.db, patch));
}
