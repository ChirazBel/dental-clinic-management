import { join } from 'node:path';
import { createI18n } from '@dcm/i18n';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  powerMonitor,
  safeStorage,
  webContents,
} from 'electron';
import { DOCUMENT_EXTENSIONS } from '../shared/documents';
import type { RecoveryReason } from '../shared/ipc';
import { BackupService } from './backup/backup-service';
import { WorkerDatabaseTasks } from './backup/database-tasks';
import { verifyInstallation } from './backup/installation';
import { applyPendingRestore, DB_FILE, KEY_FILE } from './backup/restore-journal';
import { databaseThrottle, memoryThrottle, RestoreService } from './backup/restore-service';
import { resolveDataDir } from './data-dir';
import { currentSchemaVersion, openDatabase, type LocalDatabase } from './db/connection';
import {
  createDiagnosticLog,
  errorCode,
  NULL_DIAGNOSTIC_LOG,
  type DiagnosticLog,
} from './diagnostics';
import { DOCUMENTS_DIR, removePartialDocuments } from './documents/store';
import { FirstRunError, isFirstRun, prepareFirstRun, removeFirstRunLeftovers } from './first-run';
import { checkKeyInFreshProcess, runKeyCheckProcess, stopKeyChecks } from './first-run-process';
import { registerIpcHandlers } from './ipc';
import {
  AppModeState,
  FileHandles,
  firstRunRoutes,
  recoveryModeRoutes,
  restartGate,
  type NativeDialogs,
} from './ipc-backup-routes';
import type { AccessGuard } from './ipc-dispatch';
import { createAccessGuard, ipcRoutes } from './ipc-routes';
import { applyAppHardening, registerAppScheme, serveRendererFiles } from './security/hardening';
import { KeystoreError, loadOrCreateDatabaseKey } from './security/keystore';
import {
  decideLaunch,
  LAUNCH_REFUSED_EXIT_CODE,
  LAUNCH_REFUSED_MESSAGE,
  LAUNCH_REFUSED_TITLE,
  launchRejectionCode,
} from './security/launch-guard';
import { assessOsProtection } from './security/os-protection';
import { argon2SelfTest } from './security/passwords';
import { configureTrustedOrigins } from './security/navigation';
import { appendAudit } from './services/audit';
import { DeviceContext } from './services/device';
import { getPreferences } from './services/preferences';
import { SessionManager } from './services/session-manager';
import { beginRun, checkStartupIntegrity, endRun, recoveryReasonFor } from './startup-checks';
import { createMainWindow, rendererPaths } from './window';

// Development and test builds never share the production data directory. Chromium's own
// session data (HTTP cache, GPU cache, Local State) follows it, so nothing is written to the
// production directory by a development or test run.
const dataDir = resolveDataDir({
  isPackaged: app.isPackaged,
  appDataDir: app.getPath('appData'),
  appName: app.getName(),
  override: process.env['DCM_DATA_DIR'],
});

// T2.33: a packaged build accepts no command-line input except its own internal argument.
// This runs before the single-instance lock, any key access and any window, and before
// Electron starts a remote-debugging handler (after this script, in PreMainMessageLoopRun):
// app.exit() before the main message loop exists ends the process at once.
const launch = decideLaunch({
  argv: process.argv,
  isPackaged: app.isPackaged,
  hasSwitch: (name) => app.commandLine.hasSwitch(name),
});
if (!launch.allowed) {
  const code = launchRejectionCode(launch);
  createDiagnosticLog(join(dataDir, 'logs', 'diagnostics.log'), {
    mirrorToStderr: !app.isPackaged,
  }).record('launch_rejected', { code });
  console.error(`[startup] launch refused: ${code}`);
  try {
    dialog.showErrorBox(LAUNCH_REFUSED_TITLE, LAUNCH_REFUSED_MESSAGE);
  } catch {
    // No dialog possible: the exit below still happens.
  }
  app.exit(LAUNCH_REFUSED_EXIT_CODE);
}
const keyCheckProcess = launch.allowed && launch.mode === 'key_check';

