import { join } from 'node:path';

/**
 * Where the application keeps its database, key file and documents.
 *
 * Packaged (installed) builds always use the OS user-data directory. Development and test
 * builds never do: they use a separate "(Development)" directory, or an explicit
 * DCM_DATA_DIR, so a developer running `npm run dev` on a clinic computer can never open
 * the production database.
 */
export const DEVELOPMENT_SUFFIX = ' (Development)';

export function resolveDataDir(options: {
  isPackaged: boolean;
  /** Electron app.getPath('appData'). */
  appDataDir: string;
  /** Electron app.getName(), i.e. the productName. */
  appName: string;
  /** Value of DCM_DATA_DIR, if set. */
  override: string | undefined;
}): string {
  if (options.isPackaged) return join(options.appDataDir, options.appName);
  if (options.override) return options.override;
  return join(options.appDataDir, `${options.appName}${DEVELOPMENT_SUFFIX}`);
}
