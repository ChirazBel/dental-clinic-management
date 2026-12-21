import { join } from 'node:path';
import { app, BrowserWindow, dialog, powerMonitor, safeStorage } from 'electron';
import { resolveDataDir } from './data-dir';
import { currentSchemaVersion, openDatabase, type LocalDatabase } from './db/connection';
import {
  createDiagnosticLog,
  errorCode,
  NULL_DIAGNOSTIC_LOG,
  type DiagnosticLog,
} from './diagnostics';
import { registerIpcHandlers } from './ipc';
import { createAccessGuard } from './ipc-routes';
import { applyAppHardening, registerAppScheme, serveRendererFiles } from './security/hardening';
import { loadOrCreateDatabaseKey } from './security/keystore';
import { argon2SelfTest } from './security/passwords';
import { configureTrustedOrigins } from './security/navigation';
import { DeviceContext } from './services/device';
import { SessionManager } from './services/session-manager';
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
let sessions: SessionManager | null = null;

/** How often idle time and session age are checked. */
const SESSION_TICK_MS = 15_000;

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

  sessions = new SessionManager(database.db, device);
  await sessions.closeStaleSessions();
  const manager = sessions;

  // Only the key's protection mode reaches the IPC layer, never the key itself.
  registerIpcHandlers(
    {
      db: database.db,
      device,
      appVersion: app.getVersion(),
      keyProtection: key.protection,
      sessions: manager,
      guard: createAccessGuard(database.db, device, manager),
    },
    log,
  );

  // Inactivity lock (5 min of system idle time), 12-hour maximum session, and immediate lock
  // when the operating system locks the screen or the computer goes to sleep.
  const tick = setInterval(() => {
    manager
      .tick(powerMonitor.getSystemIdleTime() * 1000)
      .catch((error: unknown) => log.record('session_check_failed', { code: errorCode(error) }));
  }, SESSION_TICK_MS);
  tick.unref();
  for (const event of ['lock-screen', 'suspend'] as const) {
    powerMonitor.on(event as 'lock-screen', () => {
      void manager.lockAll(event === 'suspend' ? 'suspend' : 'os_lock');
    });
  }
  // A closed window takes its session with it.
  app.on('web-contents-created', (_e, contents) => {
    const id = contents.id;
    contents.once('destroyed', () => void manager.end(id, 'app_quit'));
  });

  // Known-answer test of the native Argon2id module (off the main thread, does not delay the
  // window). Recorded in the diagnostic log so a broken packaged binary is visible to support
  // and to the packaged-app launch test.
  argon2SelfTest()
    .then((ok) =>
      log.record(ok ? 'password_hashing_ready' : 'password_hashing_failed', {
        code: ok ? 'ok' : 'known_answer_mismatch',
        platform: `${process.platform}-${process.arch}`,
      }),
    )
    .catch((error: unknown) => log.record('password_hashing_failed', { code: errorCode(error) }));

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