// One running instance per user: two instances writing the same database is never allowed.
// The first-run key check process (T2.32) is not an instance: it opens no window and no
// database for writing, and it exits within seconds.
if (launch.allowed && !keyCheckProcess && !app.requestSingleInstanceLock()) {
  app.quit();
}
const allowInsecureDevKey = !app.isPackaged && process.env['DCM_INSECURE_DEV_KEYSTORE'] === '1';
const keyAccess = { os: safeStorage, allowInsecureDevKey };

if (!launch.allowed) {
  // Refused above; nothing else is set up while the process exits.
} else if (launch.mode === 'key_check') {
  runKeyCheckProcess({ app, safeStorage, dataDir, allowInsecureDevKey, profile: launch.profile });
} else {
  app.setPath('userData', dataDir);
  app.setPath('sessionData', dataDir);
  registerAppScheme();
  applyAppHardening();
  runApplication();
}

let database: LocalDatabase | null = null;
let log: DiagnosticLog = NULL_DIAGNOSTIC_LOG;
let sessions: SessionManager | null = null;
let backups: BackupService | null = null;
let mode: AppModeState | null = null;
/** The long database work of backups and restores runs in worker threads (T3.12, T3.14). */
const databaseTasks = new WorkerDatabaseTasks(join(import.meta.dirname, 'backup-worker.js'));

/** How often idle time and session age are checked. */
const SESSION_TICK_MS = 15_000;
/** How often the backup schedule is checked (and the delay of the start-up catch-up). */
const BACKUP_TICK_MS = 60_000;
/** A backup older than this triggers the "back up before quitting?" question. */
const QUIT_PROMPT_AFTER_MS = 24 * 3600_000;

/** How long a new installation waits for its key to be readable from a new process. */
const FIRST_RUN_KEY_TIMEOUT_MS = 120_000;
const FIRST_RUN_RETRY_MS = 2_000;

