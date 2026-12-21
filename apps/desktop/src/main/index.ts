import { join } from 'node:path';
import { app, BrowserWindow, dialog, safeStorage } from 'electron';
import { resolveDataDir } from './data-dir';
import { currentSchemaVersion, openDatabase, type LocalDatabase } from './db/connection';
import {
  createDiagnosticLog,
  errorCode,
  NULL_DIAGNOSTIC_LOG,
  type DiagnosticLog,
} from './diagnostics';
import { registerIpcHandlers } from './ipc';
import { applyAppHardening, registerAppScheme, serveRendererFiles } from './security/hardening';
import { loadOrCreateDatabaseKey } from './security/keystore';
import { configureTrustedOrigins } from './security/navigation';
import { DeviceContext } from './services/device';
import { createMainWindow, rendererPaths } from './window';

// One running instance per user: two instances writing the same database is never allowed.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

// Development and test builds never share the production data directory. Chromium's own
// session data (HTTP cache, GPU cache, Local State) follows it, so nothing is written to the
// production directory by a development or test run.
const dataDir = resolveDataDir({
  isPackaged: app.isPackaged,
  appDataDir: app.getPath('appData'),
  appName: app.getName(),
  override: process.env['DCM_DATA_DIR'],
});
app.setPath('userData', dataDir);
app.setPath('sessionData', dataDir);

registerAppScheme();
applyAppHardening();

let database: LocalDatabase | null = null;
let log: DiagnosticLog = NULL_DIAGNOSTIC_LOG;

async function bootstrap(): Promise<void> {
  log = createDiagnosticLog(join(dataDir, 'logs', 'diagnostics.log'), {
    mirrorToStderr: !app.isPackaged,
  });
  log.record('app_started', { version: app.getVersion(), platform: process.platform });

  const databaseFile = join(dataDir, 'clinic.db');
  const key = await loadOrCreateDatabaseKey({
    file: join(dataDir, 'keystore.json'),
    existingDatabaseFile: databaseFile,
    os: safeStorage,
    allowInsecureDevKey: !app.isPackaged && process.env['DCM_INSECURE_DEV_KEYSTORE'] === '1',
  });
  if (key.rewrap === 'done') log.record('key_rewrapped');
  if (key.rewrap === 'failed') log.record('key_rewrap_failed');
  database = await openDatabase({ file: databaseFile, keyHex: key.hex });
  log.record('database_opened', {
    keyProtection: key.protection,
    schemaVersion: (await currentSchemaVersion(database.db)) ?? 'none',
  });
  const device = await DeviceContext.load(database.db);

  const devServerUrl = !app.isPackaged ? (process.env['ELECTRON_RENDERER_URL'] ?? null) : null;
  const paths = rendererPaths(import.meta.dirname);
  configureTrustedOrigins({ devServerUrl });
  serveRendererFiles(paths.rendererDir);

  // Only the key's protection mode reaches the IPC layer, never the key itself.
  registerIpcHandlers(
    {
      db: database.db,
      appVersion: app.getVersion(),
      deviceId: device.deviceId,
      keyProtection: key.protection,
    },
    log,
  );

  const open = () =>
    createMainWindow({ preloadPath: paths.preloadPath, rendererUrl: devServerUrl || null });
  open();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) open();
  });
}

app.on('second-instance', () => {
  const [window] = BrowserWindow.getAllWindows();
  if (window) {
    if (window.isMinimized()) window.restore();
    window.focus();
  }
});

app
  .whenReady()
  .then(bootstrap)
  .catch((error: unknown) => {
    // Startup failures are shown to the user and recorded as a code only: no message, no
    // stack trace (a driver message could quote SQL), no patient data.
    const code = errorCode(error);
    log.record('startup_failed', { code });
    console.error(`[startup] failed: ${code}`);
    dialog.showErrorBox(
      'Démarrage impossible / تعذّر التشغيل / Startup failed',
      `La base de données locale n'a pas pu être ouverte.\nتعذّر فتح قاعدة البيانات المحلية.\nThe local database could not be opened.\n\n(${code})`,
    );
    app.exit(1);
  });

app.on('window-all-closed', () => {
  app.quit();
});

app.on('will-quit', () => {
  if (database) {
    // better-sqlite3 closes synchronously under the hood; checkpoint the WAL first.
    database.raw.pragma('wal_checkpoint(TRUNCATE)');
    database.raw.close();
    database = null;
  }
});
