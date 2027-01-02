import {
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
  closeSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import {
  syntheticPdf,
  syntheticPng,
  syntheticScan,
} from '../src/main/test-fixtures/synthetic-documents';

// Launch the app directory (not the bundle) so Electron reads package.json for name and version.
const appDir = join(import.meta.dirname, '..');
const isLinux = process.platform === 'linux';
/**
 * Whether the E2E app has real OS key protection. Playwright's Electron loader adds Chromium's
 * `--use-mock-keychain` and `--password-store=basic` to every launch. Windows DPAPI ignores
 * both. On macOS the mock keychain wraps keys with a published password and on Linux the basic
 * store is hard-coded: the application refuses both (T2.33, see the test below), so those E2E
 * runs use the explicit development keystore (the database is still encrypted). The real
 * Keychain is covered by the packaged-app test (scripts/smoke-packaged.mjs).
 */
const osProtected = process.platform === 'win32';

/** Launches the built application against an isolated, empty data directory. */
async function launch(
  dataDir: string,
  options: { insecureDevKey?: boolean } = {},
): Promise<ElectronApplication> {
  // Chromium's network log records every host resolution and outgoing connection made by the
  // browser process, including requests that bypass session.webRequest (spell-check
  // dictionaries, component updates). afterEach asserts that there were none.
  const netLog = `${dataDir}-net-${netLogs.length}.json`;
  netLogs.push(netLog);
  launchedDir = dataDir;
  return electron.launch({
    args: [...(isLinux ? ['--no-sandbox'] : []), `--log-net-log=${netLog}`, appDir],
    env: {
      ...process.env,
      DCM_DATA_DIR: dataDir,
      DCM_INSECURE_DEV_KEYSTORE: (options.insecureDevKey ?? !osProtected) ? '1' : '0',
      ELECTRON_RENDERER_URL: '',
    },
  });
}

/**
 * The window is created hidden and shown on 'ready-to-show'; wait for that before screenshots.
 * The first launch on a cold CI runner (font cache, new database and key) has taken close to the
 * default 5 s on Linux, so the wait is explicit.
 */
async function visibleWindow(app: ElectronApplication): Promise<Page> {
  const window = await app.firstWindow().catch((error: unknown) => {
    throw startFailure('no window', launchedDir, error);
  });
  await expect
    .poll(
      () =>
        app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false),
      { timeout: 20_000 },
    )
    .toBe(true);
  // Playwright's clicks and keys are not system input: on a machine nobody touches, the session
  // would lock by itself five minutes after the start of the run.
  await setSystemIdleSeconds(app, 0);
  return window;
}

async function setSystemIdleSeconds(app: ElectronApplication, seconds: number): Promise<void> {
  await app.evaluate(({ powerMonitor }, idle) => {
    powerMonitor.getSystemIdleTime = () => idle;
  }, seconds);
}

/**
 * A new installation offers setup only once its database key is saved by the OS and verified
 * from a new process (T2.32). On Windows that takes as long as Chromium needs to write
 * `Local State` (about 12 s on CI).
 */
async function setupReady(window: Page): Promise<void> {
  await expect(window.getByTestId('setup-start-new'))
    .toBeVisible({ timeout: 150_000 })
    .catch((error: unknown) => {
      // Event names and codes only (no data): why the first start did not reach setup.
      const events = diagnosticEvents(dataDir).map((e) => `${e.event}:${e['code'] ?? ''}`);
      throw new Error(`setup not shown; diagnostic events: ${events.join(', ')}`, {
        cause: error,
      });
    });
}

/**
 * Kills the application without any shutdown (a crash or power cut). The main process kills
 * itself (TerminateProcess on Windows, SIGKILL elsewhere): on the Windows runner,
 * `app.process().kill()` reported an exit while the Electron main process kept running. Then
 * waits for the connection to close and leaves a few seconds for Chromium's helper processes
 * to release the data files, as the packaged-app test does.
 */
async function killHard(app: ElectronApplication): Promise<void> {
  const closed = app.waitForEvent('close', { timeout: 30_000 });
  await app.evaluate(() => {
    setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50);
  });
  await closed;
  await new Promise((resolve) => setTimeout(resolve, 3000));
}

/**
 * Relaunch after a hard kill. If the launch fails, reports the Electron processes still alive
 * and the app's diagnostic events (codes only) before failing.
 */
async function relaunchAfterKill(dir: string): Promise<ElectronApplication> {
  try {
    return await launch(dir);
  } catch (error) {
    throw startFailure('relaunch failed', dir, error);
  }
}

/** What is known of a start that failed: the processes alive and the app's own events (codes). */
function startFailure(message: string, dir: string, cause: unknown): Error {
  const alive =
    process.platform === 'win32'
      ? execFileSync('tasklist', ['/FI', 'IMAGENAME eq electron.exe', '/FO', 'CSV', '/NH'], {
          encoding: 'utf8',
        }).trim()
      : '';
  const events = diagnosticEvents(dir).map((e) => `${e['t'] ?? ''} ${e.event}:${e['code'] ?? ''}`);
  return new Error(
    `${message} (${new Date().toISOString()}); electron processes: ${alive || 'none'}; diagnostic events: ${events.join(', ')}`,
    { cause },
  );
}

/** Lifecycle events from the diagnostic log the app writes in its data directory. */
function diagnosticEvents(dir: string): { event: string; [field: string]: string }[] {
  const file = join(dir, 'logs', 'diagnostics.log');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { event: string });
}

// Synthetic accounts only.
const ADMIN = { username: 'admin.e2e', displayName: 'Admin E2E', password: 'corail-velo-lampe-29' };

/**
 * Runs the first-run wizard through the UI (language → clinic → administrator → recovery code)
 * and returns the recovery code that was displayed. Works in any interface language: it relies
 * on test ids, input types and positions, not on translated labels.
 */
async function completeSetup(
  window: Page,
  language: 'fr' | 'ar' = 'fr',
  beforeDashboard?: () => Promise<void>,
): Promise<string> {
  await setupReady(window);
  if (language === 'ar') {
    await window.getByRole('radio', { name: 'العربية' }).click();
    await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  }
  await window.getByTestId('setup-start-new').click();
  const nameInputs = window.locator('main form input');
  await nameInputs.nth(0).fill('Cabinet E2E');
  await nameInputs.nth(1).fill('عيادة الاختبار');
  await window.locator('main form button[type="submit"]').click();

  // Each step waits for the next screen before acting: clicking "the last button" too early
  // would press the previous step's button again.
  await expect(window.locator('input[type="password"]')).toHaveCount(2, { timeout: 20_000 });
  const fields = window.locator('main form input');
  await fields.nth(0).fill(ADMIN.displayName);
  await fields.nth(1).fill(ADMIN.username);
  await window.locator('input[type="password"]').nth(0).fill(ADMIN.password);
  await window.locator('input[type="password"]').nth(1).fill(ADMIN.password);
  await window.locator('main form button[type="submit"]').click();

  await expect(window.locator('main form')).toHaveCount(0, { timeout: 20_000 });
  await window.locator('main button').last().click(); // "Generate the recovery code"
  await expect(window.getByTestId('recovery-code'))
    .toBeVisible({ timeout: 20_000 })
    .catch(async (error: unknown) => {
      // Report what the screen shows (synthetic data only) when the code does not appear.
      throw new Error(
        `recovery code not shown; screen: ${await window.locator('main').innerText()}`,
        {
          cause: error,
        },
      );
    });
  const code = (await window.getByTestId('recovery-code').textContent())!.trim();
  const checks = window.locator('input[type="checkbox"]');
  await checks.nth(0).check();
  await checks.nth(1).check();
  await window.locator('main button').last().click(); // "Continue"
  await expect(window.locator('main form label').nth(1)).toBeVisible();
  const labels = await window.locator('main form label').allTextContents();
  const groups = code.split('-');
  const inputs = window.locator('main form input');
  for (let i = 0; i < 2; i++) {
    const n = Number(/(\d)/.exec(labels[i]!)![1]);
    await inputs.nth(i).fill(groups[n - 1]!);
  }
  await window.locator('main form button[type="submit"]').click();
  await expect(window.locator('main form')).toHaveCount(0, { timeout: 20_000 });
  await beforeDashboard?.();
  await window.locator('main button').last().click(); // "Open the dashboard"
  await expect(window.getByRole('navigation')).toBeVisible();
  return code;
}

/**
 * Native dialogs cannot be driven by Playwright: the next "open" dialog returns `path`, and the
 * quit prompt ("back up before quitting?") answers "quit without backing up". Only the test
 * replaces these Electron functions; the application has no test-only code path.
 */
async function stubDialogs(app: ElectronApplication, path: string | null): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    const open = async () =>
      chosen === null
        ? { canceled: true, filePaths: [] }
        : { canceled: false, filePaths: [chosen] };
    dialog.showOpenDialog = open as typeof dialog.showOpenDialog;
    dialog.showMessageBox = (async () => ({
      response: 1,
      checkboxChecked: false,
    })) as typeof dialog.showMessageBox;
  }, path);
}

/**
 * Clicks "Restart now" after a staged restore. app.relaunch() would start a process Playwright
 * does not control, so it is replaced; the test launches the application again itself.
 */
async function restartAfterRestore(app: ElectronApplication, window: Page): Promise<void> {
  await app.evaluate(({ app: electronApp }) => {
    electronApp.relaunch = () => undefined;
  });
  const closed = app.waitForEvent('close');
  // The application quits while the click completes: the page closing is the expected outcome.
  await window
    .getByTestId('restore-restart')
    .click({ noWaitAfter: true })
    .catch(() => undefined);
  await closed;
}

/** Restores `file` from the restore wizard currently on screen, with the recovery code. */
async function restoreFrom(
  app: ElectronApplication,
  window: Page,
  file: string,
  code: string,
): Promise<void> {
  await stubDialogs(app, file);
  await window.getByTestId('restore-choose').click();
  await expect(window.getByTestId('restore-summary')).toBeVisible({ timeout: 20_000 });
  // Typed in lower case: the main process normalises the code.
  await window.getByTestId('restore-code').fill(code.toLowerCase());
  await window.getByTestId('restore-confirm').check();
  await window.getByTestId('restore-start').click();
  await expect(window.getByTestId('restore-staged')).toBeVisible({ timeout: 60_000 });
}

/** Drags an element down with the mouse, as a user does. */
async function dragBy(window: Page, element: Locator, pixels: number): Promise<void> {
  await element.scrollIntoViewIfNeeded();
  const box = (await element.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await window.mouse.move(x, y);
  await window.mouse.down();
  await window.mouse.move(x, y + pixels / 2);
  await window.mouse.move(x, y + pixels);
  await window.mouse.up();
}

/** Backs up now from the Backups page and returns the verified backup file. */
async function backUpNow(window: Page, folder: string): Promise<string> {
  await window.evaluate(() => {
    (globalThis as unknown as { location: { hash: string } }).location.hash = '#/backups';
  });
  const before = new Set(readdirSync(folder));
  await window.getByTestId('backup-now').click();
  await expect(window.getByTestId('backup-result')).toHaveAttribute('data-status', 'verified', {
    timeout: 60_000,
  });
  const files = readdirSync(folder).filter((f) => f.endsWith('.dcmbackup') && !before.has(f));
  expect(files).toHaveLength(1);
  expect(readdirSync(folder).filter((f) => f.endsWith('.partial'))).toEqual([]);
  return join(folder, files[0]!);
}

async function login(window: Page, username: string, password: string): Promise<void> {
  await window.locator('input[autocomplete="username"]').fill(username);
  await window.locator('input[type="password"]').fill(password);
  await window.locator('main form button[type="submit"]').click();
}

let dataDir: string;
/** Data directory of the latest launch. */
let launchedDir: string;
let extraDirs: string[] = [];
let netLogs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  extraDirs.push(dir);
  return dir;
}

/**
 * Hosts the application tried to reach, from a network log (read as text: the file of a run
 * that did not shut down cleanly is not valid JSON). Synchronisation is not implemented yet,
 * so the application must not resolve or connect to anything.
 */
function networkActivity(netLog: string): string[] {
  if (!existsSync(netLog)) return [];
  const text = readFileSync(netLog, 'utf8');
  return [...text.matchAll(/"(?:host|remote_address)":"([^"]+)"/g)].map((m) => m[1]!);
}

test.beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'dcm-e2e-'));
  extraDirs = [];
  netLogs = [];
});

test.afterEach(() => {
  const logs = netLogs;
  rmSync(dataDir, { recursive: true, force: true });
  for (const dir of extraDirs) rmSync(dir, { recursive: true, force: true });
  const activity = logs.flatMap(networkActivity);
  for (const log of logs) rmSync(log, { force: true });
  expect(activity, 'the application made network requests').toEqual([]);
});

