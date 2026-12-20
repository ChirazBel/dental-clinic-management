import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';

// Launch the app directory (not the bundle) so Electron reads package.json for name and version.
const appDir = join(import.meta.dirname, '..');

/**
 * Launches the built application against an isolated, empty data directory.
 * Linux CI machines have no OS keyring, so the explicit development keystore is enabled;
 * the database is still encrypted.
 */
async function launch(dataDir: string): Promise<ElectronApplication> {
  return electron.launch({
    args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), appDir],
    env: {
      ...process.env,
      DCM_DATA_DIR: dataDir,
      DCM_INSECURE_DEV_KEYSTORE: process.platform === 'linux' ? '1' : '0',
      ELECTRON_RENDERER_URL: '',
    },
  });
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
  const window = await app.firstWindow();
  await expect(window.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(window.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Tableau de bord');
  await expect(window.getByTestId('system-status')).toContainText('Opérationnelle');
  await expect(window.getByTestId('system-status')).toContainText('0001_foundation');
  const { version } = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')) as {
    version: string;
  };
  await expect(window.getByTestId('app-version')).toHaveText(version);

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

  await window.screenshot({ path: 'test-results/dashboard-fr.png' });
  await app.close();
});

test('switches to Arabic RTL live and remembers it after a restart', async () => {
  let app = await launch(dataDir);
  let window = await app.firstWindow();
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
  await window.screenshot({ path: 'test-results/settings-ar.png' });
  await app.close();

  app = await launch(dataDir);
  window = await app.firstWindow();
  await expect(window.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(window.locator('html')).toHaveAttribute('lang', 'ar');
  await window.getByRole('link', { name: /لوحة القيادة/ }).click();
  await expect(window.getByTestId('device-id')).toHaveText(deviceId!);
  await window.screenshot({ path: 'test-results/dashboard-ar.png' });
  await app.close();
});
