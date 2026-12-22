import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  decideLaunch,
  FORBIDDEN_SWITCHES,
  KEY_CHECK_FLAG,
  KEY_CHECK_PROFILE_PREFIX,
  keyCheckProfile,
  launchRejectionCode,
  LAUNCH_REFUSED_EXIT_CODE,
  LAUNCH_REFUSED_MESSAGE,
} from './launch-guard';
import { KEY_CHECK_EXIT_CODES } from '../first-run';

const EXE = '/Applications/Dental Clinic Manager.app/Contents/MacOS/Dental Clinic Manager';
const none = () => false;

describe('launch policy of packaged builds (T2.33)', () => {
  let temp: string;
  let profile: string;
  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), 'dcm-guard-test-'));
    profile = join(temp, `${KEY_CHECK_PROFILE_PREFIX}abc123`);
    mkdirSync(profile);
  });
  afterEach(() => rmSync(temp, { recursive: true, force: true }));

  const packaged = (args: string[], hasSwitch: (name: string) => boolean = none) =>
    decideLaunch({ argv: [EXE, ...args], isPackaged: true, hasSwitch, tempDir: temp });

  it('allows a launch without arguments (shortcut, Start menu, Dock, Finder, app.relaunch)', () => {
    expect(packaged([])).toEqual({ allowed: true, mode: 'normal' });
  });

  it('allows exactly the documented internal argument with a profile made by the app', () => {
    const decision = packaged([`${KEY_CHECK_FLAG}=${profile}`]);
    expect(decision).toMatchObject({ allowed: true, mode: 'key_check' });
    expect(decision.allowed && decision.mode === 'key_check' && decision.profile).toBeTruthy();
  });

  it.each([
    // Key-store switches (published-key fallbacks).
    ['--use-mock-keychain'],
    ['--password-store=basic'],
    ['--password-store=kwallet6'],
    ['--password-store=gnome-libsecret'],
    // Remote control.
    ['--remote-debugging-port=9333'],
    ['--remote-debugging-pipe'],
    ['--inspect=9229'],
    ['--enable-features=Foo', '--disable-features=UseKeychainKeyProvider'],
    // Other Chromium prefixes: a single dash everywhere, a slash on Windows.
    ['-remote-debugging-port=9333'],
    ['/remote-debugging-port=9333'],
    // After `--` Chromium stops parsing switches, but nothing is accepted there either.
    ['--', '--remote-debugging-port=9333'],
    // NSIS "run after update" (no auto-updater ships) and positional paths.
    ['--updated'],
    ['C:\\Users\\clinic\\backup.dcmbackup'],
    [''],
    // The internal flag in any other form or with company.
    [KEY_CHECK_FLAG],
    [KEY_CHECK_FLAG, `${KEY_CHECK_PROFILE_PREFIX}abc123`],
    ['--DCM-FIRST-RUN-KEY-CHECK=x'],
  ])('refuses %j', (...args: string[]) => {
    expect(packaged(args)).toEqual({ allowed: false, reason: 'unexpected_argument' });
  });

  it('refuses the internal argument together with any other argument', () => {
    expect(packaged([`${KEY_CHECK_FLAG}=${profile}`, '--remote-debugging-port=9333'])).toEqual({
      allowed: false,
      reason: 'unexpected_argument',
    });
    expect(packaged(['--use-mock-keychain', `${KEY_CHECK_FLAG}=${profile}`])).toEqual({
      allowed: false,
      reason: 'unexpected_argument',
    });
  });

  it('refuses the internal argument with a value that is not a profile made by the app', () => {
    const other = join(temp, 'not-ours');
    mkdirSync(other);
    const nested = join(profile, `${KEY_CHECK_PROFILE_PREFIX}nested`);
    mkdirSync(nested);
    const file = join(temp, `${KEY_CHECK_PROFILE_PREFIX}file`);
    writeFileSync(file, '');
    const link = join(temp, `${KEY_CHECK_PROFILE_PREFIX}link`);
    let links: string[] = [];
    try {
      symlinkSync(other, link, 'dir');
      links = [link];
    } catch {
      // Windows without the symlink privilege: the link case cannot be set up there.
    }
    for (const value of [
      '',
      other,
      nested,
      file,
      ...links,
      join(temp, `${KEY_CHECK_PROFILE_PREFIX}missing`),
      '/',
    ]) {
      expect(packaged([`${KEY_CHECK_FLAG}=${value}`])).toEqual({
        allowed: false,
        reason: 'invalid_key_check_argument',
      });
    }
  });

  it('refuses every denylisted switch found on Chromium’s parsed command line', () => {
    for (const name of FORBIDDEN_SWITCHES) {
      const decision = packaged([], (s) => s === name);
      expect(decision).toEqual({
        allowed: false,
        reason: 'forbidden_switch',
        forbiddenSwitch: name,
      });
      if (!decision.allowed)
        expect(launchRejectionCode(decision)).toMatch(/^[A-Za-z0-9_.:-]{1,48}$/);
    }
    // Even with the internal argument.
    expect(packaged([`${KEY_CHECK_FLAG}=${profile}`], (s) => s === 'use-mock-keychain')).toEqual({
      allowed: false,
      reason: 'forbidden_switch',
      forbiddenSwitch: 'use-mock-keychain',
    });
  });

  it('does not refuse the switch Electron adds to every launch', () => {
    // Observed with Electron 45.8.2: app.commandLine has allow-file-access-from-files.
    expect(packaged([], (s) => s === 'allow-file-access-from-files')).toEqual({
      allowed: true,
      mode: 'normal',
    });
    expect(FORBIDDEN_SWITCHES).not.toContain('allow-file-access-from-files');
  });

  it('covers the key-store and remote-debugging switches of the T2.33 reproduction', () => {
    for (const name of ['use-mock-keychain', 'password-store', 'remote-debugging-port'] as const) {
      expect(FORBIDDEN_SWITCHES).toContain(name);
    }
  });

  it('does not restrict development builds (Playwright and electron-vite add switches)', () => {
    const dev = (args: string[]) =>
      decideLaunch({
        argv: ['/repo/node_modules/electron/dist/electron', ...args],
        isPackaged: false,
        hasSwitch: () => true,
        tempDir: temp,
      });
    expect(dev(['/repo/apps/desktop', '--use-mock-keychain'])).toEqual({
      allowed: true,
      mode: 'normal',
    });
    expect(dev(['/repo/apps/desktop', `${KEY_CHECK_FLAG}=${profile}`])).toMatchObject({
      allowed: true,
      mode: 'key_check',
    });
    expect(dev(['/repo/apps/desktop', `${KEY_CHECK_FLAG}=/elsewhere`])).toEqual({
      allowed: true,
      mode: 'key_check',
      profile: null,
    });
  });

  it('resolves only directories directly under the temporary directory', () => {
    expect(keyCheckProfile(profile, temp)).not.toBeNull();
    expect(keyCheckProfile(join(profile, '..', basename(profile)), temp)).not.toBeNull();
    expect(keyCheckProfile(temp, temp)).toBeNull();
  });

  it('exits with a code the first-run check does not use, and explains itself in three languages', () => {
    expect(Object.values(KEY_CHECK_EXIT_CODES)).not.toContain(LAUNCH_REFUSED_EXIT_CODE);
    expect(LAUNCH_REFUSED_EXIT_CODE).not.toBe(1);
    expect(LAUNCH_REFUSED_MESSAGE).toMatch(/non autorisés/);
    expect(LAUNCH_REFUSED_MESSAGE).toMatch(/غير مسموح/);
    expect(LAUNCH_REFUSED_MESSAGE).toMatch(/does not accept/);
  });
});

describe('launch policy wiring in the main process (T2.33)', () => {
  it('decides the launch before the single-instance lock, any key access and any window', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(join(import.meta.dirname, '..', 'index.ts'), 'utf8');
    const guard = source.indexOf('const launch = decideLaunch(');
    const exit = source.indexOf('app.exit(LAUNCH_REFUSED_EXIT_CODE)');
    expect(guard).toBeGreaterThan(0);
    expect(exit).toBeGreaterThan(guard);
    for (const later of [
      'requestSingleInstanceLock()',
      'runKeyCheckProcess(',
      'runApplication();',
      'registerAppScheme();',
    ]) {
      expect(source.indexOf(later), later).toBeGreaterThan(exit);
    }
    // Top-level code before the decision only resolves the data directory.
    const before = source.slice(source.indexOf('const dataDir = resolveDataDir('), guard);
    expect(before).not.toMatch(
      /safeStorage\.|createMainWindow|loadOrCreateDatabaseKey|openDatabase/,
    );
  });
});