test('first run: setup wizard in French, then an encrypted, offline clinic', async () => {
  const app = await launch(dataDir);
  const window = await visibleWindow(app);
  await expect(window.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(window.locator('html')).toHaveAttribute('dir', 'ltr');
  await setupReady(window);
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Bienvenue');
  // T2.32: setup appeared only after the key was verified, and clinic.db only after that.
  const firstRun = diagnosticEvents(dataDir).map((e) => e.event);
  expect(firstRun.indexOf('first_run_started')).toBeGreaterThanOrEqual(0);
  expect(firstRun.indexOf('first_run_started')).toBeLessThan(
    firstRun.indexOf('first_run_key_verified'),
  );
  expect(firstRun.indexOf('first_run_key_verified')).toBeLessThan(
    firstRun.indexOf('database_opened'),
  );
  expect(firstRun).not.toContain('first_run_failed');
  expect(
    diagnosticEvents(dataDir).find((e) => e.event === 'first_run_key_verified')?.['code'],
  ).toBe(osProtected ? 'fresh_process' : 'insecure_dev');
  await window.screenshot({ path: `test-results/setup-fr-${process.platform}.png` });
  const code = await completeSetup(window);
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Tableau de bord');
  await expect(window.getByTestId('current-user')).toHaveText(ADMIN.displayName);
  // Data protection card: recovery code confirmed, no backup folder yet.
  await expect(window.getByTestId('recovery-indicator')).toHaveAttribute('data-state', 'ok');
  await expect(window.getByTestId('backup-indicator')).toHaveAttribute('data-state', 'critical');
  const status = window.getByTestId('system-status');
  await expect(status).toContainText('Opérationnelle');
  await expect(status).toContainText('0021_form_draft');
  const { version } = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')) as {
    version: string;
  };
  await expect(window.getByTestId('app-version')).toHaveText(version);

  // Key protection: the OS credential store (Windows: DPAPI); see `osProtected`.
  await expect(window.getByTestId('key-protection')).toHaveAttribute(
    'data-protection',
    osProtected ? 'os' : 'insecure-dev',
  );
  const keyFile = JSON.parse(readFileSync(join(dataDir, 'keystore.json'), 'utf8')) as {
    protection: string;
  };
  expect(keyFile.protection).toBe(osProtected ? 'os' : 'insecure-dev');

  // The database file on disk is encrypted.
  const dbFile = join(dataDir, 'clinic.db');
  expect(existsSync(dbFile)).toBe(true);
  expect(readFileSync(dbFile).subarray(0, 16).toString('latin1')).not.toContain('SQLite format');

  // The production build carries a strict Content-Security-Policy.
  const csp = await window
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute('content');
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("object-src 'none'");

  // The renderer is sandboxed: no Node.js APIs are reachable from page scripts.
  // This callback runs in the page, where `globalThis` is the browser window.
  const exposed = await window.evaluate(() => {
    const page = globalThis as unknown as Record<string, unknown>;
    return {
      require: typeof page['require'],
      process: typeof page['process'],
      bridge: Object.keys(page['dcm'] as object).sort(),
    };
  });
  expect(exposed).toEqual({
    require: 'undefined',
    process: 'undefined',
    bridge: [
      'app',
      'appointmentTypes',
      'appointments',
      'audit',
      'backup',
      'chart',
      'clinic',
      'dataProtection',
      'documents',
      'drafts',
      'exams',
      'medical',
      'notes',
      'opening',
      'patients',
      'plans',
      'preferences',
      'procedures',
      'recovery',
      'reminders',
      'restore',
      'roleOptions',
      'security',
      'session',
      'setup',
      'system',
      'treatments',
      'users',
      'waiting',
    ],
  });

  // The renderer runs on its own origin, not file://, and the CSP is also sent as a header.
  expect(window.url()).toMatch(/^app:\/\/renderer\/index\.html/);

  // The diagnostic log records the lifecycle with codes only, and no rejected IPC call.
  const events = diagnosticEvents(dataDir);
  expect(events.map((e) => e.event)).toEqual(
    expect.arrayContaining(['app_started', 'database_opened', 'renderer_ready']),
  );
  expect(events.map((e) => e.event)).not.toContain('ipc_rejected');
  // Backups work in a worker thread: the built script and its native module load in Electron.
  await expect
    .poll(() => diagnosticEvents(dataDir).map((e) => e.event))
    .toContain('backup_worker_ready');
  const log = readFileSync(join(dataDir, 'logs', 'diagnostics.log'), 'utf8');
  const deviceId = await window.getByTestId('device-id').textContent();
  expect(log).not.toContain(deviceId!);
  // Neither the password nor the recovery code appears in the log or in clear in the database.
  expect(log).not.toContain(ADMIN.password);
  const dbBytes = readFileSync(dbFile).toString('latin1');
  expect(dbBytes).not.toContain(ADMIN.username);
  for (const group of code.split('-')) expect(log).not.toContain(group);

  await window.screenshot({ path: `test-results/dashboard-fr-${process.platform}.png` });
  await app.close();
});

test("refuses Playwright's fallback key stores: no key, no database, no window (T2.33)", async () => {
  // macOS: --use-mock-keychain (published password "mock_password"); Linux: the basic store.
  // Windows DPAPI is not affected by these switches.
  test.skip(osProtected, 'DPAPI ignores the mock-keychain and password-store switches');
  const app = await launch(dataDir, { insecureDevKey: false });
  const events = () => diagnosticEvents(dataDir).map((e) => `${e.event}:${e['code'] ?? ''}`);
  await expect
    .poll(events, { timeout: 60_000 })
    .toContain('startup_failed:os_protection_unavailable');
  // The real Electron binary: the key the mock keychain gives is recognised as a published one.
  expect(events()).toContain(
    `os_protection_rejected:${isLinux ? 'basic_text_backend' : 'public_key'}`,
  );
  expect(events().some((e) => e.startsWith('renderer_ready'))).toBe(false);
  for (const file of ['keystore.json', 'clinic.db', 'clinic.db.firstrun']) {
    expect(existsSync(join(dataDir, file)), file).toBe(false);
  }
  // The native error box blocks the main process: end it from outside.
  const closed = app.waitForEvent('close', { timeout: 30_000 });
  app.process().kill('SIGKILL');
  await closed;
});

test('the renderer cannot read local files or leave its origin', async () => {
  const app = await launch(dataDir);
  const window = await visibleWindow(app);
  await setupReady(window);
  const keyFileUrl = pathToFileURL(join(dataDir, 'keystore.json')).href;

  // Reading a local file (here: the key file) through file:// is refused.
  const read = await window.evaluate(async (url) => {
    try {
      const response = await (
        globalThis as unknown as { fetch: (u: string) => Promise<{ text(): Promise<string> }> }
      ).fetch(url);
      return await response.text();
    } catch {
      return 'blocked';
    }
  }, keyFileUrl);
  expect(read).toBe('blocked');

  // The app:// handler does not serve anything outside the renderer build.
  const traversal = await window.evaluate(async () => {
    const f = (globalThis as unknown as { fetch: (u: string) => Promise<{ status: number }> })
      .fetch;
    const statuses: (number | string)[] = [];
    for (const url of [
      'app://renderer/..%2f..%2fmain%2findex.js',
      'app://renderer/../main/index.js',
      'app://renderer/../../package.json',
    ]) {
      try {
        statuses.push((await f(url)).status);
      } catch {
        statuses.push('blocked');
      }
    }
    return statuses;
  });
  for (const status of traversal) expect(status).not.toBe(200);

  // Navigating the window to a local file is refused.
  const before = window.url();
  await window.evaluate((url) => {
    (globalThis as unknown as { location: { href: string } }).location.href = url;
  }, keyFileUrl);
  await window.waitForTimeout(500);
  expect(window.url()).toBe(before);
  await app.close();
});

test('opens a database whose key file was written with the deprecated synchronous API', async () => {
  // Only meaningful with OS protection (Windows DPAPI under Playwright; see `osProtected`).
  test.skip(!osProtected, 'no real OS key store under Playwright on this platform');
  let app = await launch(dataDir);
  let window = await visibleWindow(app);
  await completeSetup(window);
  const deviceId = await window.getByTestId('device-id').textContent();
  const keyFilePath = join(dataDir, 'keystore.json');
  const keyFile = JSON.parse(readFileSync(keyFilePath, 'utf8')) as { data: string };

  // Re-wrap the same key exactly as the previous (synchronous) build did.
  const legacyData = await app.evaluate(async ({ safeStorage }, data) => {
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(data, 'base64'));
    return safeStorage.encryptString(result).toString('base64');
  }, keyFile.data);
  await app.close();
  writeFileSync(keyFilePath, JSON.stringify({ version: 1, protection: 'os', data: legacyData }));

  app = await launch(dataDir);
  window = await visibleWindow(app);
  await login(window, ADMIN.username, ADMIN.password);
  await expect(window.getByTestId('system-status')).toContainText('Opérationnelle');
  await expect(window.getByTestId('device-id')).toHaveText(deviceId!);
  expect(diagnosticEvents(dataDir).map((e) => e.event)).not.toContain('key_rewrap_failed');
  await app.close();
});

test('refuses navigation and new windows', async () => {
  const app = await launch(dataDir);
  const window = await visibleWindow(app);
  await setupReady(window);
  const before = window.url();
  await window.evaluate(() => {
    (globalThis as unknown as { location: { href: string } }).location.href =
      'https://example.com/';
  });
  await window.evaluate(() => {
    (globalThis as unknown as { open: (u: string) => unknown }).open('https://example.com/');
  });
  await window.waitForTimeout(500);
  expect(window.url()).toBe(before);
  expect(app.windows()).toHaveLength(1);

  // Outgoing requests from the page are cancelled even if the CSP were bypassed.
  const fetched = await window.evaluate(async () => {
    try {
      await (globalThis as unknown as { fetch: (u: string) => Promise<unknown> }).fetch(
        'https://example.com/',
      );
      return 'loaded';
    } catch {
      return 'blocked';
    }
  });
  expect(fetched).toBe('blocked');
  await app.close();
});

test('runs setup in Arabic RTL, and the login screen stays Arabic after a restart', async () => {
  let app = await launch(dataDir);
  let window = await visibleWindow(app);
  await completeSetup(window, 'ar');
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('لوحة القيادة');
  const deviceId = await window.getByTestId('device-id').textContent();

  // The sidebar must sit on the right in RTL.
  const sidebar = await window.getByRole('navigation').boundingBox();
  const viewportWidth = await window.evaluate(
    () => (globalThis as unknown as { innerWidth: number }).innerWidth,
  );
  expect(sidebar!.x).toBeGreaterThan(viewportWidth / 2);
  await window.screenshot({ path: `test-results/dashboard-ar-${process.platform}.png` });
  await app.close();

  app = await launch(dataDir);
  window = await visibleWindow(app);
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('تسجيل الدخول');
  await window.screenshot({ path: `test-results/login-ar-${process.platform}.png` });
  await login(window, ADMIN.username, ADMIN.password);
  await expect(window.getByTestId('device-id')).toHaveText(deviceId!);

  // The administration pages of PR 2c, right to left.
  await window.getByRole('link', { name: 'سجل التدقيق' }).click();
  await window.getByTestId('audit-verify').click();
  await expect(window.getByTestId('audit-result')).toBeVisible({ timeout: 60_000 });
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await window.screenshot({ path: `test-results/audit-ar-${process.platform}.png` });
  await window.getByRole('link', { name: 'الأمان' }).click();
  await expect(window.getByTestId('security-page')).toBeVisible();
  await expect(window.getByTestId('security-os-limit')).toBeVisible();
  await window.screenshot({ path: `test-results/security-ar-${process.platform}.png` });
  await app.close();
});

test('locks on the OS lock screen and after inactivity; only the same user can unlock', async () => {
  const app = await launch(dataDir);
  const window = await visibleWindow(app);
  await completeSetup(window);
  await expect(window.getByTestId('device-id')).toBeVisible();

  await app.evaluate(({ powerMonitor }) => {
    powerMonitor.emit('lock-screen');
  });
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Session verrouillée');
  await expect(window.getByTestId('device-id')).toHaveCount(0);
  await expect(window.getByRole('navigation')).toHaveCount(0);
  // While locked, protected calls are refused by the main process.
  const locked = await window.evaluate(async () => {
    const dcm = (
      globalThis as unknown as {
        dcm: {
          dataProtection: { status(): Promise<unknown> };
          audit: { verify(): Promise<unknown>; list(q: unknown): Promise<unknown> };
          security: { status(): Promise<unknown> };
        };
      }
    ).dcm;
    return [
      await dcm.dataProtection.status(),
      await dcm.audit.verify(),
      await dcm.audit.list({ limit: 10 }),
      await dcm.security.status(),
    ];
  });
  expect(locked).toEqual(Array(4).fill({ ok: false, error: { code: 'session_locked' } }));

  await window.locator('input[type="password"]').fill('pas-le-bon-mot-de-passe');
  await window.locator('main form button[type="submit"]').click();
  await expect(window.getByRole('alert')).toContainText('incorrect');
  await window.locator('input[type="password"]').fill(ADMIN.password);
  await window.locator('main form button[type="submit"]').click();
  await expect(window.getByTestId('device-id')).toBeVisible();

  // Five minutes without system input; checked every 15 seconds.
  await setSystemIdleSeconds(app, 5 * 60);
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Session verrouillée', {
    timeout: 20_000,
  });
  await expect(window.getByTestId('device-id')).toHaveCount(0);
  await app.close();
});

