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
  return electron.launch({
    args: [...(isLinux ? ['--no-sandbox'] : []), appDir],
    env: {
      ...process.env,
      DCM_DATA_DIR: dataDir,
      DCM_INSECURE_DEV_KEYSTORE: isLinux ? '1' : '0',
      ELECTRON_RENDERER_URL: '',
    },
  });
}

/** The window is created hidden and shown on 'ready-to-show'; wait for that before screenshots. */
async function visibleWindow(app: ElectronApplication): Promise<Page> {
  const window = await app.firstWindow();
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false),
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

let dataDir: string;

test.beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'dcm-e2e-'));
});

test.afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

test('starts offline in French with an encrypted local database', async () => {
  const app = await launch(dataDir);
  const window = await visibleWindow(app);
  await expect(window.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(window.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Tableau de bord');
  const status = window.getByTestId('system-status');
  await expect(status).toContainText('Opérationnelle');
  await expect(status).toContainText('0001_foundation');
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
    bridge: ['preferences', 'system'],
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

test('switches to Arabic RTL live and remembers it after a restart', async () => {
  let app = await launch(dataDir);
  let window = await visibleWindow(app);
  const deviceId = await window.getByTestId('device-id').textContent();

  await window.getByRole('link', { name: /Paramètres/ }).click();
  await window
    .getByRole('radiogroup', { name: "Langue de l'interface" })
    .getByRole('radio', { name: 'العربية' })
    .click();
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('الإعدادات');

  // The sidebar must sit on the right in RTL.
  const sidebar = await window.getByRole('navigation').boundingBox();
  const viewportWidth = await window.evaluate(
    () => (globalThis as unknown as { innerWidth: number }).innerWidth,
  );
  expect(sidebar!.x).toBeGreaterThan(viewportWidth / 2);
  await window.screenshot({ path: `test-results/settings-ar-${process.platform}.png` });
  await app.close();

  app = await launch(dataDir);
  window = await visibleWindow(app);
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(window.locator('html')).toHaveAttribute('lang', 'ar');
  await window.getByRole('link', { name: /لوحة القيادة/ }).click();
  await expect(window.getByTestId('device-id')).toHaveText(deviceId!);
  await app.close();
});
