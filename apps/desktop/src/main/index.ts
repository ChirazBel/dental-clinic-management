import { join } from 'node:path';
import { app, BrowserWindow, dialog, safeStorage } from 'electron';
import { resolveDataDir } from './data-dir';
import { openDatabase, type LocalDatabase } from './db/connection';
import { registerIpcHandlers } from './ipc';
import { applyAppHardening } from './security/hardening';
import { loadOrCreateDatabaseKey } from './security/keystore';
import { configureTrustedOrigins } from './security/navigation';
import { DeviceContext } from './services/device';
import { createMainWindow, rendererPaths } from './window';

// One running instance per user: two instances writing the same database is never allowed.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

// Development and test builds never share the production data directory.
app.setPath(
  'userData',
  resolveDataDir({
    isPackaged: app.isPackaged,
    appDataDir: app.getPath('appData'),
    appName: app.getName(),
    override: process.env['DCM_DATA_DIR'],
  }),
);

applyAppHardening();

let database: LocalDatabase | null = null;

async function bootstrap(): Promise<void> {
  const dataDir = app.getPath('userData');
  const databaseFile = join(dataDir, 'clinic.db');
  const key = loadOrCreateDatabaseKey({
    file: join(dataDir, 'keystore.json'),
    existingDatabaseFile: databaseFile,
    os: safeStorage,
    allowInsecureDevKey: !app.isPackaged && process.env['DCM_INSECURE_DEV_KEYSTORE'] === '1',
  });
  database = await openDatabase({ file: databaseFile, keyHex: key.hex });
  const device = await DeviceContext.load(database.db);

  const devServerUrl = !app.isPackaged ? (process.env['ELECTRON_RENDERER_URL'] ?? null) : null;
  const paths = rendererPaths(import.meta.dirname);
  configureTrustedOrigins({ devServerUrl, rendererDir: paths.rendererDir });

  registerIpcHandlers({
    db: database.db,
    appVersion: app.getVersion(),
    deviceId: device.deviceId,
    keyProtection: key.protection,
  });

  const open = () => createMainWindow({ ...paths, rendererUrl: devServerUrl });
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
    // Startup failures are shown to the user; details stay local and contain no patient data.
    const code =
      error instanceof Error && 'code' in error
        ? String((error as { code: unknown }).code)
        : 'unknown';
    console.error('[startup] failed:', error);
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