test('a receptionist cannot reach administration, even by calling the bridge', async () => {
  const app = await launch(dataDir);
  const window = await visibleWindow(app);
  await completeSetup(window);

  // The administrator creates a receptionist account with a temporary password.
  await window.getByRole('link', { name: /Administration/ }).click();
  await window.getByRole('button', { name: 'Ajouter un utilisateur' }).click();
  const form = window.getByRole('form', { name: 'Ajouter un utilisateur' });
  await form.getByLabel('Nom affiché').fill('Accueil E2E');
  await form.getByLabel('Identifiant').fill('accueil.e2e');
  await form.locator('input[type="password"]').nth(0).fill('temporaire-accueil-1');
  await form.locator('input[type="password"]').nth(1).fill('temporaire-accueil-1');
  await form.getByLabel(/Secrétaire/).check();
  await form.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(window.getByTestId('user-accueil.e2e')).toBeVisible();
  // A dentist and an assistant: clinical roles, no administration either.
  for (const [username, role] of [
    ['dentiste.e2e', /^Dentiste/],
    ['assistant.e2e', /^Assistant\(e\) dentaire/],
  ] as const) {
    await window.getByRole('button', { name: 'Ajouter un utilisateur' }).click();
    const more = window.getByRole('form', { name: 'Ajouter un utilisateur' });
    await more.getByLabel('Nom affiché').fill(`Compte ${username}`);
    await more.getByLabel('Identifiant').fill(username);
    await more.locator('input[type="password"]').nth(0).fill('temporaire-clinique-1');
    await more.locator('input[type="password"]').nth(1).fill('temporaire-clinique-1');
    await more.getByLabel(role).check();
    await more.getByRole('button', { name: 'Créer le compte' }).click();
    await expect(window.getByTestId(`user-${username}`)).toBeVisible();
  }
  await window.getByRole('button', { name: 'Se déconnecter' }).click();

  for (const username of ['dentiste.e2e', 'assistant.e2e']) {
    await login(window, username, 'temporaire-clinique-1');
    await expect(window.getByRole('heading', { level: 1 })).toHaveText(
      'Choisissez votre mot de passe',
    );
    const fields = window.locator('input[type="password"]');
    await fields.nth(0).fill('temporaire-clinique-1');
    await fields.nth(1).fill('olivier-sable-phare');
    await fields.nth(2).fill('olivier-sable-phare');
    await window.locator('main form button[type="submit"]').click();
    await expect(window.getByTestId('current-user')).toHaveText(`Compte ${username}`);
    await expect(window.getByRole('link', { name: /Journal d'audit|Sécurité/ })).toHaveCount(0);
    const clinical = await window.evaluate(async () => {
      const dcm = (
        globalThis as unknown as {
          dcm: {
            audit: {
              list(q: unknown): Promise<unknown>;
              filters(): Promise<unknown>;
              verify(): Promise<unknown>;
            };
            security: { status(): Promise<unknown> };
          };
        }
      ).dcm;
      return [
        await dcm.audit.list({ limit: 10 }),
        await dcm.audit.filters(),
        await dcm.audit.verify(),
        await dcm.security.status(),
      ];
    });
    expect(clinical).toEqual(Array(4).fill({ ok: false, error: { code: 'forbidden' } }));
    await window.getByRole('button', { name: 'Se déconnecter' }).click();
  }

  // First login: the temporary password must be replaced.
  await login(window, 'accueil.e2e', 'temporaire-accueil-1');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText(
    'Choisissez votre mot de passe',
  );
  const pw = window.locator('input[type="password"]');
  await pw.nth(0).fill('temporaire-accueil-1');
  await pw.nth(1).fill('palmier-orange-port');
  await pw.nth(2).fill('palmier-orange-port');
  await window.locator('main form button[type="submit"]').click();
  await expect(window.getByTestId('current-user')).toHaveText('Accueil E2E');

  await expect(window.getByRole('link', { name: /Administration/ })).toHaveCount(0);
  const refused = await window.evaluate(async () => {
    const dcm = (
      globalThis as unknown as {
        dcm: {
          users: { list(): Promise<unknown> };
          recovery: { issue(): Promise<unknown> };
          audit: {
            list(q: unknown): Promise<unknown>;
            filters(): Promise<unknown>;
            verify(): Promise<unknown>;
          };
          security: { status(): Promise<unknown> };
          medical: Record<
            'get' | 'versions' | 'save' | 'addAllergy',
            (...a: unknown[]) => Promise<unknown>
          >;
          chart: Record<'get' | 'record' | 'end', (...a: unknown[]) => Promise<unknown>>;
          notes: Record<'list' | 'add' | 'amend', (...a: unknown[]) => Promise<unknown>>;
          plans: Record<
            'procedures' | 'list' | 'create' | 'update' | 'setStatus',
            (...a: unknown[]) => Promise<unknown>
          >;
          drafts: Record<'list' | 'save' | 'discard', (...a: unknown[]) => Promise<unknown>>;
          exams: Record<
            'list' | 'record' | 'correct' | 'withdraw',
            (...a: unknown[]) => Promise<unknown>
          >;
          treatments: Record<
            'procedures' | 'list' | 'record' | 'withdraw',
            (...a: unknown[]) => Promise<unknown>
          >;
          procedures: Record<
            'list' | 'add' | 'update' | 'remove',
            (...a: unknown[]) => Promise<unknown>
          >;
          documents: { recover(id: string): Promise<unknown> };
        };
      }
    ).dcm;
    return [
      await dcm.users.list(),
      await dcm.recovery.issue(),
      await dcm.audit.list({ limit: 10 }),
      await dcm.audit.filters(),
      await dcm.audit.verify(),
      await dcm.security.status(),
      // Medical history and allergies: clinical roles only (T3.4).
      await dcm.medical.get('01900000-0000-7000-8000-000000000001'),
      await dcm.medical.versions('01900000-0000-7000-8000-000000000001'),
      await dcm.medical.save('01900000-0000-7000-8000-000000000001', null, {}),
      await dcm.medical.addAllergy('01900000-0000-7000-8000-000000000001', {}),
      // Dental chart: clinical roles only (T4.1).
      await dcm.chart.get('01900000-0000-7000-8000-000000000001'),
      await dcm.chart.record('01900000-0000-7000-8000-000000000001', {}),
      await dcm.chart.end('01900000-0000-7000-8000-000000000001', 1, 'resolved'),
      // Clinical notes: clinical roles only (T4.4).
      await dcm.notes.list('01900000-0000-7000-8000-000000000001'),
      await dcm.notes.add('01900000-0000-7000-8000-000000000001', {}),
      await dcm.notes.amend('01900000-0000-7000-8000-000000000001', {}),
      // Treatment plans: clinical roles only (T4.5).
      await dcm.plans.procedures(),
      await dcm.plans.list('01900000-0000-7000-8000-000000000001'),
      await dcm.plans.create('01900000-0000-7000-8000-000000000001', {}, null),
      await dcm.plans.update('01900000-0000-7000-8000-000000000001', 1, {}),
      await dcm.plans.setStatus('01900000-0000-7000-8000-000000000001', 1, 'accepted'),
      // Treatments done: clinical roles only (T4.7).
      await dcm.drafts.list('01900000-0000-7000-8000-000000000001'),
      await dcm.drafts.save({}),
      await dcm.drafts.discard({}),
      await dcm.exams.list('01900000-0000-7000-8000-000000000001'),
      await dcm.exams.record('01900000-0000-7000-8000-000000000001', {}),
      await dcm.exams.correct(
        '01900000-0000-7000-8000-000000000001',
        '01900000-0000-7000-8000-000000000001',
        {},
      ),
      await dcm.exams.withdraw('01900000-0000-7000-8000-000000000001', 'x'),
      await dcm.treatments.procedures(),
      await dcm.treatments.list('01900000-0000-7000-8000-000000000001'),
      await dcm.treatments.record('01900000-0000-7000-8000-000000000001', {}),
      await dcm.treatments.withdraw('01900000-0000-7000-8000-000000000001', 'x'),
      // Procedures and fees: administrators only (T4.2).
      await dcm.procedures.list(),
      await dcm.procedures.add({}),
      await dcm.procedures.update('01900000-0000-7000-8000-000000000001', 1, {}),
      await dcm.procedures.remove('01900000-0000-7000-8000-000000000001', 1),
      // Searching the backups for a lost document (T3.16).
      await dcm.documents.recover('01900000-0000-7000-8000-000000000001'),
    ];
  });
  expect(refused).toEqual(Array(37).fill({ ok: false, error: { code: 'forbidden' } }));
  await expect(window.getByRole('link', { name: /Journal d'audit|Sécurité/ })).toHaveCount(0);

  // Per-user language (S19): the receptionist chooses English; the login screen keeps the
  // workstation language (French); logging in again brings English back.
  await window.getByRole('radio', { name: 'English' }).click();
  await expect(window.locator('html')).toHaveAttribute('lang', 'en');
  await window.getByRole('button', { name: 'Log out' }).click();
  await expect(window.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Connexion');
  await login(window, 'accueil.e2e', 'palmier-orange-port');
  await expect(window.locator('html')).toHaveAttribute('lang', 'en');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Dashboard');
  await app.close();
});

test('the administrator edits the clinic, verifies the audit trail and reviews security', async () => {
  test.setTimeout(240_000);
  const backupFolder = tempDir('dcm-e2e-audit-backups-');
  const app = await launch(dataDir);
  const window = await visibleWindow(app);
  await stubDialogs(app, backupFolder);
  const recoveryCode = await completeSetup(window, 'fr', async () => {
    await window.getByTestId('setup-choose-backup-folder').click();
    await expect(window.getByTestId('setup-backup-result')).toHaveAttribute(
      'data-status',
      'verified',
      { timeout: 60_000 },
    );
  });

  // Clinic profile: a translated field error first, then a saved change announced by a toast.
  await window.getByRole('link', { name: /Administration/ }).click();
  const email = window.getByLabel('Adresse e-mail');
  await email.fill('pas-une-adresse');
  const profile = window.locator('form', { has: email });
  await profile.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(profile.getByText('Adresse e-mail invalide.')).toBeVisible();
  await expect(email).toHaveAttribute('aria-invalid', 'true');
  await email.fill('contact@exemple.test');
  await profile.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(window.getByTestId('toast-success')).toContainText(
    'Informations du cabinet enregistrées.',
  );

  // Audit trail: the change appears by field name; verification on request is confirmed by
  // the encrypted backup made during setup.
  await window.getByRole('link', { name: /Journal d'audit/ }).click();
  const change = window.locator('[data-testid="audit-entry"][data-action="clinic_profile.update"]');
  await expect(change.first()).toContainText('Informations du cabinet : modification');
  await expect(change.first()).toContainText('email');
  await expect(change.first()).not.toContainText('contact@exemple.test');
  await window.getByTestId('audit-verify').click();
  await expect(window.getByTestId('audit-result')).toHaveAttribute('data-status', 'intact', {
    timeout: 60_000,
  });
  const page = await window.evaluate(async () => {
    const dcm = (
      globalThis as unknown as {
        dcm: { audit: { list(q: unknown): Promise<{ ok: boolean; value: unknown }> } };
      }
    ).dcm;
    return JSON.stringify(await dcm.audit.list({ limit: 100 }));
  });
  expect(page).toContain('"audit.verified"');
  expect(page).not.toMatch(/[0-9a-f]{64}/);
  expect(page).not.toContain('contact@exemple.test');
  // What the verification and the security overview send to the renderer: codes and counts,
  // never a hash, a key or the recovery code (or any of its groups).
  const responses = await window.evaluate(async () => {
    const dcm = (
      globalThis as unknown as {
        dcm: { audit: { verify(): Promise<unknown> }; security: { status(): Promise<unknown> } };
      }
    ).dcm;
    return JSON.stringify([await dcm.audit.verify(), await dcm.security.status()]);
  });
  expect(responses).toContain('"ok":true');
  expect(responses).not.toMatch(/[0-9a-f]{64}/i);
  expect(responses).not.toContain(recoveryCode);
  // Each 6-character group too; an all-digit group could match a timestamp by chance.
  for (const group of recoveryCode.split('-').filter((g) => /[A-Z]/.test(g))) {
    expect(responses).not.toContain(group);
  }

  // Security overview: what the main process reports, with nothing to edit.
  await window.getByRole('link', { name: /Sécurité/ }).click();
  await expect(window.getByTestId('security-cipher')).toContainText('sqlcipher');
  // Read from the database file itself (M1), not only from the connection's cipher setting.
  await expect(window.getByTestId('security-cipher')).toContainText('Contrôlé sur le fichier');
  await expect(window.getByTestId('security-key-check')).toContainText(
    osProtected ? 'Protection effective' : 'Protection insuffisante',
  );
  await expect(window.getByTestId('security-last-verification')).toContainText(
    'Aucune altération trouvée',
  );
  await expect(window.getByTestId('security-last-verification')).toContainText(
    'pas un état actuel',
  );
  await expect(window.getByTestId('security-page').locator('input, select, textarea')).toHaveCount(
    0,
  );
  await window.screenshot({ path: `test-results/security-fr-${process.platform}.png` });
  await stubDialogs(app, null);
  await app.close();
});

test('registers, searches and edits patients in both scripts, across a restart', async () => {
  let app = await launch(dataDir);
  let window = await visibleWindow(app);
  await completeSetup(window);
  await window.getByRole('link', { name: /^Patients/ }).click();
  await expect(window.getByText('Aucun patient enregistré.')).toBeVisible();
  await expect(window.getByTestId('synthetic-only')).toBeVisible();

  // An invented patient, with a deliberate mistake first.
  await window.getByRole('link', { name: 'Nouveau patient' }).click();
  const form = window.getByRole('form', { name: 'Nouveau patient' });
  await form.getByLabel('Nom', { exact: true }).fill('Ben Exemple');
  await form.getByRole('button', { name: 'Enregistrer le patient' }).click();
  await expect(form.getByLabel('Prénom', { exact: true })).toBeFocused();
  await form.getByLabel('Prénom', { exact: true }).fill('Éléonore');
  await form.getByLabel('Nom (en arabe)', { exact: true }).fill('بن مثال');
  await form.getByLabel('Prénom (en arabe)').fill('إيناس');
  await form.getByLabel('Date de naissance').fill('1990-05-01');
  await form.getByLabel('Téléphone', { exact: true }).fill('+216 98 000 111');
  await form.getByRole('button', { name: 'Enregistrer le patient' }).click();
  await expect(window.getByTestId('patient-file')).toContainText('A-00001');

  // The same person typed differently is recognised; nothing is saved until confirmed.
  await window.getByRole('link', { name: 'Retour à la liste' }).click();
  await window.getByRole('link', { name: 'Nouveau patient' }).click();
  await form.getByLabel('Nom', { exact: true }).fill('ELEONORE');
  await form.getByLabel('Prénom', { exact: true }).fill('benexemple');
  await form.getByRole('button', { name: 'Enregistrer le patient' }).click();
  await expect(window.getByTestId('possible-duplicates')).toContainText('A-00001');
  await window.getByRole('link', { name: 'Ouvrir ce dossier' }).click();
  await window.getByRole('link', { name: 'Modifier' }).click();
  await window.getByLabel('Ville').fill('Sousse');
  await window.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(window.getByTestId('patient-file')).toContainText('Sousse');

  // Medical history and allergies (T3.4): the banner follows, and says when nobody asked.
  const banner = window.getByTestId('allergy-banner');
  await expect(banner).toHaveAttribute('data-status', 'not_recorded');
  await window.getByRole('link', { name: 'Remplir le questionnaire' }).click();
  await window.getByRole('group', { name: 'Diabète' }).getByRole('radio', { name: 'Oui' }).check();
  await window
    .getByRole('group', { name: 'VIH (sida)' })
    .getByRole('radio', { name: 'Non', exact: true })
    .check();
  await window.getByLabel('Médicaments en cours').fill('Traitement inventé');
  await window.getByRole('checkbox', { name: /aucune allergie connue/ }).check();
  await window.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(banner).toHaveAttribute('data-status', 'none_known');
  await expect(window.getByTestId('medical-history')).toContainText('Diabète');
  await expect(window.getByTestId('medical-history')).toContainText('VIH (sida)');
  await window.getByRole('button', { name: 'Ajouter une allergie' }).click();
  const allergyForm = window.getByRole('form', { name: 'Ajouter une allergie' });
  await allergyForm.getByLabel('Substance').fill('Substance inventée');
  await allergyForm.getByLabel('Gravité').selectOption('anaphylaxis');
  await allergyForm.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(banner).toContainText('Substance inventée · Choc anaphylactique');
  await app.close();

  // The files on disk never hold the patient in clear.
  for (const name of readdirSync(dataDir).filter((f) => f.startsWith('clinic.db'))) {
    const bytes = readFileSync(join(dataDir, name));
    for (const text of [
      'Ben Exemple',
      'eleonore',
      'مثال',
      '98000111',
      'Substance inventée',
      'Traitement inventé',
    ]) {
      expect(bytes.includes(Buffer.from(text)), `${name}: ${text}`).toBe(false);
    }
  }

  app = await launch(dataDir);
  window = await visibleWindow(app);
  await login(window, ADMIN.username, ADMIN.password);
  await window.getByRole('radio', { name: 'العربية' }).click();
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await window.locator('a[href="#/patients"]').click();
  const search = window.locator('input[type="search"]');
  for (const text of ['ايناس', 'benexemple', '98 000', 'a-00001']) {
    await search.fill('zzzz');
    await expect(window.getByTestId('patient-list')).toHaveCount(0);
    await search.fill(text);
    await expect(window.getByRole('link', { name: 'بن مثال إيناس' })).toBeVisible();
  }
  await window.screenshot({ path: `test-results/patients-ar-${process.platform}.png` });
  await window.getByRole('link', { name: 'بن مثال إيناس' }).click();
  await expect(window.getByTestId('patient-file')).toContainText('Sousse');
  await expect(window.getByTestId('allergy-banner')).toContainText('صدمة تأقية');
  await window.screenshot({
    path: `test-results/patient-file-ar-${process.platform}.png`,
    fullPage: true,
  });
  await window.locator('a[href$="/medical"]').click();
  // The allergies stay in view at the bottom of the longest form.
  await window.locator('form textarea').last().scrollIntoViewIfNeeded();
  await expect(window.getByTestId('allergy-banner')).toBeInViewport({ ratio: 1 });
  await window.screenshot({
    path: `test-results/medical-form-ar-${process.platform}.png`,
    fullPage: true,
  });
  await app.close();
});

test('keeps patient documents encrypted, shows them, and restores them on another computer', async () => {
  test.slow(); // waits up to a minute for an automatic backup
  test.setTimeout(240_000);
  const chosen = tempDir('dcm-e2e-files-');
  const backupFolder = tempDir('dcm-e2e-backups-');
  let app = await launch(dataDir);
  let window = await visibleWindow(app);
  const code = await completeSetup(window);

  await window.getByRole('link', { name: /^Patients/ }).click();
  await window.getByRole('link', { name: 'Nouveau patient' }).click();
  const patient = window.getByRole('form', { name: 'Nouveau patient' });
  await patient.getByLabel('Nom', { exact: true }).fill('Ben Exemple');
  await patient.getByLabel('Prénom', { exact: true }).fill('Zoé');
  await patient.getByRole('button', { name: 'Enregistrer le patient' }).click();

  const card = window.getByTestId('documents');
  const add = async (name: string, content: Buffer, category: string, title: string) => {
    writeFileSync(join(chosen, name), content);
    await stubDialogs(app, join(chosen, name));
    await card.getByRole('button', { name: 'Ajouter un document' }).click();
    const form = window.getByRole('form', { name: 'Ajouter un document' });
    await expect(form).toContainText(name);
    await form.getByLabel('Catégorie').selectOption(category);
    await form.getByLabel('Titre (facultatif)').fill(title);
    await form.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(card.getByRole('link', { name: title })).toBeVisible();
  };
  await add('photo.png', syntheticPng(90), 'photo', 'Image inventée');
  await add('rapport.pdf', syntheticPdf('Rapport invente', 'Page deux'), 'lab', 'Rapport inventé');
  await add('scan.pdf', syntheticScan(), 'referral', 'Scan inventé');

  // A page of markup that calls itself an image is refused.
  writeFileSync(join(chosen, 'piege.png'), '<svg onload="alert(1)"/>');
  await stubDialogs(app, join(chosen, 'piege.png'));
  await card.getByRole('button', { name: 'Ajouter un document' }).click();
  await expect(card).toContainText('Type de fichier non accepté');

  // The image is really decoded, and the PDFs are really drawn, under the strict policy.
  const viewer = window.getByTestId('document-viewer');
  const back = () => window.getByRole('link', { name: 'Retour au dossier' }).click();
  const naturalWidth = () =>
    viewer
      .getByRole('img', { name: 'Image inventée' })
      .evaluate((e) => (e as unknown as { naturalWidth: number }).naturalWidth);
  await card.getByRole('link', { name: 'Image inventée' }).click();
  await expect(window.getByTestId('allergy-banner')).toBeVisible();
  await expect.poll(naturalWidth).toBe(64);
  await back();

  const page = window.getByTestId('pdf-page');
  /** Share of dark pixels of the page on screen. */
  const ink = () =>
    page.evaluate((e) => {
      const canvas = e as unknown as {
        width: number;
        height: number;
        getContext(kind: '2d'): {
          getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
        };
      };
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let dark = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i]! < 128) dark += 1;
      return dark / (data.length / 4);
    });
  await card.getByRole('link', { name: 'Rapport inventé' }).click();
  await expect(page).toHaveAttribute('data-drawn', 'true', { timeout: 20_000 });
  await expect(viewer).toContainText('Rapport invente');
  expect(await ink()).toBeGreaterThan(0.005);
  expect(await ink()).toBeLessThan(0.3);
  await window.screenshot({ path: `test-results/document-pdf-fr-${process.platform}.png` });
  await viewer.getByRole('button', { name: 'Page suivante' }).click();
  await expect(viewer).toContainText('Page 2 sur 2');
  await expect(viewer).toContainText('Page deux');
  await back();
  await card.getByRole('link', { name: 'Scan inventé' }).click();
  await expect(page).toHaveAttribute('data-drawn', 'true', { timeout: 20_000 });
  expect(await ink()).toBeGreaterThan(0.95);
  await back();

  // Withdrawn by mistake or not, it stays in the record.
  await card.getByRole('button', { name: 'Retirer le document : Scan inventé' }).click();
  await card.getByRole('button', { name: 'En double' }).click();
  await expect(card).toContainText('Retiré le');

  // On disk: one encrypted file each, and nothing readable.
  const stored = readdirSync(join(dataDir, 'documents'));
  expect(stored).toHaveLength(3);
  for (const name of stored) {
    expect(name).toMatch(/^[0-9a-f-]{36}\.dcmdoc$/);
    const bytes = readFileSync(join(dataDir, 'documents', name)).toString('latin1');
    expect(bytes).not.toMatch(/PNG|%PDF|invente/);
  }

  // Another computer, from the backup and the recovery code.
  await stubDialogs(app, backupFolder);
  await window.evaluate(() => {
    (globalThis as unknown as { location: { hash: string } }).location.hash = '#/backups';
  });
  await window.getByTestId('add-destination').click();
  // Adding a folder makes an automatic backup due, within a minute or at the next start. Its
  // documents are stored next to it, encrypted, once for all automatic backups.
  await expect(window.getByTestId('destinations')).toBeVisible();
  await app.close();
  app = await launch(dataDir);
  window = await visibleWindow(app);
  const automatic = () => readdirSync(backupFolder).filter((f) => f.endsWith('.dcmbackup'));
  await expect.poll(automatic, { timeout: 90_000 }).toHaveLength(1);
  const shared = join(backupFolder, 'dcm-documents');
  const copies = readdirSync(shared, { recursive: true }).map(String);
  expect(copies.filter((f) => f.endsWith('.dcmdoc'))).toHaveLength(3);

  // One file lost and one damaged on this computer, with everything else intact: the first is
  // brought back from the document itself, the other from the backups page.
  const list = window.getByTestId('documents');
  const shown = window.getByTestId('document-viewer');
  const width = () =>
    shown
      .getByRole('img', { name: 'Image inventée' })
      .evaluate((e) => (e as unknown as { naturalWidth: number }).naturalWidth);
  await login(window, ADMIN.username, ADMIN.password);
  await window.locator('a[href="#/patients"]').click();
  await window.getByRole('link', { name: /Ben Exemple/ }).click();
  await list.getByRole('link', { name: 'Image inventée' }).click();
  await expect.poll(width).toBe(64);
  const imageId = /documents\/([0-9a-f-]{36})/.exec(window.url())![1]!;
  const imageFile = join(dataDir, 'documents', `${imageId}.dcmdoc`);
  const original = readFileSync(imageFile);
  rmSync(imageFile);
  const reopen = async () => {
    await back();
    await list.getByRole('link', { name: 'Image inventée' }).click();
  };
  await reopen();
  await expect(shown.getByRole('alert')).toContainText("n'est pas sur cet ordinateur");
  await window.screenshot({ path: `test-results/document-lost-fr-${process.platform}.png` });
  await shown.getByRole('button', { name: 'Chercher dans les sauvegardes' }).click();
  await expect.poll(width).toBe(64);
  expect(readFileSync(imageFile).equals(original)).toBe(true);

  writeFileSync(imageFile, original.subarray(0, 100));
  await window.locator('a[href="#/backups"]').first().click();
  const lost = window.getByTestId('lost-documents');
  await lost.getByRole('button', { name: 'Vérifier et remettre en place' }).click();
  await expect(lost.getByRole('status')).toContainText('endommagés : 1. Remis en place : 1.');
  await lost.screenshot({ path: `test-results/lost-documents-fr-${process.platform}.png` });
  expect(readFileSync(imageFile).equals(original)).toBe(true);
  await app.close();

  const otherData = tempDir('dcm-e2e-restored-');
  app = await launch(otherData);
  window = await visibleWindow(app);
  await window.getByTestId('setup-restore').click();
  // The backup was taken without the folder of documents: nothing is restored silently.
  renameSync(shared, `${shared}-elsewhere`);
  const backupFile = join(backupFolder, automatic()[0]!);
  await stubDialogs(app, backupFile);
  await window.getByTestId('restore-choose').click();
  await expect(window.getByTestId('restore-documents-folder')).toBeVisible({ timeout: 20_000 });
  await window.getByTestId('restore-code').fill(code);
  await window.getByTestId('restore-confirm').check();
  await window.getByTestId('restore-start').click();
  await expect(window.getByTestId('restore-accept-missing')).toBeVisible({ timeout: 60_000 });
  await window.screenshot({ path: `test-results/restore-documents-${process.platform}.png` });
  renameSync(`${shared}-elsewhere`, shared);
  await window.getByTestId('restore-start').click();
  await expect(window.getByTestId('restore-staged')).toBeVisible({ timeout: 60_000 });
  await restartAfterRestore(app, window);
  app = await launch(otherData);
  window = await visibleWindow(app);
  await login(window, ADMIN.username, ADMIN.password);
  await window.getByRole('radio', { name: 'العربية' }).click();
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await window.locator('a[href="#/patients"]').click();
  await window.getByRole('link', { name: /Ben Exemple/ }).click();
  const documents = window.getByTestId('documents');
  await expect(documents.getByRole('listitem')).toHaveCount(3);
  await documents.screenshot({ path: `test-results/documents-ar-${process.platform}.png` });
  await documents.getByRole('link', { name: 'Rapport inventé' }).click();
  await expect(window.getByTestId('pdf-page')).toHaveAttribute('data-drawn', 'true', {
    timeout: 20_000,
  });
  await window.screenshot({ path: `test-results/document-pdf-ar-${process.platform}.png` });
  await stubDialogs(app, null);
  await app.close();
});

test('books, moves, follows and cancels appointments, across a restart', async () => {
  let app = await launch(dataDir);
  let window = await visibleWindow(app);
  await completeSetup(window);

  // Two types of appointments, with a usual duration and a colour.
  await window.locator('a[href="#/administration"]').first().click();
  const types = window.getByTestId('appointment-types');
  for (const [name, duration, colour] of [
    ['Contrôle', '45', 'Vert'],
    ['Urgence', '15', 'Rouge'],
  ] as const) {
    await types.getByRole('button', { name: 'Ajouter un type' }).click();
    await types.getByLabel('Nom').fill(name);
    await types.getByLabel('Durée habituelle').selectOption(duration);
    await types.getByRole('radio', { name: colour }).check();
    if (name === 'Urgence') {
      await types.screenshot({ path: `test-results/types-fr-${process.platform}.png` });
    }
    await types.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(types.getByRole('listitem').filter({ hasText: name })).toBeVisible();
  }

  // An invented patient; the appointment is made from their file.
  await window.getByRole('link', { name: /^Patients/ }).click();
  await window.getByRole('link', { name: 'Nouveau patient' }).click();
  await window.getByLabel('Nom', { exact: true }).fill('Ben Exemple');
  await window.getByLabel('Prénom', { exact: true }).fill('Zoé');
  await window.getByLabel('Nom (en arabe)', { exact: true }).fill('بن مثال');
  await window.getByLabel('Prénom (en arabe)').fill('زوي');
  await window.getByRole('button', { name: 'Enregistrer le patient' }).click();
  await window
    .getByTestId('patient-file')
    .getByRole('link', { name: 'Nouveau rendez-vous' })
    .click();

  const form = window.getByRole('form', { name: 'Nouveau rendez-vous' });
  await expect(form.getByTestId('chosen-patient')).toContainText('A-00001');
  await expect(form.getByLabel('Dentiste')).toHaveText(new RegExp(ADMIN.displayName));
  await form.getByLabel('Heure').fill('14h');
  await form.getByLabel('Type').selectOption('Contrôle');
  await expect(form.getByLabel('Durée')).toHaveValue('45');
  await form.getByLabel('Durée').selectOption('30');
  await form.getByLabel('Remarque').fill('Remarque inventée');
  await form.getByRole('button', { name: 'Enregistrer le rendez-vous' }).click();
  const grid = window.getByTestId('time-grid');
  const block = grid.getByRole('link', { name: /^14:00–14:30, Ben Exemple Zoé, Contrôle/ });
  await expect(block).toBeVisible();
  await expect(window.getByTestId('synthetic-only')).toBeVisible();

  // A second one at the same time, started from the day view: asked first, then accepted.
  await window.getByRole('radio', { name: 'Jour' }).click();
  await expect(grid.getByRole('region')).toHaveCount(1);
  await grid.getByRole('button', { name: /15:00$/ }).click();
  await expect(form.getByLabel('Heure')).toHaveValue('15:00');
  await form.getByRole('searchbox').fill('exemple');
  await form.getByRole('button', { name: /Ben Exemple Zoé/ }).click();
  await form.getByLabel('Heure').fill('14:15');
  await form.getByRole('button', { name: 'Enregistrer le rendez-vous' }).click();
  await expect(form.getByTestId('booking-warning')).toContainText('14:00–14:30');
  await form.getByRole('button', { name: 'Enregistrer quand même' }).click();
  await expect(grid.getByRole('link', { name: /Ben Exemple Zoé/ })).toHaveCount(2);
  // Side by side, not on top of each other.
  const second = grid.getByRole('link', { name: /^14:15–14:45/ });
  const [a, b] = [(await block.boundingBox())!, (await second.boundingBox())!];
  expect(a.x + a.width).toBeLessThanOrEqual(b.x + 1);

  // Drag the second one an hour later with the mouse: asked first. One quarter is 1rem high.
  const quarter = 16;
  await dragBy(window, second, 4 * quarter);
  const confirmation = window.getByTestId('move-confirmation');
  await expect(confirmation).toContainText('15:15–15:45');
  await window.screenshot({ path: `test-results/calendar-move-${process.platform}.png` });
  await confirmation.getByRole('button', { name: 'Annuler' }).click();
  await expect(second).toBeVisible();
  await dragBy(window, second, 4 * quarter);
  await confirmation.getByRole('button', { name: 'Déplacer' }).click();
  const moved = grid.getByRole('link', { name: /^15:15–15:45/ });
  await expect(moved).toBeVisible();
  // Then make it longer, from its lower edge.
  await dragBy(window, moved.locator('[data-resize]'), 2 * quarter);
  await confirmation.getByRole('button', { name: 'Changer la durée' }).click();
  const longer = grid.getByRole('link', { name: /^15:15–16:15/ });
  await expect(longer).toBeVisible();
  await expect(confirmation).toHaveCount(0);

  // Cancel the second one, with a reason.
  await longer.click();
  await window.getByRole('button', { name: 'Annuler le rendez-vous' }).click();
  await window.getByLabel("Motif de l'annulation").selectOption('clinic');
  await window
    .getByRole('form', { name: 'Annuler le rendez-vous' })
    .getByRole('button', { name: 'Annuler le rendez-vous' })
    .click();
  const status = window.getByTestId('appointment-status');
  await expect(status).toHaveAttribute('data-status', 'cancelled');
  await window.getByRole('link', { name: 'Retour au calendrier' }).click();
  await expect(grid.getByRole('link', { name: /Ben Exemple Zoé/ })).toHaveCount(1);

  // Removing a type keeps it on the appointments that have it.
  await window.locator('a[href="#/administration"]').first().click();
  await types.getByRole('button', { name: 'Retirer le type : Contrôle' }).click();
  await expect(types.getByRole('listitem')).toHaveCount(1);
  await window.locator('a[href="#/appointments"]').click();

  // Confirm the first one, then move it: it must be confirmed again.
  await block.click();
  await window.getByRole('button', { name: 'Marquer confirmé' }).click();
  await expect(status).toHaveAttribute('data-status', 'confirmed');
  await window.getByRole('link', { name: 'Déplacer ou modifier' }).click();
  await window.getByLabel('Heure').fill('16:30');
  await window.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(window.getByTestId('appointment')).toContainText('16:30–17:00');
  await expect(status).toHaveAttribute('data-status', 'scheduled');
  await window.getByRole('button', { name: 'Marquer arrivé' }).click();
  await expect(status).toHaveAttribute('data-status', 'arrived');
  await window.getByRole('link', { name: 'Retour au calendrier' }).click();
  await window.getByRole('radio', { name: 'Semaine' }).click();
  await expect(grid.getByRole('region')).toHaveCount(7);
  await grid.getByRole('link', { name: /^16:30/ }).scrollIntoViewIfNeeded();
  await window.screenshot({ path: `test-results/calendar-fr-${process.platform}.png` });
  await app.close();

  for (const name of readdirSync(dataDir).filter((f) => f.startsWith('clinic.db'))) {
    const bytes = readFileSync(join(dataDir, name));
    expect(bytes.includes(Buffer.from('Remarque inventée')), name).toBe(false);
  }

  app = await launch(dataDir);
  window = await visibleWindow(app);
  await login(window, ADMIN.username, ADMIN.password);
  await window.getByRole('radio', { name: 'العربية' }).click();
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await window.locator('a[href="#/appointments"]').click();
  const arabic = window.getByRole('link', { name: /^16:30–17:00, بن مثال زوي, Contrôle/ });
  await expect(arabic).toBeVisible();
  // Right to left: the first day of the week is on the right.
  const days = window.getByTestId('time-grid').getByRole('region');
  const [first, last] = [(await days.first().boundingBox())!, (await days.last().boundingBox())!];
  expect(first.x).toBeGreaterThan(last.x);
  await window.screenshot({ path: `test-results/calendar-ar-${process.platform}.png` });
  await window.getByRole('radio', { name: 'شهر' }).click();
  await expect(window.getByTestId('month-grid').getByRole('link')).toHaveCount(1);
  await window.screenshot({
    path: `test-results/calendar-month-ar-${process.platform}.png`,
    fullPage: true,
  });
  await window.getByTestId('month-grid').getByRole('link').click();
  await expect(window.getByTestId('appointment')).toContainText('Remarque inventée');
  await window.screenshot({ path: `test-results/appointment-ar-${process.platform}.png` });

  // On the patient file: the one expected today, and the cancelled one in the history (T3.8).
  await window.locator('a[href="#/patients"]').click();
  await window.getByRole('link', { name: 'بن مثال زوي' }).click();
  const visits = window.getByTestId('visits');
  await expect(visits.getByRole('region', { name: 'القادمة' })).toContainText('16:30–17:00');
  await expect(visits.getByRole('region', { name: 'السجل' })).toContainText('15:15–16:15');
  await visits.screenshot({ path: `test-results/visits-ar-${process.platform}.png` });
  await window.getByRole('radio', { name: 'FR' }).click();
  await visits.screenshot({ path: `test-results/visits-fr-${process.platform}.png` });
  await visits.getByRole('region', { name: 'À venir' }).getByRole('link').click();
  await expect(window.getByTestId('appointment')).toContainText('16:30–17:00');
  await app.close();
});

test('sets opening hours and closed days, and asks before booking outside them', async () => {
  const app = await launch(dataDir);
  const window = await visibleWindow(app);
  await completeSetup(window);

  await window.locator('a[href="#/administration"]').first().click();
  const hours = window.getByRole('form', { name: "Horaires d'ouverture" });
  const monday = hours.getByRole('group', { name: 'lundi' });
  await monday.getByLabel('Ouverture').fill('8h30');
  await monday.getByLabel('Pause de').fill('13');
  await monday.getByLabel('à', { exact: true }).fill('15');
  await monday.getByLabel('Fermeture').fill('18h');
  await hours.getByRole('button', { name: /^Copier le premier jour/ }).click();
  await hours.getByRole('button', { name: 'Enregistrer les horaires' }).click();
  await expect(window.getByText("Horaires d'ouverture enregistrés.")).toBeVisible();
  await expect(hours.getByRole('group', { name: 'samedi' }).getByLabel('Ouverture')).toHaveValue(
    '08:30',
  );

  // The public holidays of next year, all of them.
  const closures = window.getByTestId('closures');
  await closures.getByRole('button', { name: 'Ajouter les jours fériés' }).click();
  const year = new Date().getFullYear() + 1;
  await closures.getByLabel('Année').selectOption(String(year));
  await closures.screenshot({ path: `test-results/holidays-fr-${process.platform}.png` });
  await closures.getByRole('button', { name: 'Ajouter les jours choisis' }).click();
  await expect(closures.getByRole('listitem').filter({ hasText: 'Fête du Travail' })).toBeVisible();

  // Labour Day in the calendar, and a booking on that day.
  await window.locator('a[href="#/patients"]').click();
  await window.getByRole('link', { name: 'Nouveau patient' }).click();
  await window.getByLabel('Nom', { exact: true }).fill('Ben Exemple');
  await window.getByLabel('Prénom', { exact: true }).fill('Zoé');
  await window.getByRole('button', { name: 'Enregistrer le patient' }).click();
  await window
    .getByTestId('patient-file')
    .getByRole('link', { name: 'Nouveau rendez-vous' })
    .click();
  const form = window.getByRole('form', { name: 'Nouveau rendez-vous' });
  await form.getByLabel('Date').fill(`${year}-05-01`);
  await form.getByLabel('Heure').fill('14:00');
  await form.getByRole('button', { name: 'Enregistrer le rendez-vous' }).click();
  await expect(form.getByTestId('closed-notice')).toContainText('Fête du Travail');
  await form.getByRole('button', { name: 'Enregistrer quand même' }).click();
  const grid = window.getByTestId('time-grid');
  await expect(grid.getByRole('link', { name: /Ben Exemple Zoé/ })).toHaveCount(1);
  await expect(grid.getByRole('heading', { name: /Fête du Travail/ })).toBeVisible();
  await window.screenshot({ path: `test-results/calendar-closed-fr-${process.platform}.png` });

  // Shorter hours for a period: the calendar follows them, on those days only.
  await window.locator('a[href="#/administration"]').first().click();
  const seasons = window.getByTestId('seasons');
  await seasons.getByRole('button', { name: 'Ajouter une période' }).click();
  const period = seasons.getByRole('form', { name: 'Ajouter une période' });
  await period.getByLabel('Nom').fill('Ramadan inventé');
  await period.getByLabel('Premier jour').fill(`${year}-05-03`);
  await period.getByLabel('Dernier jour').fill(`${year}-05-30`);
  const first = period.getByRole('group', { name: 'lundi' });
  await expect(first.getByLabel('Ouverture')).toHaveValue('08:30');
  await first.getByLabel('Ouverture').fill('9h');
  await first.getByLabel('Pause de').fill('');
  await first.getByLabel('à', { exact: true }).fill('');
  await first.getByLabel('Fermeture').fill('14h');
  await period.getByRole('button', { name: /^Copier le premier jour/ }).click();
  await seasons.screenshot({ path: `test-results/season-fr-${process.platform}.png` });
  await period.getByRole('button', { name: 'Enregistrer' }).click();
  // By its text: the days of the form are list items too, until it closes.
  await expect(seasons.getByRole('listitem').filter({ hasText: 'Ramadan inventé' })).toBeVisible();
  await expect(period).toHaveCount(0);
  await window.locator('a[href="#/appointments"]').click();
  await window.locator('input[type="date"]').fill(`${year}-05-12`);
  await expect(grid.getByRole('region').filter({ hasText: '09:00–14:00' })).not.toHaveCount(0);
  await expect(grid).not.toContainText('15:00–18:00');
  await window.screenshot({ path: `test-results/calendar-season-fr-${process.platform}.png` });
  await window.locator('input[type="date"]').fill(`${year}-06-09`);
  await expect(grid).toContainText('15:00–18:00');
  await expect(grid).not.toContainText('09:00–14:00');

  // The administrator is told that someone is booked that day.
  await window.locator('a[href="#/administration"]').first().click();
  await expect(closures.getByRole('listitem').filter({ hasText: 'Fête du Travail' })).toContainText(
    '1 rendez-vous à venir est déjà pris',
  );
  await window.getByRole('radio', { name: 'العربية' }).click();
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await window
    .getByTestId('opening-hours')
    .screenshot({ path: `test-results/opening-ar-${process.platform}.png` });
  await window
    .getByTestId('seasons')
    .screenshot({ path: `test-results/season-ar-${process.platform}.png` });
  await window.locator('a[href="#/appointments"]').click();
  await window.locator('input[type="date"]').fill(`${year}-05-01`);
  await expect(grid.getByRole('heading', { name: /عيد الشغل/ })).toBeVisible();
  await window.screenshot({ path: `test-results/calendar-closed-ar-${process.platform}.png` });
  await app.close();
});

test('offers the time of a cancelled appointment to a patient of the waiting list', async () => {
  const app = await launch(dataDir);
  const window = await visibleWindow(app);
  await completeSetup(window);
  const register = async (firstName: string, phone: string) => {
    await window.locator('a[href="#/patients"]').click();
    await window.getByRole('link', { name: 'Nouveau patient' }).click();
    await window.getByLabel('Nom', { exact: true }).fill('Ben Exemple');
    await window.getByLabel('Prénom', { exact: true }).fill(firstName);
    await window.getByLabel('Téléphone', { exact: true }).fill(phone);
    await window.getByRole('button', { name: 'Enregistrer le patient' }).click();
    const file = window.getByTestId('patient-file');
    await expect(file).toContainText(firstName);
    return file;
  };

  // Zoé waits, from the patient file: afternoons only.
  const zoe = await register('Zoé', '98 000 111');
  await zoe.getByRole('link', { name: "Liste d'attente" }).click();
  const request = window.getByRole('form', { name: "Ajouter à la liste d'attente" });
  await expect(request.getByTestId('chosen-patient')).toContainText('Zoé');
  await request.getByLabel('Durée').selectOption('45');
  await request.getByLabel('Au plus tôt').fill('14h');
  await request.getByLabel('Priorité').selectOption('urgent');
  await window.screenshot({ path: `test-results/waiting-form-fr-${process.platform}.png` });
  // The confirmation of the patient file is shown over this button: a click reaches the button.
  // Clicked by position, as a person does: locator.click() would wait for a clear view.
  const save = request.getByRole('button', { name: 'Enregistrer' });
  await save.scrollIntoViewIfNeeded();
  const box = (await save.boundingBox())!;
  await window.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const list = window.getByTestId('waiting-list');
  await expect(list.getByRole('listitem')).toContainText('à partir de 14:00');

  // Ali books an afternoon, then cancels.
  const ali = await register('Ali', '98 000 222');
  await ali.getByRole('link', { name: 'Nouveau rendez-vous' }).click();
  const form = window.getByRole('form', { name: 'Nouveau rendez-vous' });
  const year = new Date().getFullYear() + 1;
  await form.getByLabel('Date').fill(`${year}-03-02`);
  await form.getByLabel('Heure').fill('15:00');
  await form.getByRole('button', { name: 'Enregistrer le rendez-vous' }).click();
  const grid = window.getByTestId('time-grid');
  await grid.getByRole('link', { name: /Ben Exemple Ali/ }).click();
  const details = window.getByTestId('appointment');
  await details.getByRole('button', { name: 'Annuler le rendez-vous' }).click();
  await details.getByLabel("Motif de l'annulation").selectOption('patient');
  await details.getByRole('button', { name: 'Annuler le rendez-vous' }).click();
  const matches = details.getByTestId('waiting-matches');
  await expect(matches).toContainText('Ben Exemple Zoé');
  await window.screenshot({ path: `test-results/waiting-match-fr-${process.platform}.png` });
  await matches.getByRole('button', { name: 'Choisir Ben Exemple Zoé' }).click();

  // The freed time is given to Zoé, who leaves the list.
  await expect(form.getByLabel('Heure')).toHaveValue('15:00');
  await expect(form.getByLabel('Durée')).toHaveValue('45');
  await form.getByRole('button', { name: 'Enregistrer le rendez-vous' }).click();
  await expect(grid.getByRole('link', { name: /^15:00–15:45, Ben Exemple Zoé/ })).toBeVisible();
  await window.getByRole('link', { name: "Liste d'attente" }).click();
  await expect(list).toContainText("Personne n'attend.");

  // Back on the list for an earlier time, in Arabic.
  await list.getByRole('link', { name: "Ajouter à la liste d'attente" }).click();
  await request.getByRole('searchbox').fill('Zoé');
  await request.getByRole('button', { name: /Ben Exemple Zoé/ }).click();
  await request.getByLabel('lundi').check();
  await request.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(list).toContainText('Prochain rendez-vous déjà pris');
  await window.getByRole('radio', { name: 'العربية' }).click();
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(list).toContainText('الاثنين');
  await window.screenshot({ path: `test-results/waiting-ar-${process.platform}.png` });
  await app.close();
});

test('lists whom to call for tomorrow and keeps the calls across a restart', async () => {
  let app = await launch(dataDir);
  let window = await visibleWindow(app);
  await completeSetup(window);
  await window.locator('a[href="#/patients"]').click();
  await window.getByRole('link', { name: 'Nouveau patient' }).click();
  await window.getByLabel('Nom', { exact: true }).fill('Ben Exemple');
  await window.getByLabel('Prénom', { exact: true }).fill('Zoé');
  await window.getByLabel('Téléphone', { exact: true }).fill('98 000 111');
  await window.getByLabel('Nom du responsable').fill('Parent Exemple');
  await window.getByLabel('Téléphone du responsable').fill('98 000 333');
  await window.getByRole('button', { name: 'Enregistrer le patient' }).click();
  await window
    .getByTestId('patient-file')
    .getByRole('link', { name: 'Nouveau rendez-vous' })
    .click();
  const form = window.getByRole('form', { name: 'Nouveau rendez-vous' });
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tunis' }).format(
    Date.now() + 24 * 60 * 60 * 1000,
  );
  await form.getByLabel('Date').fill(tomorrow);
  await form.getByLabel('Heure').fill('09:00');
  await form.getByRole('button', { name: 'Enregistrer le rendez-vous' }).click();
  await window.getByRole('link', { name: 'Rappels' }).click();

  let list = window.getByTestId('reminders');
  await expect(list.getByLabel('Rendez-vous du')).toHaveValue(tomorrow);
  const toCall = list.getByRole('region', { name: 'À appeler' });
  await expect(toCall.getByRole('listitem')).toContainText(/Parent Exemple.*98 000 333/);
  await toCall.getByRole('button', { name: 'Pas de réponse' }).click();
  await expect(list.getByTestId('last-call')).toContainText('Pas de réponse le');
  await window.screenshot({ path: `test-results/reminders-fr-${process.platform}.png` });
  await app.close();

  app = await launch(dataDir);
  window = await visibleWindow(app);
  await login(window, ADMIN.username, ADMIN.password);
  await window.locator('a[href="#/appointments"]').click();
  await window.getByRole('link', { name: 'Rappels' }).click();
  list = window.getByTestId('reminders');
  await expect(list.getByTestId('last-call')).toContainText('Pas de réponse le');
  await window.getByRole('radio', { name: 'العربية' }).click();
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await window.screenshot({ path: `test-results/reminders-ar-${process.platform}.png` });
  await list.getByRole('button', { name: 'المريض قادم' }).click();
  await expect(list).toContainText('أكد كل المرضى مواعيدهم.');
  await app.close();
});

test('merges two files of a patient, and separates them after a restart', async () => {
  let app = await launch(dataDir);
  let window = await visibleWindow(app);
  await completeSetup(window);
  const register = async (firstName: string, phone: string) => {
    await window.locator('a[href="#/patients"]').first().click();
    await window.getByRole('link', { name: 'Nouveau patient' }).click();
    await window.getByLabel('Nom', { exact: true }).fill('Ben Exemple');
    await window.getByLabel('Prénom', { exact: true }).fill(firstName);
    await window.getByLabel('Téléphone', { exact: true }).fill(phone);
    await window.getByRole('button', { name: 'Enregistrer le patient' }).click();
  };
  const answer = async (medication: string) => {
    await window.getByRole('link', { name: 'Remplir le questionnaire' }).click();
    await window.getByLabel('Médicaments en cours').fill(medication);
    await window.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(window.getByTestId('medical-history')).toContainText(medication);
  };
  const file = window.getByTestId('patient-file');
  await register('Zoé', '00 000 111');
  await expect(file).toContainText('A-00001');
  await answer('Traitement A');
  await window.getByRole('button', { name: 'Ajouter une allergie' }).click();
  const allergy = window.getByRole('form', { name: 'Ajouter une allergie' });
  await allergy.getByLabel('Substance').fill('Substance inventée');
  await allergy.getByLabel('Gravité').selectOption('severe');
  await allergy.getByRole('button', { name: 'Enregistrer' }).click();
  await register('Zoe', '00 000 222');
  await window.getByRole('button', { name: "C'est une autre personne : enregistrer" }).click();
  await expect(file).toContainText('A-00002');
  await answer('Traitement B');

  await window.getByRole('link', { name: 'Fusionner un doublon' }).click();
  await window.getByRole('button', { name: 'Comparer avec le dossier A-00001' }).click();
  await expect(window.getByTestId('comparison')).toContainText('00 000 111');
  await window.screenshot({
    path: `test-results/merge-fr-${process.platform}.png`,
    fullPage: true,
  });
  await window.getByRole('button', { name: 'Fusionner A-00001 dans A-00002' }).click();

  // The allergy of the other file is above the file at once, and its answers are to be reviewed.
  await expect(window.getByTestId('allergy-banner')).toContainText('Substance inventée');
  await expect(window.getByTestId('answers-to-review')).toContainText('Traitement A');
  await expect(window.getByTestId('merged-files')).toContainText('00 000 111');
  await window.getByRole('link', { name: 'Retour à la liste' }).click();
  await window.getByRole('searchbox').fill('A-00001');
  await expect(window.getByTestId('patient-list').getByRole('row')).toHaveCount(2);
  await expect(window.getByTestId('patient-list')).toContainText('A-00002');
  await app.close();

  app = await launch(dataDir);
  window = await visibleWindow(app);
  await login(window, ADMIN.username, ADMIN.password);
  await window.getByRole('radio', { name: 'العربية' }).click();
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await window.locator('a[href="#/patients"]').first().click();
  await window.getByRole('link', { name: 'Ben Exemple Zoe' }).click();
  const merged = window.getByTestId('merged-files');
  await expect(merged).toContainText('A-00001');
  await window.screenshot({
    path: `test-results/merged-ar-${process.platform}.png`,
    fullPage: true,
  });
  await merged.getByRole('button', { name: 'فصل الملف A-00001' }).click();
  await merged.getByRole('button', { name: 'فصل الملفين' }).click();
  await expect(merged).toHaveCount(0);
  await expect(window.getByTestId('allergy-banner')).toHaveAttribute('data-status', 'not_recorded');
  await window.locator('a[href="#/patients"]').first().click();
  await expect(window.getByTestId('patient-list').getByRole('row')).toHaveCount(3);
  await app.close();
});

test('charts the teeth of a patient, and keeps the history and the notation across a restart', async () => {
  let app = await launch(dataDir);
  let window = await visibleWindow(app);
  await completeSetup(window);
  await window.locator('a[href="#/patients"]').first().click();
  await window.getByRole('link', { name: 'Nouveau patient' }).click();
  await window.getByLabel('Nom', { exact: true }).fill('Ben Exemple');
  await window.getByLabel('Prénom', { exact: true }).fill('Zoé');
  await window.getByRole('button', { name: 'Enregistrer le patient' }).click();
  await window.getByRole('link', { name: 'Ouvrir le schéma' }).click();
  await expect(window.getByTestId('allergy-banner')).toBeVisible();

  // With the keyboard only: from the first tooth (18) to 16.
  const chart = window.getByTestId('odontogram');
  const tooth = (code: number) => chart.locator(`[data-tooth="${code}"]`);
  await tooth(18).focus();
  await window.keyboard.press('ArrowRight');
  await window.keyboard.press('ArrowRight');
  await expect(tooth(16)).toBeFocused();
  await window.keyboard.press('Enter');
  const form = window.getByRole('form', { name: 'Enregistrer un constat' });
  await form.getByLabel('Constat', { exact: true }).selectOption('caries');
  await form.getByLabel('mésiale').check();
  await form.getByLabel('occlusale').check();
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(tooth(16)).toHaveAccessibleName(
    'Dent 16, première molaire supérieure droite : Carie (mésiale, occlusale)',
  );

  // The filling takes the place of the caries.
  await form.getByLabel('Constat', { exact: true }).selectOption('restoration');
  await form.getByLabel('mésiale', { exact: true }).check();
  await form.getByLabel('occlusale', { exact: true }).check();
  await form.getByLabel('Carie (mésiale, occlusale)').check();
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(tooth(16)).toHaveAccessibleName(/Obturation \(mésiale, occlusale\)$/);

  // A finding that contradicts another one closes it, and says so before saving.
  await tooth(36).click();
  await form.getByLabel('Constat', { exact: true }).selectOption('crown');
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(tooth(36)).toHaveAccessibleName(/Couronne$/);
  await form.getByLabel('Constat', { exact: true }).selectOption('missing');
  await expect(form.getByLabel(/Couronne \(sera clos/)).toBeChecked();
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(tooth(36)).toHaveAccessibleName(/Dent absente$/);
  await window.getByText('Légende').click();
  await window.screenshot({
    path: `test-results/chart-fr-${process.platform}.png`,
    fullPage: true,
  });

  // The same teeth, numbered as this user wants.
  await window.locator('a[href="#/settings"]').first().click();
  await window.getByRole('radio', { name: 'Palmer' }).click();
  await expect(window.getByText('Exemple : dent UR6,')).toBeVisible();
  await expect(window.getByRole('radio', { name: 'Palmer' })).toBeChecked();
  await window.screenshot({ path: `test-results/notation-fr-${process.platform}.png` });
  await app.close();

  app = await launch(dataDir);
  window = await visibleWindow(app);
  await login(window, ADMIN.username, ADMIN.password);
  // The login screen has a language switch too, but there the user's own language wins.
  await expect(window.locator('a[href="#/patients"]').first()).toBeVisible();
  await window.getByRole('radio', { name: 'العربية' }).click();
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await window.locator('a[href="#/patients"]').first().click();
  await window.getByRole('link', { name: 'Ben Exemple Zoé' }).click();
  await window.getByRole('link', { name: 'فتح المخطط' }).click();
  const arabic = window.getByTestId('odontogram');
  await expect(arabic.locator('[data-tooth="16"]')).toHaveAccessibleName(/حشوة/);
  await expect(arabic.locator('[data-tooth="16"]')).toHaveAccessibleName(/^السن UR6،/);
  // The patient's right stays on the left of the screen.
  const right = await arabic.locator('[data-tooth="16"]').boundingBox();
  const left = await arabic.locator('[data-tooth="26"]').boundingBox();
  expect(right!.x).toBeLessThan(left!.x);
  await expect(window.getByTestId('chart-history').getByRole('row')).toHaveCount(5);
  await arabic.locator('[data-tooth="16"]').click();
  await window.screenshot({
    path: `test-results/chart-ar-${process.platform}.png`,
    fullPage: true,
  });
  await app.close();
});

test('keeps the procedures of the clinic and their fees, across a restart', async () => {
  let app = await launch(dataDir);
  let window = await visibleWindow(app);
  await completeSetup(window);
  await window.locator('a[href="#/administration"]').first().click();
  let card = window.getByTestId('procedures');
  const add = async (texts: Record<string, string>, category: string) => {
    await card.getByRole('button', { name: 'Ajouter un acte' }).click();
    const form = card.getByRole('form', { name: 'Ajouter un acte' });
    for (const [label, value] of Object.entries(texts)) {
      await form.getByLabel(label, { exact: true }).fill(value);
    }
    await form.getByLabel('Catégorie').selectOption(category);
    if ('Code CNAM' in texts) {
      await form.scrollIntoViewIfNeeded();
      await card.screenshot({ path: `test-results/procedures-form-fr-${process.platform}.png` });
    }
    await form.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(form).toHaveCount(0);
  };
  await add(
    { 'Nom en français': 'Consultation inventée', 'Honoraires habituels': '40' },
    'Consultation',
  );
  await add(
    {
      'Nom en français': 'Détartrage inventé',
      'Nom en arabe': 'تنظيف تجريبي',
      'Honoraires habituels': '62,5',
      'Code du cabinet': 'D1',
      'Code CNAM': 'TEST1',
    },
    'Prévention',
  );
  const scaling = card.getByRole('listitem').filter({ hasText: 'Détartrage inventé' });
  await expect(scaling).toContainText(/62,500/);
  await scaling.getByRole('button', { name: /^Modifier/ }).click();
  await card.getByLabel('Honoraires habituels').fill('1 250,000');
  await card.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(scaling).toContainText(/1.250,000/);
  await card.getByRole('button', { name: "Retirer l'acte : Consultation inventée" }).click();
  await expect(card.getByRole('listitem')).toHaveCount(1);
  await app.close();

  app = await launch(dataDir);
  window = await visibleWindow(app);
  await login(window, ADMIN.username, ADMIN.password);
  await window.getByRole('radio', { name: 'العربية' }).click();
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await window.locator('a[href="#/administration"]').first().click();
  card = window.getByTestId('procedures');
  await expect(card.getByRole('listitem')).toHaveCount(1);
  await expect(card.getByRole('listitem')).toContainText('تنظيف تجريبي');
  await expect(card.getByRole('listitem')).toContainText('D1');
  await card.screenshot({ path: `test-results/procedures-ar-${process.platform}.png` });
  await app.close();
});

test('proposes a treatment plan, records the choice and what is done, across a restart', async () => {
  let app = await launch(dataDir);
  let window = await visibleWindow(app);
  await completeSetup(window);
  await window.locator('a[href="#/administration"]').first().click();
  const procedures = window.getByTestId('procedures');
  for (const [french, arabic, fee] of [
    ['Couronne inventée', 'تاج تجريبي', '450'],
    ['Soin inventé', 'علاج تجريبي', '62,5'],
  ] as const) {
    await procedures.getByRole('button', { name: 'Ajouter un acte' }).click();
    const form = procedures.getByRole('form', { name: 'Ajouter un acte' });
    await form.getByLabel('Nom en français').fill(french);
    await form.getByLabel('Nom en arabe').fill(arabic);
    await form.getByLabel('Honoraires habituels').fill(fee);
    await form.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(form).toHaveCount(0);
  }
  await window.locator('a[href="#/patients"]').first().click();
  await window.getByRole('link', { name: 'Nouveau patient' }).click();
  await window.getByLabel('Nom', { exact: true }).fill('Ben Exemple');
  await window.getByLabel('Prénom', { exact: true }).fill('Zoé');
  await window.getByRole('button', { name: 'Enregistrer le patient' }).click();
  await window.getByRole('link', { name: 'Ouvrir les plans' }).click();
  await expect(window.getByTestId('allergy-banner')).toBeVisible();

  await window.getByRole('button', { name: 'Nouveau plan' }).click();
  let form = window.getByRole('form');
  const add = async (procedure: string) => {
    await form.getByLabel('Acte', { exact: true }).selectOption(procedure);
    await form.getByRole('button', { name: 'Ajouter au plan' }).click();
  };
  await form.getByLabel('Titre du plan').fill('Option A : couronne');
  await add('Soin inventé');
  await add('Couronne inventée');
  const care = form.getByRole('group', { name: 'Soin inventé' });
  await care.getByLabel('Dent', { exact: true }).selectOption('16');
  await care.getByLabel('mésiale').check();
  const crown = form.getByRole('group', { name: 'Couronne inventée' });
  await crown.getByLabel('Étape').selectOption('2');
  await crown.getByLabel('Dent', { exact: true }).selectOption('16');
  await crown.getByLabel('Honoraires').fill('400');
  await expect(form.getByTestId('form-total')).toHaveText(/462,500/);
  await window.screenshot({
    path: `test-results/plan-form-fr-${process.platform}.png`,
    fullPage: true,
  });
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  const plan = (name: string) => window.getByRole('group', { name, exact: true });
  await expect(plan('Option A : couronne').getByTestId('plan-total')).toHaveText(/462,500/);

  // The other option starts as a copy.
  await window.getByRole('button', { name: /^Proposer une autre option/ }).click();
  form = window.getByRole('form');
  await form.getByLabel('Titre du plan').fill('Option B : soin seul');
  await form.getByRole('button', { name: 'Retirer du plan : Couronne inventée' }).click();
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(window.getByTestId('plan')).toHaveCount(2);

  await plan('Option A : couronne').getByRole('button', { name: 'Le patient accepte' }).click();
  await window.getByRole('button', { name: "Enregistrer l'accord" }).click();
  await expect(plan('Option A : couronne')).toContainText('Accepté par le patient');
  await expect(plan('Option B : soin seul')).toContainText('Non retenu');
  await expect(plan('Option A : couronne').getByRole('button', { name: /^Modifier/ })).toHaveCount(
    0,
  );
  await window.screenshot({
    path: `test-results/plans-fr-${process.platform}.png`,
    fullPage: true,
  });

  // The first item is carried out: the plan fills in the form.
  await window.getByRole('link', { name: 'Retour au dossier' }).click();
  const treatments = window.getByTestId('treatments');
  await treatments.getByRole('button', { name: 'Enregistrer un soin' }).click();
  form = treatments.getByRole('form', { name: 'Enregistrer un soin' });
  const record = async (option: string) => {
    await form.getByLabel('Acte', { exact: true }).selectOption({ label: option });
    await form.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(form).toHaveCount(0);
  };
  await form.getByLabel('Acte', { exact: true }).selectOption({ label: 'Soin inventé (16)' });
  await expect(form.getByLabel('mésiale')).toBeChecked();
  await expect(form.getByLabel('Honoraires')).toHaveValue('62,500');
  await treatments.scrollIntoViewIfNeeded();
  await window.screenshot({ path: `test-results/treatment-form-fr-${process.platform}.png` });
  await record('Soin inventé (16)');
  await expect(treatments.getByTestId('treatment')).toContainText('Option A : couronne');

  // One recorded by mistake is cancelled, and stays in the list.
  await treatments.getByRole('button', { name: 'Enregistrer un soin' }).click();
  await record('Couronne inventée');
  const mistake = treatments.getByTestId('treatment').filter({ hasText: 'Couronne inventée' });
  await mistake.getByRole('button', { name: /^Annuler le soin/ }).click();
  await mistake.getByLabel("Motif de l'annulation").fill('Pas encore posée');
  await mistake.getByRole('button', { name: 'Annuler ce soin' }).click();
  await expect(mistake).toContainText('Pas encore posée');
  await treatments.scrollIntoViewIfNeeded();
  await window.screenshot({ path: `test-results/treatments-fr-${process.platform}.png` });
  await app.close();

  app = await launch(dataDir);
  window = await visibleWindow(app);
  await login(window, ADMIN.username, ADMIN.password);
  await window.getByRole('radio', { name: 'العربية' }).click();
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await window.locator('a[href="#/patients"]').first().click();
  await window.getByRole('link', { name: 'Ben Exemple Zoé' }).click();
  await expect(window.getByTestId('plans-card')).toContainText('Option A : couronne');
  await expect(window.getByTestId('treatment')).toHaveCount(2);
  await window.getByTestId('treatments').scrollIntoViewIfNeeded();
  await window.screenshot({ path: `test-results/treatments-ar-${process.platform}.png` });
  await window.getByRole('link', { name: 'فتح الخطط' }).click();
  await expect(plan('Option A : couronne').getByText(/^أُنجز في/)).toHaveCount(1);
  await expect(plan('Option A : couronne')).toContainText('تاج تجريبي');
  await expect(plan('Option A : couronne')).toContainText('مقبولة');
  await window.screenshot({
    path: `test-results/plans-ar-${process.platform}.png`,
    fullPage: true,
  });
  await app.close();
});

test('keeps a note through a lock, writes notes and examinations, and corrects them without erasing', async () => {
  let app = await launch(dataDir);
  let window = await visibleWindow(app);
  await completeSetup(window);
  await window.locator('a[href="#/patients"]').first().click();
  await window.getByRole('link', { name: 'Nouveau patient' }).click();
  await window.getByLabel('Nom', { exact: true }).fill('Ben Exemple');
  await window.getByLabel('Prénom', { exact: true }).fill('Zoé');
  await window.getByRole('button', { name: 'Enregistrer le patient' }).click();

  const add = async (text: string) => {
    await window.getByRole('button', { name: 'Nouvelle note' }).click();
    const form = window.getByRole('form', { name: 'Nouvelle note' });
    await form.getByLabel('Texte').fill(text);
    await form.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(form).toHaveCount(0);
  };
  const amend = async (kind: string, field: string, text: string) => {
    await window.getByTestId('note').first().getByRole('button').click();
    const form = window.getByRole('form', { name: /^Compléter ou corriger/ });
    await form.getByRole('radio', { name: kind }).check();
    await form.getByLabel(field).fill(text);
    await form.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(form).toHaveCount(0);
  };

  // Locked in the middle of a note: nothing of it is left on screen, and it is there afterwards.
  const unlock = async () => {
    await expect(window.getByRole('heading', { level: 1 })).toHaveText('Session verrouillée');
    await expect(window.getByText('Note confidentielle')).toHaveCount(0);
    await expect(window.locator('textarea')).toHaveCount(0);
    await window.locator('input[type="password"]').fill(ADMIN.password);
    await window.locator('main form button[type="submit"]').click();
  };
  const draft = window.getByRole('form', { name: 'Nouvelle note' });
  await window.getByRole('button', { name: 'Nouvelle note' }).click();
  await draft.getByLabel('Texte').fill('Note confidentielle à moitié');
  await expect
    .poll(() =>
      window.evaluate(async () => {
        const { dcm, location } = globalThis as unknown as {
          location: { hash: string };
          dcm: { drafts: { list(id: string): Promise<{ value: unknown[] }> } };
        };
        return (await dcm.drafts.list(location.hash.split('/')[2]!)).value.length;
      }),
    )
    .toBe(1);
  await app.evaluate(({ powerMonitor }) => {
    powerMonitor.emit('lock-screen');
  });
  await unlock();
  await expect(draft.getByLabel('Texte')).toHaveValue('Note confidentielle à moitié');
  await expect(draft.getByTestId('draft-notice')).toBeVisible();
  await window.getByTestId('notes').scrollIntoViewIfNeeded();
  await window.screenshot({ path: `test-results/draft-fr-${process.platform}.png` });
  // With the button, what was typed last is kept too.
  await draft.getByLabel('Texte').fill('Note confidentielle presque finie');
  await window.getByRole('button', { name: 'Verrouiller la session' }).click();
  await unlock();
  await expect(draft.getByLabel('Texte')).toHaveValue('Note confidentielle presque finie');
  await draft.getByRole('button', { name: 'Annuler' }).click();
  await expect(draft).toHaveCount(0);

  const first = window.getByTestId('note').first();
  await add('Note confidentielle inventée\nDent 16');
  await amend('Correction', 'Texte', 'Il s’agit de la dent 26');
  await expect(first).toContainText('Dent 16');
  await expect(first).toContainText('Il s’agit de la dent 26');
  await window.getByTestId('notes').scrollIntoViewIfNeeded();
  await window.screenshot({ path: `test-results/notes-fr-${process.platform}.png` });
  await add('Écrite dans le mauvais dossier');
  await amend('Retrait de la note', 'Motif du retrait', 'Mauvais dossier');
  await expect(first).toContainText('Note retirée');
  await expect(first.getByText('Écrite dans le mauvais dossier')).toBeHidden();

  // An examination, then its correction.
  const exams = window.getByTestId('exams');
  await exams.getByRole('button', { name: 'Nouvel examen' }).click();
  let form = exams.getByRole('form', { name: 'Nouvel examen' });
  await form.getByLabel('Motif de consultation').fill('Douleur confidentielle à gauche');
  await form.getByLabel('Gencives et parodonte').fill('Saignement au sondage\nTartre');
  await form.getByLabel('Hygiène bucco-dentaire').selectOption({ label: 'Moyenne' });
  await exams.scrollIntoViewIfNeeded();
  await window.screenshot({ path: `test-results/exam-form-fr-${process.platform}.png` });
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await exams.getByRole('button', { name: /^Corriger l'examen/ }).click();
  form = exams.getByRole('form', { name: /^Corriger l'examen/ });
  await form.getByLabel('Motif de consultation').fill('Douleur à droite');
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(exams.getByText('Douleur à droite')).toBeVisible();
  await expect(exams.getByText('Douleur confidentielle à gauche')).toBeHidden();
  await exams.scrollIntoViewIfNeeded();
  await window.screenshot({ path: `test-results/exams-fr-${process.platform}.png` });
  await app.close();

  // Clinical text is nowhere on the disk in clear.
  for (const file of readdirSync(dataDir).filter((name) => name.startsWith('clinic.db'))) {
    expect(readFileSync(join(dataDir, file)).includes('confidentielle')).toBe(false);
  }

  app = await launch(dataDir);
  window = await visibleWindow(app);
  await login(window, ADMIN.username, ADMIN.password);
  await window.getByRole('radio', { name: 'العربية' }).click();
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await window.locator('a[href="#/patients"]').first().click();
  await window.getByRole('link', { name: 'Ben Exemple Zoé' }).click();
  await expect(window.getByTestId('note')).toHaveCount(2);
  await expect(window.getByTestId('note').last()).toContainText('تصحيح');
  await window.getByTestId('note').first().getByText('عرض النص المسحوب').click();
  await expect(window.getByText('Écrite dans le mauvais dossier')).toBeVisible();
  await window.getByTestId('notes').scrollIntoViewIfNeeded();
  await window.screenshot({ path: `test-results/notes-ar-${process.platform}.png` });
  await expect(window.getByTestId('exam')).toHaveCount(1);
  await window.getByTestId('exam').getByText('عرض النسخة السابقة').click();
  await expect(window.getByText('Douleur confidentielle à gauche')).toBeVisible();
  await window.getByTestId('exams').scrollIntoViewIfNeeded();
  await window.screenshot({ path: `test-results/exams-ar-${process.platform}.png` });
  await app.close();
});

test('backs up through the UI and restores on a new installation with the recovery code', async () => {
  test.setTimeout(240_000);
  const backupFolder = tempDir('dcm-e2e-backups-');

  // Installation A: setup, first backup folder chosen at the end of the wizard, backup now.
  let app = await launch(dataDir);
  let window = await visibleWindow(app);
  await stubDialogs(app, backupFolder);
  const code = await completeSetup(window, 'fr', async () => {
    await window.getByTestId('setup-choose-backup-folder').click();
    await expect(window.getByTestId('setup-backup-folder')).toBeVisible();
    // The first backup is made and verified before the clinic is used.
    await expect(window.getByTestId('setup-backup-result')).toHaveAttribute(
      'data-status',
      'verified',
      { timeout: 60_000 },
    );
  });
  const sourceDevice = await window.getByTestId('device-id').textContent();
  const backupFile = await backUpNow(window, backupFolder);
  await expect(window.getByTestId('backup-history')).toContainText('Vérifiée');
  await window.getByRole('link', { name: /Tableau de bord/ }).click();
  await expect(window.getByTestId('backup-indicator')).toHaveAttribute('data-state', 'ok');
  await app.close();

  // The backup file is encrypted: no SQLite header, no account or clinic name in clear.
  const bytes = readFileSync(backupFile).toString('latin1');
  expect(bytes.startsWith('DCMBKP')).toBe(true);
  expect(bytes).not.toContain('SQLite format');
  expect(bytes).not.toContain(ADMIN.username);
  expect(bytes).not.toContain('Cabinet E2E');
  for (const group of code.split('-')) expect(bytes).not.toContain(group);

  // Installation B (another data folder: another computer), restored from the setup wizard
  // in Arabic.
  const otherData = tempDir('dcm-e2e-restored-');
  app = await launch(otherData);
  window = await visibleWindow(app);
  await window.getByRole('radio', { name: 'العربية' }).click();
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await window.getByTestId('setup-restore').click();
  await restoreFrom(app, window, backupFile, code);
  await window.screenshot({ path: `test-results/restore-staged-ar-${process.platform}.png` });
  await restartAfterRestore(app, window);

  app = await launch(otherData);
  window = await visibleWindow(app);
  await expect(window.getByTestId('restore-notice')).toHaveAttribute('data-outcome', 'applied');
  await login(window, ADMIN.username, ADMIN.password);
  await expect(window.getByTestId('current-user')).toHaveText(ADMIN.displayName);
  // A restored installation is a new device: it never reuses the source's identity.
  const restoredDevice = await window.getByTestId('device-id').textContent();
  expect(restoredDevice).not.toBe(sourceDevice);
  expect(diagnosticEvents(otherData).map((e) => e.event)).toEqual(
    expect.arrayContaining(['restore_staged', 'restore_applied']),
  );
  const log = readFileSync(join(otherData, 'logs', 'diagnostics.log'), 'utf8');
  for (const group of code.split('-')) expect(log).not.toContain(group);
  await stubDialogs(app, null);
  await app.close();
});

test('a damaged database opens the recovery screen, which restores the last backup', async () => {
  test.setTimeout(240_000);
  const backupFolder = tempDir('dcm-e2e-backups-');
  let app = await launch(dataDir);
  let window = await visibleWindow(app);
  await stubDialogs(app, backupFolder);
  const code = await completeSetup(window, 'fr', async () => {
    await window.getByTestId('setup-choose-backup-folder').click();
    await expect(window.getByTestId('setup-backup-folder')).toBeVisible();
    // The first backup is made and verified before the clinic is used.
    await expect(window.getByTestId('setup-backup-result')).toHaveAttribute(
      'data-status',
      'verified',
      { timeout: 60_000 },
    );
  });
  const backupFile = await backUpNow(window, backupFolder);
  await app.close();

  // Damage the first pages of the encrypted database (synthetic data only).
  const fd = openSync(join(dataDir, 'clinic.db'), 'r+');
  writeSync(fd, Buffer.alloc(8192, 0x5a), 0, 8192, 0);
  closeSync(fd);

  app = await launch(dataDir);
  window = await visibleWindow(app);
  const recovery = window.getByTestId('recovery-screen');
  await expect(recovery).toBeVisible({ timeout: 20_000 });
  await expect(recovery).toHaveAttribute('data-reason', /database_unreadable|integrity_failed/);
  await expect(window.getByRole('navigation')).toHaveCount(0);
  await window.screenshot({ path: `test-results/recovery-fr-${process.platform}.png` });
  // Only the recovery channels exist: the rest of the bridge is refused by the main process.
  const refused = await window.evaluate(() =>
    (globalThis as unknown as { dcm: { users: { list(): Promise<unknown> } } }).dcm.users.list(),
  );
  expect(refused).toEqual({ ok: false, error: { code: 'recovery_mode' } });
  expect(diagnosticEvents(dataDir).map((e) => e.event)).toContain('recovery_mode_entered');

  await restoreFrom(app, window, backupFile, code);
  await restartAfterRestore(app, window);

  app = await launch(dataDir);
  window = await visibleWindow(app);
  await expect(window.getByTestId('restore-notice')).toHaveAttribute('data-outcome', 'applied');
  await login(window, ADMIN.username, ADMIN.password);
  await expect(window.getByTestId('system-status')).toContainText('Opérationnelle');
  // The damaged files are kept aside during the first start after the restore…
  expect(readdirSync(dataDir).filter((f) => f.startsWith('pre-restore-'))).toHaveLength(1);
  await stubDialogs(app, null);
  await app.close();

  // …and removed at the next start, once the restored database has proven itself.
  app = await launch(dataDir);
  window = await visibleWindow(app);
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Connexion');
  expect(readdirSync(dataDir).filter((f) => f.startsWith('pre-restore-'))).toEqual([]);
  expect(diagnosticEvents(dataDir).map((e) => e.event)).toContain('restore_finalized');
  await stubDialogs(app, null);
  await app.close();
});

test('a receptionist cannot run, list or restore backups, even by calling the bridge', async () => {
  const app = await launch(dataDir);
  const window = await visibleWindow(app);
  await completeSetup(window);
  await window.getByRole('link', { name: /Administration/ }).click();
  await window.getByRole('button', { name: 'Ajouter un utilisateur' }).click();
  const form = window.getByRole('form', { name: 'Ajouter un utilisateur' });
  await form.getByLabel('Nom affiché').fill('Accueil E2E');
  await form.getByLabel('Identifiant').fill('accueil.e2e');
  await form.locator('input[type="password"]').nth(0).fill('temporaire-accueil-1');
  await form.locator('input[type="password"]').nth(1).fill('temporaire-accueil-1');
  await form.getByLabel(/Secrétaire/).check();
  await form.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(window.getByTestId('user-accueil.e2e')).toBeVisible();
  await window.getByRole('button', { name: 'Se déconnecter' }).click();
  await login(window, 'accueil.e2e', 'temporaire-accueil-1');
  await expect(window.locator('input[type="password"]')).toHaveCount(3);
  const pw = window.locator('input[type="password"]');
  await pw.nth(0).fill('temporaire-accueil-1');
  await pw.nth(1).fill('palmier-orange-port');
  await pw.nth(2).fill('palmier-orange-port');
  await window.locator('main form button[type="submit"]').click();
  await expect(window.getByTestId('current-user')).toHaveText('Accueil E2E');

  await expect(window.getByRole('link', { name: /Sauvegardes/ })).toHaveCount(0);
  const refused = await window.evaluate(async () => {
    const dcm = (
      globalThis as unknown as {
        dcm: {
          backup: { runNow(): Promise<unknown>; destinations(): Promise<unknown> };
          restore: { chooseFile(c: string): Promise<unknown> };
        };
      }
    ).dcm;
    return [
      await dcm.backup.runNow(),
      await dcm.backup.destinations(),
      await dcm.restore.chooseFile('admin'),
      await dcm.restore.chooseFile('setup'),
    ];
  });
  expect(refused).toEqual([
    { ok: false, error: { code: 'forbidden' } },
    { ok: false, error: { code: 'forbidden' } },
    { ok: false, error: { code: 'forbidden' } },
    // The anonymous setup restore closes for good once the clinic is set up.
    { ok: false, error: { code: 'setup_complete' } },
  ]);
  await app.close();
});

test('a first start killed before its key is verified never leaves setup on an unreadable database', async () => {
  test.setTimeout(300_000);
  // 1. Kill the first start once its key file exists. On Windows, wait for a failed check:
  //    the key file exists but Chromium has not yet written its key to `Local State`.
  let app = await launch(dataDir);
  const names = () => diagnosticEvents(dataDir).map((e) => e.event);
  await expect
    .poll(
      () =>
        names().includes('first_run_key_verified') ||
        (existsSync(join(dataDir, 'keystore.json')) &&
          (process.platform !== 'win32' || names().includes('first_run_check_failed'))),
      { timeout: 60_000 },
    )
    .toBe(true);
  await killHard(app);
  // clinic.db exists only once its key was verified (on macOS and Linux, with the development
  // key, the first start can finish before the kill lands; on Windows it is still verifying).
  if (existsSync(join(dataDir, 'clinic.db'))) {
    expect(diagnosticEvents(dataDir).map((e) => e.event)).toContain('first_run_key_verified');
  }

  // 2. The next start completes the first start (reusing or replacing the key), then setup.
  let skip = diagnosticEvents(dataDir).length;
  app = await relaunchAfterKill(dataDir);
  let window = await visibleWindow(app);
  await completeSetup(window);
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Tableau de bord');
  expect(diagnosticEvents(dataDir).map((e) => e.event)).toContain('first_run_key_verified');
  const events = diagnosticEvents(dataDir).slice(skip);
  expect(events.map((e) => e.event)).not.toContain('first_run_failed');
  expect(events.map((e) => e.event)).not.toContain('recovery_mode_entered');

  // 3. Kill again (no clean shutdown, so nothing is flushed at quit): the key that setup used was
  //    already on disk, so the next start opens the database and offers the login screen.
  await killHard(app);
  skip = diagnosticEvents(dataDir).length;
  app = await relaunchAfterKill(dataDir);
  window = await visibleWindow(app);
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Connexion', {
    timeout: 60_000,
  });
  await login(window, ADMIN.username, ADMIN.password);
  await expect(window.getByTestId('current-user')).toHaveText(ADMIN.displayName);
  const after = diagnosticEvents(dataDir).slice(skip);
  expect(after.find((e) => e.event === 'integrity_checked')?.['code']).toBe('full');
  expect(after.map((e) => e.event)).not.toContain('recovery_mode_entered');
  expect(after.map((e) => e.event)).not.toContain('first_run_started');
  await stubDialogs(app, null);
  await app.close();
});
