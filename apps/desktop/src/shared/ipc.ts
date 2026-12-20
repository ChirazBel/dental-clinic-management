/**
 * Typed contract between the renderer and the main process.
 *
 * The renderer never touches Node.js, the filesystem or the database. It can only call
 * the functions listed here through the preload bridge; every argument is validated
 * again in the main process with the schemas below.
 */
import { z } from 'zod';
import { SUPPORTED_LANGUAGES } from '@dcm/i18n';

export { IPC_CHANNELS } from './channels';

export const ThemePreference = z.enum(['light', 'dark', 'system']);
export type ThemePreference = z.infer<typeof ThemePreference>;

export const UiPreferencesSchema = z.object({
  language: z.enum(SUPPORTED_LANGUAGES),
  theme: ThemePreference,
});
export type UiPreferences = z.infer<typeof UiPreferencesSchema>;

export const UiPreferencesPatchSchema = UiPreferencesSchema.partial().strict();
export type UiPreferencesPatch = z.infer<typeof UiPreferencesPatchSchema>;

export interface SystemStatus {
  appVersion: string;
  database: {
    ok: boolean;
    schemaVersion: string | null;
    /** `os`: key protected by Windows DPAPI / macOS Keychain. `insecure-dev`: plaintext key file, development only. */
    keyProtection: 'os' | 'insecure-dev';
  };
  deviceId: string;
  sync: {
    configured: boolean;
    pendingOutbox: number;
  };
}

/** Result envelope: errors cross the bridge as stable codes, never as stack traces. */
export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: { code: string } };

export interface DcmBridge {
  system: {
    status(): Promise<IpcResult<SystemStatus>>;
  };
  preferences: {
    get(): Promise<IpcResult<UiPreferences>>;
    set(patch: UiPreferencesPatch): Promise<IpcResult<UiPreferences>>;
  };
}
