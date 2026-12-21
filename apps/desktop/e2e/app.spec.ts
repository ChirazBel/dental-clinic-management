import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

// Launch the app directory (not the bundle) so Electron reads package.json for name and version.
const appDir = join(import.meta.dirname, '..');
const isLinux = process.platform === 'linux';

/**
 * Launches the built application against an isolated, empty data directory.
 * Windows and macOS use the real OS key protection (DPAPI / Keychain). Linux CI machines
 * have no keyring, so the explicit development keystore is enabled there; the database is
 * still encrypted.
 */
async function launch(dataDir: string): Promise<ElectronApplication> {
  // Chromium's network log records every host resolution and outgoing connection made by the
  // browser process, including requests that bypass session.webRequest (spell-check
  // dictionaries, component updates). afterEach asserts that there were none.
  const netLog = `${dataDir}-net-${netLogs.length}.json`;
  netLogs.push(netLog);
  return electron.launch({
    args: [...(isLinux ? ['--no-sandbox'] : []), `--log-net-log=${netLog}`, appDir],
    env: {
      ...process.env,
      DCM_DATA_DIR: dataDir,
      DCM_INSECURE_DEV_KEYSTORE: isLinux ? '1' : '0',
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
  const window = await app.firstWindow();
  await expect
    .poll(
      () =>
        app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false),
      { timeout: 20_000 },
    )
    .toBe(true);
  return window;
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
async function completeSetup(window: Page, language: 'fr' | 'ar' = 'fr'): Promise<string> {
  if (language === 'ar') {
    await window.getByRole('radio', { name: 'العربية' }).click();
    await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  }
  await window.locator('main button').last().click(); // "Set up a new clinic"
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
  await window.locator('main button').last().click(); // "Open the dashboard"
  await expect(window.getByRole('navigation')).toBeVisible();
  return code;
}

async function login(window: Page, username: string, password: string): Promise<void> {
  await window.locator('input[autocomplete="username"]').fill(username);
  await window.locator('input[type="password"]').fill(password);
  await window.locator('main form button[type="submit"]').click();
}

let dataDir: string;
let netLogs: string[] = [];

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
  netLogs = [];
});

test.afterEach(() => {
  const logs = netLogs;
  rmSync(dataDir, { recursive: true, force: true });
  const activity = logs.flatMap(networkActivity);
  for (const log of logs) rmSync(log, { force: true });
  expect(activity, 'the application made network requests').toEqual([]);
});

test('first run: setup wizard in French, then an encrypted, offline clinic', async () => {
  const app = await launch(dataDir);
  const window = await visibleWindow(app);
  await expect(window.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(window.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Bienvenue');
  await window.screenshot({ path: `test-results/setup-fr-${process.platform}.png` });
  const code = await completeSetup(window);
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Tableau de bord');
  await expect(window.getByTestId('current-user')).toHaveText(ADMIN.displayName);
  // Data protection card: recovery code confirmed, no backup yet (PR 2b).
  await expect(window.getByTestId('recovery-indicator')).toHaveAttribute('data-state', 'ok');
  await expect(window.getByTestId('backup-indicator')).toHaveAttribute('data-state', 'attention');
  const status = window.getByTestId('system-status');
  await expect(status).toContainText('Opérationnelle');
  await expect(status).toContainText('0002_security');
  const { version } = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')) as {
    version: string;
  };
  await expect(window.getByTestId('app-version')).toHaveText(version);

  // Key protection: the real OS credential store on Windows and macOS.
  await expect(window.getByTestId('key-protection')).toHaveAttribute(
    'data-protection',
    isLinux ? 'insecure-dev' : 'os',
  );
  const keyFile = JSON.parse(readFileSync(join(dataDir, 'keystore.json'), 'utf8')) as {
    protection: string;
  };
  expect(keyFile.protection).toBe(isLinux ? 'insecure-dev' : 'os');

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
      'clinic',
      'dataProtection',
      'preferences',
      'recovery',
      'roleOptions',
      'session',
      'setup',
      'system',
      'users',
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

test('the renderer cannot read local files or leave its origin', async () => {
  const app = await launch(dataDir);
  const window = await visibleWindow(app);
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
  // Only meaningful with real OS protection (Windows DPAPI, macOS Keychain).
  test.skip(isLinux, 'Linux CI has no OS credential store');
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
  await app.close();
});

test('locks on the OS lock screen and only the same user can unlock', async () => {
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
  const locked = await window.evaluate(() =>
    (
      globalThis as unknown as { dcm: { dataProtection: { status(): Promise<unknown> } } }
    ).dcm.dataProtection.status(),
  );
  expect(locked).toEqual({ ok: false, error: { code: 'session_locked' } });

  await window.locator('input[type="password"]').fill('pas-le-bon-mot-de-passe');
  await window.locator('main form button[type="submit"]').click();
  await expect(window.getByRole('alert')).toContainText('incorrect');
  await window.locator('input[type="password"]').fill(ADMIN.password);
  await window.locator('main form button[type="submit"]').click();
  await expect(window.getByTestId('device-id')).toBeVisible();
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
  await window.getByRole('button', { name: 'Se déconnecter' }).click();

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
        };
      }
    ).dcm;
    return [await dcm.users.list(), await dcm.recovery.issue()];
  });
  expect(refused).toEqual([
    { ok: false, error: { code: 'forbidden' } },
    { ok: false, error: { code: 'forbidden' } },
  ]);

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
