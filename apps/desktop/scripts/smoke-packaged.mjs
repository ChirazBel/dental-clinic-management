#!/usr/bin/env node
/**
 * Launches the packaged (installed-style) application and verifies, without any test hooks
 * inside the app, that a production build actually works on this operating system:
 *
 *  - the encrypted SQLite native module loads from the packaged archive;
 *  - the database key is created and protected by the OS (DPAPI on Windows, Keychain on macOS);
 *  - the database file is created and is encrypted on disk;
 *  - the renderer loads from app://renderer/ and its first IPC call is served (preload +
 *    trusted-origin check), as recorded in the app's diagnostic log;
 *  - the native Argon2id module for this OS and CPU architecture loads from the packaged
 *    archive and passes its known-answer test with the production parameters;
 *  - Electron fuses (including grantFileProtocolExtraPrivileges=false) do not prevent startup.
 *
 * Evidence comes from files the application writes in normal operation (key file, database,
 * logs/diagnostics.log); the application contains no code that exists only for this test.
 *
 * On Linux (not a supported clinic platform, no OS keyring on CI) the expected outcome is
 * the opposite: the packaged app must refuse to start and must not create a key.
 *
 * Safety: the script refuses to run if the production data directory exists and is not empty, so it
 * can never touch a real installation's data. It deletes only the directory it created.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const APP_NAME = 'Dental Clinic Manager';
const appDir = join(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'));
const releaseDir = join(appDir, 'release', version);

function fail(message) {
  console.error(`SMOKE TEST FAILED: ${message}`);
  process.exit(1);
}

function findExecutable() {
  if (process.platform === 'win32') return join(releaseDir, 'win-unpacked', `${APP_NAME}.exe`);
  if (process.platform === 'darwin') {
    const dir = process.arch === 'arm64' ? 'mac-arm64' : 'mac';
    return join(releaseDir, dir, `${APP_NAME}.app`, 'Contents', 'MacOS', APP_NAME);
  }
  const dir = join(releaseDir, 'linux-unpacked');
  const candidate = readdirSync(dir).find(
    (f) =>
      !f.includes('.') &&
      !f.startsWith('chrome') &&
      statSync(join(dir, f)).isFile() &&
      (statSync(join(dir, f)).mode & 0o111) !== 0,
  );
  return candidate ? join(dir, candidate) : '';
}

function productionDataDir() {
  if (process.platform === 'win32')
    return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), APP_NAME);
  if (process.platform === 'darwin')
    return join(homedir(), 'Library', 'Application Support', APP_NAME);
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), APP_NAME);
}

const executable = findExecutable();
if (!executable || !existsSync(executable))
  fail(`packaged executable not found under ${releaseDir}`);
const dataDir = productionDataDir();
// Chromium creates the default profile directory (empty) even in development runs; anything
// inside it may be a real installation.
if (existsSync(dataDir) && readdirSync(dataDir).length > 0)
  fail(`refusing to run: ${dataDir} is not empty (it may hold real data)`);

const expectRefusal = process.platform === 'linux';
const args = process.platform === 'linux' ? ['--no-sandbox'] : [];
console.log(`Launching ${executable}`);
// Development switches that a packaged build must ignore. If it honoured them, the key file
// would appear in the decoy directory or be stored unprotected.
const decoyDir = join(tmpdir(), `dcm-smoke-decoy-${process.pid}`);
const child = spawn(executable, args, {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    DCM_DATA_DIR: decoyDir,
    DCM_INSECURE_DEV_KEYSTORE: '1',
    ELECTRON_RENDERER_URL: 'http://localhost:1/',
  },
});
let output = '';
child.stdout.on('data', (d) => (output += d));
child.stderr.on('data', (d) => (output += d));
let exitCode = null;
child.on('exit', (code) => (exitCode = code ?? -1));

/** Lifecycle events from the diagnostic log the app keeps in its data directory. */
function diagnosticEvents() {
  try {
    return readFileSync(join(dataDir, 'logs', 'diagnostics.log'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}
const hasEvent = (name) => diagnosticEvents().some((e) => e.event === name);

const deadline = Date.now() + 90_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  if (expectRefusal) {
    while (exitCode === null && Date.now() < deadline && !hasEvent('startup_failed'))
      await sleep(500);
    if (hasEvent('renderer_ready')) fail('the app started without OS key protection');
    if (existsSync(join(dataDir, 'keystore.json')))
      fail('a key file was created without OS protection');
    const failure = diagnosticEvents().find((e) => e.event === 'startup_failed');
    if (failure?.code !== 'os_protection_unavailable')
      fail(`expected os_protection_unavailable, got ${JSON.stringify(failure)}:\n${output}`);
    console.log('OK: packaged build refuses to run without OS key protection.');
  } else {
    while (!hasEvent('renderer_ready')) {
      if (exitCode !== null) fail(`app exited with code ${exitCode}:\n${output}`);
      if (Date.now() > deadline) fail(`renderer did not connect within 90 s:\n${output}`);
      await sleep(500);
    }
    if (existsSync(decoyDir)) fail('packaged build honoured DCM_DATA_DIR');
    const keyFile = JSON.parse(readFileSync(join(dataDir, 'keystore.json'), 'utf8'));
    if (keyFile.protection !== 'os') fail(`key protection is ${keyFile.protection}, expected os`);
    const opened = diagnosticEvents().find((e) => e.event === 'database_opened');
    if (opened?.keyProtection !== 'os')
      fail(`unexpected database_opened: ${JSON.stringify(opened)}`);
    if (hasEvent('ipc_rejected')) fail('the app rejected its own renderer');
    const header = readFileSync(join(dataDir, 'clinic.db')).subarray(0, 16).toString('latin1');
    if (header.includes('SQLite format')) fail('database file is not encrypted');
    while (!hasEvent('password_hashing_ready') && !hasEvent('password_hashing_failed')) {
      if (Date.now() > deadline) fail('no password hashing self-test result within 90 s');
      await sleep(500);
    }
    const hashing = diagnosticEvents().find((e) => e.event.startsWith('password_hashing_'));
    const expectedPlatform = `${process.platform}-${process.arch}`;
    if (hashing.event !== 'password_hashing_ready' || hashing.platform !== expectedPlatform)
      fail(
        `Argon2id self-test: ${JSON.stringify(hashing)} (expected ready on ${expectedPlatform})`,
      );
    // Still running a few seconds later (no crash after startup).
    await sleep(3000);
    if (exitCode !== null) fail(`app exited after startup with code ${exitCode}`);
    console.log(
      `OK: packaged app started, OS-protected key, encrypted database, renderer connected, Argon2id known-answer test passed (${expectedPlatform}).`,
    );
  }
} finally {
  if (exitCode === null) child.kill();
  // Chromium helper processes can keep the pipes open; do not wait for them.
  child.stdout.destroy();
  child.stderr.destroy();
  await sleep(1500);
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(decoyDir, { recursive: true, force: true });
}
process.exit(0);