/** Shows an "open" dialog over the window that asked; null when cancelled. */
async function choosePath(
  ownerId: number,
  options: Electron.OpenDialogOptions,
): Promise<string | null> {
  const contents = webContents.fromId(ownerId);
  const parent = contents ? BrowserWindow.fromWebContents(contents) : null;
  const result = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

/** Native dialogs opened by the main process: the renderer never supplies a path. */
const dialogs: NativeDialogs = {
  chooseFolder: (ownerId) =>
    choosePath(ownerId, { properties: ['openDirectory', 'createDirectory'] }),
  chooseBackupFile: (ownerId) =>
    choosePath(ownerId, {
      properties: ['openFile'],
      filters: [{ name: 'Dental Clinic Manager backup', extensions: ['dcmbackup'] }],
    }),
  // `dontAddToRecent`: the names of patients' files stay out of the list Windows keeps.
  chooseDocument: (ownerId) =>
    choosePath(ownerId, {
      properties: ['openFile', 'dontAddToRecent'],
      filters: [{ name: 'JPEG, PNG, WebP, PDF', extensions: DOCUMENT_EXTENSIONS }],
    }),
};

function restart(): void {
  app.relaunch();
  app.quit();
}

/**
 * Normal start: complete a pending restore, open and check the database, then serve the
 * application. Throws on failure; the caller decides between recovery mode and a fatal error.
 */
async function startNormally(files: FileHandles): Promise<void> {
  const restored = await applyPendingRestore(dataDir, {
    verify: () => verifyInstallation(dataDir, keyAccess),
  });
  if (restored.outcome === 'applied') log.record('restore_applied');
  if (restored.outcome === 'rolled_back') log.record('restore_rolled_back');
  if (restored.outcome === 'finalized') log.record('restore_finalized');

  removeFirstRunLeftovers(dataDir);
  const unclean = beginRun(dataDir);
  const databaseFile = join(dataDir, DB_FILE);
  const key = await loadOrCreateDatabaseKey({
    file: join(dataDir, KEY_FILE),
    existingDatabaseFile: databaseFile,
    ...keyAccess,
  });
  if (key.rewrap === 'done') log.record('key_rewrapped');
  if (key.rewrap === 'failed') log.record('key_rewrap_failed');
  database = await openDatabase({ file: databaseFile, keyHex: key.hex });
  log.record('database_opened', {
    keyProtection: key.protection,
    schemaVersion: (await currentSchemaVersion(database.db)) ?? 'none',
  });
  const check = await checkStartupIntegrity(database.db, database.raw, {
    unclean,
    now: new Date(),
  });
  log.record('integrity_checked', { code: check });
  const device = await DeviceContext.load(database.db);

  sessions = new SessionManager(database.db, device);
  await sessions.closeStaleSessions();
  const manager = sessions;

  // The database key is handed to the backup service only (snapshot re-keying, main process).
  backups = new BackupService({
    db: database.db,
    raw: database.raw,
    dbKeyHex: key.hex,
    dataDir,
    device,
    appVersion: app.getVersion(),
    tasks: databaseTasks,
  });
  removePartialDocuments(join(dataDir, DOCUMENTS_DIR));
  const cleaned = await backups.recoverInterrupted();
  if (cleaned > 0) log.record('backup_interrupted_cleaned', { code: String(cleaned) });
  const restore = new RestoreService({
    dataDir,
    current: { db: database.db, device },
    throttle: databaseThrottle(database.db),
    tasks: databaseTasks,
    ...keyAccess,
  });
  if (restored.outcome === 'rolled_back') {
    const now = new Date();
    await database.db.transaction().execute(async (trx) => {
      await appendAudit(
        trx,
        { deviceId: device.deviceId, hlc: await device.nextHlc(trx), now },
        {
          action: 'restore.rolled_back',
          userId: null,
          entityType: 'backup',
          entityId: restored.journal.backup_id,
          details: { restore_id: restored.journal.id },
        },
      );
    });
  }
  mode = new AppModeState({
    mode: 'normal',
    restore:
      restored.outcome === 'applied' || restored.outcome === 'rolled_back'
        ? { outcome: restored.outcome, backupId: restored.journal.backup_id }
        : null,
  });
  mode.onRestartRequired(() => log.record('restore_staged', { code: 'ok' }));

  // Only the key's protection mode reaches the IPC layer, never the key itself.
  const guard = createAccessGuard(database.db, device, manager);
  registerIpcHandlers(
    {
      routes: ipcRoutes({
        db: database.db,
        device,
        appVersion: app.getVersion(),
        keyProtection: key.protection,
        sessions: manager,
        guard,
        backup: { backups, restore, dialogs, mode, restart, files },
        documentsDir: join(dataDir, DOCUMENTS_DIR),
        security: {
          // A fresh random probe each time the security page asks (never the database key).
          assessOsProtection: () => assessOsProtection(safeStorage),
          storageBackend: () =>
            process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : null,
          platform: process.platform,
          packaged: app.isPackaged,
          databaseFile: join(dataDir, DB_FILE),
        },
      }),
      guard,
      gate: restartGate(mode),
      sessions: manager,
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

  // Scheduled backups while the application runs, with a catch-up shortly after start.
  const service = backups;
  const runSchedule = () => {
    service
      .runScheduledIfDue()
      .then((results) => {
        for (const r of results ?? []) {
          log.record(r.status === 'verified' ? 'backup_completed' : 'backup_failed', {
            code: r.errorCode ?? 'ok',
          });
        }
      })
      .catch((error: unknown) => log.record('backup_schedule_failed', { code: errorCode(error) }));
  };
  setTimeout(runSchedule, BACKUP_TICK_MS).unref();
  setInterval(runSchedule, BACKUP_TICK_MS).unref();
}

/** Recovery mode: the database cannot be used; only restoring from a backup is offered. */
function startRecoveryMode(reason: RecoveryReason, files: FileHandles): void {
  log.record('recovery_mode_entered', { code: reason });
  mode = new AppModeState({ mode: 'recovery', reason });
  mode.onRestartRequired(() => log.record('restore_staged', { code: 'ok' }));
  const guard = NO_SESSION_GUARD;
  registerIpcHandlers(
    {
      routes: recoveryModeRoutes({
        restore: new RestoreService({
          dataDir,
          current: null,
          throttle: memoryThrottle(),
          tasks: databaseTasks,
          ...keyAccess,
        }),
        dialogs,
        mode,
        restart,
        files,
      }),
      guard,
      gate: restartGate(mode),
    },
    log,
  );
}

async function bootstrap(): Promise<void> {
  log = createDiagnosticLog(join(dataDir, 'logs', 'diagnostics.log'), {
    mirrorToStderr: !app.isPackaged,
  });
  log.record('app_started', { version: app.getVersion(), platform: process.platform });

  const devServerUrl = !app.isPackaged ? (process.env['ELECTRON_RENDERER_URL'] ?? null) : null;
  const paths = rendererPaths(import.meta.dirname);
  configureTrustedOrigins({ devServerUrl });
  serveRendererFiles(paths.rendererDir);

  const files = new FileHandles();
  const open = () =>
    createMainWindow({ preloadPath: paths.preloadPath, rendererUrl: devServerUrl || null });
  let windowOpen = false;

  // A new installation: the window shows "securing the encryption key" while the key is
  // verified; setup only becomes available once it is (T2.32).
  if (isFirstRun(dataDir)) {
    windowOpen = true;
    const ready = await runFirstRun(open);
    if (!ready) return;
  }

  try {
    await startNormally(files);
  } catch (error) {
    const reason = recoveryReasonFor(error);
    if (!reason) throw error;
    if (database) {
      await database.close().catch(() => undefined);
      database = null;
    }
    backups = null;
    sessions = null;
    startRecoveryMode(reason, files);
  }
  startPasswordHashingSelfTest();
  startBackupWorkerSelfTest();
  if (!windowOpen) open();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) open();
  });
}

/**
 * First start: serves only the "preparing" state while the database key is created, saved by
 * the operating system and verified from a new process. Returns true once `clinic.db` exists;
 * false when setup must stay blocked (the window then shows the error and a retry button).
 */
async function runFirstRun(openWindow: () => void): Promise<boolean> {
  log.record('first_run_started');
  // Without real OS protection (T2.33: not a published fallback key either) nothing is created
  // and no window opens: the usual fatal error.
  if (!keyAccess.allowInsecureDevKey) {
    const protection = await assessOsProtection(safeStorage);
    if (!protection.usable) {
      throw new KeystoreError(
        'No OS key protection',
        'os_protection_unavailable',
        protection.reason,
      );
    }
  }
  const preparing = new AppModeState({ mode: 'preparing' });
  const routes = firstRunRoutes({ mode: preparing, restart });
  registerIpcHandlers({ routes, guard: NO_SESSION_GUARD }, log);
  openWindow();
  startPasswordHashingSelfTest();
  try {
    const result = await prepareFirstRun({
      dataDir,
      access: keyAccess,
      checkInFreshProcess: () =>
        checkKeyInFreshProcess(app, dataDir, (detail) =>
          log.record('first_run_check_failed', { code: detail }),
        ),
      timeoutMs: FIRST_RUN_KEY_TIMEOUT_MS,
      retryIntervalMs: FIRST_RUN_RETRY_MS,
      onEvent: (event, code) =>
        log.record(
          event === 'key_set_aside' ? 'first_run_key_set_aside' : 'first_run_check_failed',
          {
            code,
          },
        ),
    });
    log.record('first_run_key_verified', { code: result.verifiedBy });
  } catch (error) {
    if (!(error instanceof FirstRunError)) {
      // Not about this first start (e.g. no OS key protection): the usual fatal error.
      throw error;
    }
    log.record('first_run_failed', { code: error.code });
    preparing.set({ mode: 'first_run_failed', reason: error.code });
    return false;
  }
  // The renderer keeps asking for the mode until the normal routes answer.
  for (const channel of Object.keys(routes)) ipcMain.removeHandler(channel);
  return true;
}

/** Access guard of the modes without a database: no session, no account, no setup. */
const NO_SESSION_GUARD: AccessGuard = {
  setupState: () => Promise.resolve({ hasUsers: false, complete: false }),
  current: () => Promise.resolve(null),
  hasSession: () => false,
  denied: () => Promise.resolve(),
};

let passwordSelfTestStarted = false;
function startPasswordHashingSelfTest(): void {
  if (passwordSelfTestStarted) return;
  passwordSelfTestStarted = true;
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
}

/**
 * Recorded in the diagnostic log like the password self-test: a packaged build whose worker or
 * native module does not load in a thread is noticed at start, not at the first backup.
 */
function startBackupWorkerSelfTest(): void {
  databaseTasks
    .selfTest()
    .then((ok) => log.record(ok ? 'backup_worker_ready' : 'backup_worker_failed'))
    .catch((error: unknown) => {
      const code = errorCode(error);
      // Quitting right after the start is not a failure.
      if (code !== 'interrupted') log.record('backup_worker_failed', { code });
    });
}

function runApplication(): void {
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
      // Why the OS key protection was refused (T2.33): a code such as public_key.
      if (error instanceof KeystoreError && error.reason) {
        log.record('os_protection_rejected', { code: error.reason });
      }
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

  /**
   * Before quitting, offer a backup when the last verified one is older than 24 hours and a
   * backup can run (native dialog, in the workstation language).
   */
  let quitChecked = false;
  app.on('before-quit', (event) => {
    if (quitChecked || !backups || !database || mode?.get().mode !== 'normal') return;
    event.preventDefault();
    quitChecked = true;
    const service = backups;
    const db = database.db;
    void (async () => {
      try {
        const overview = await service.overview();
        const last = overview.lastVerifiedAt ? Date.parse(overview.lastVerifiedAt) : 0;
        if (
          !overview.running &&
          Date.now() - last > QUIT_PROMPT_AFTER_MS &&
          (await service.canRun())
        ) {
          const i18n = await createI18n((await getPreferences(db)).language);
          const choice = await dialog.showMessageBox({
            type: 'question',
            buttons: [i18n.t('backups.quitPrompt.backUp'), i18n.t('backups.quitPrompt.skip')],
            defaultId: 0,
            cancelId: 1,
            title: i18n.t('backups.quitPrompt.title'),
            message: i18n.t('backups.quitPrompt.message'),
          });
          if (choice.response === 0) {
            // Automatic: quick with many documents, and removed later like the daily ones.
            const results = await service.run({ kind: 'scheduled', userId: null });
            for (const r of results) {
              log.record(r.status === 'verified' ? 'backup_completed' : 'backup_failed', {
                code: r.errorCode ?? 'ok',
              });
            }
          }
        }
      } catch (error) {
        log.record('backup_failed', { code: errorCode(error) });
      }
      // A snapshot in progress reads the database: it must end before the database is closed.
      await databaseTasks.stop().catch(() => undefined);
      app.quit();
    })();
  });

  app.on('will-quit', () => {
    stopKeyChecks();
    endRun(dataDir);
    if (database) {
      // better-sqlite3 closes synchronously under the hood; checkpoint the WAL first.
      database.raw.pragma('wal_checkpoint(TRUNCATE)');
      database.raw.close();
      database = null;
    }
  });
}
