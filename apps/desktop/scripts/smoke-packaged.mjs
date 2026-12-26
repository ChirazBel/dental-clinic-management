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
 *  - the backup worker thread and the database module inside it load from the packaged archive;
 *  - Electron fuses (including grantFileProtocolExtraPrivileges=false) do not prevent startup;
 *  - a first start killed before its key is verified (on Windows, before Chromium has written
 *    the key into `Local State`) leaves no clinic.db; the next start completes the first start
 *    and only then creates the database (T2.32), with the key already on disk;
 *  - after the app is killed (unclean shutdown), the next start runs a full integrity check;
 *  - with a damaged database file, the app opens its recovery screen instead of crashing
 *    (the renderer connects in recovery mode).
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
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const APP_NAME = 'Dental Clinic Manager';
const appDir = join(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'));
const releaseDir = join(appDir, 'release', version);

function fail(message) {
  console.error(`SMOKE TEST FAILED: ${message}`);
  // The diagnostic log holds event names and codes only (no data), safe to print.
  console.error(
    `Diagnostic events:\n${diagnosticEvents()
      .map((e) => JSON.stringify(e))
      .join('\n')}`,
  );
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
// No arguments: a packaged build refuses any (T2.33). On Ubuntu 24.04 CI the Chromium sandbox
// needs unprivileged user namespaces, which the workflow enables instead of `--no-sandbox`.
const args = [];
console.log(`Launching ${executable}`);
// Development switches that a packaged build must ignore. If it honoured them, the key file
// would appear in the decoy directory or be stored unprotected.
const decoyDir = join(tmpdir(), `dcm-smoke-decoy-${process.pid}`);
let child;
let output = '';
let exitCode = null;
let launchedAt = 0;
function start() {
  launchedAt = Date.now();
  output = '';
  exitCode = null;
  child = spawn(executable, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      DCM_DATA_DIR: decoyDir,
      DCM_INSECURE_DEV_KEYSTORE: '1',
      ELECTRON_RENDERER_URL: 'http://localhost:1/',
    },
  });
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  child.on('exit', (code) => (exitCode = code ?? -1));
}
/** Kills the app without letting it shut down (no will-quit: an unclean shutdown). */
async function kill() {
  if (exitCode === null) {
    const exited = new Promise((r) => child.once('exit', r));
    child.kill('SIGKILL');
    await exited;
  }
  child.stdout.destroy();
  child.stderr.destroy();
  // Let Chromium helper processes go and the database files be released (Windows).
  await sleep(3000);
}
start();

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

let deadline = Date.now() + 90_000;
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
/** Waits for a diagnostic event logged after the first `skip` events (with its `index`). */
async function waitForEvent(name, skip) {
  for (;;) {
    const events = diagnosticEvents();
    const index = events.findIndex((e, i) => i >= skip && e.event === name);
    if (index >= 0) return { ...events[index], index };
    if (exitCode !== null) fail(`app exited with code ${exitCode} before ${name}:\n${output}`);
    if (Date.now() > deadline) fail(`no ${name} in time:\n${output}`);
    await sleep(500);
  }
}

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
    // 1. First start killed during key verification. Windows: once a verification attempt has
    //    failed, i.e. the key file exists but Chromium has not yet written its key to disk
    //    (the T2.32 scenario). macOS (Keychain writes at once): as soon as the key file exists.
    if (process.platform === 'win32') await waitForEvent('first_run_check_failed', 0);
    else {
      await waitForEvent('first_run_started', 0);
      while (!existsSync(join(dataDir, 'keystore.json')) && !hasEvent('first_run_key_verified')) {
        if (Date.now() > deadline) fail('no key file within 90 s');
        await sleep(50);
      }
    }
    const localStateFile = join(dataDir, 'Local State');
    const keyOnDisk = () => {
      try {
        return readFileSync(localStateFile, 'utf8').includes('"encrypted_key"');
      } catch {
        return false;
      }
    };
    await kill();
    const persistedAtKill = keyOnDisk();
    const keyFileAtKill = existsSync(join(dataDir, 'keystore.json'));
    if (existsSync(join(dataDir, 'clinic.db')) && !hasEvent('first_run_key_verified'))
      fail('clinic.db exists although its key was never verified');
    console.log(
      `OK: first start killed during key verification; clinic.db ${existsSync(join(dataDir, 'clinic.db')) ? 'created after verification' : 'not created'}` +
        `; key file at kill: ${keyFileAtKill}` +
        (process.platform === 'win32' ? `; key in Local State at kill: ${persistedAtKill}` : '') +
        '.',
    );

    // 2. Next start: the first start completes, then setup (renderer connected to normal mode).
    const firstSkip = diagnosticEvents().length;
    deadline = Date.now() + 180_000;
    start();
    const verified = await waitForEvent('first_run_key_verified', firstSkip);
    const verifiedAfter = Date.now() - launchedAt;
    if (verified.code !== 'fresh_process') fail(`key verified by ${verified.code}`);
    // Windows: the gate held until Chromium had written the key to disk.
    if (process.platform === 'win32' && !keyOnDisk())
      fail('the key was reported verified before Local State held it');
    const setAside = diagnosticEvents()
      .slice(firstSkip)
      .some((e) => e.event === 'first_run_key_set_aside');
    if (process.platform === 'win32' && keyFileAtKill && !persistedAtKill && !setAside)
      fail('the unreadable key of the killed first start was not replaced');
    if (process.platform === 'win32' && !(keyFileAtKill && !persistedAtKill))
      fail('the Windows first start was not killed between key creation and persistence');
    if (hasEvent('first_run_failed')) fail('the first start failed');
    const opened = await waitForEvent('database_opened', firstSkip);
    await waitForEvent('renderer_ready', opened.index + 1);
    console.log(
      `OK: next start verified the key from a new process ${verifiedAfter} ms after launch` +
        ` (unreadable key set aside: ${setAside}), then created the database.`,
    );
    if (existsSync(decoyDir)) fail('packaged build honoured DCM_DATA_DIR');
    const keyFile = JSON.parse(readFileSync(join(dataDir, 'keystore.json'), 'utf8'));
    if (keyFile.protection !== 'os') fail(`key protection is ${keyFile.protection}, expected os`);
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
    while (!hasEvent('backup_worker_ready') && !hasEvent('backup_worker_failed')) {
      if (Date.now() > deadline) fail('no backup worker self-test result in time');
      await sleep(500);
    }
    if (hasEvent('backup_worker_failed')) fail('the backup worker does not run in this build');
    // Still running a few seconds later (no crash after startup).
    await sleep(3000);
    if (exitCode !== null) fail(`app exited after startup with code ${exitCode}`);
    console.log(
      `OK: packaged app started, OS-protected key, encrypted database, renderer connected, backup worker ready, Argon2id known-answer test passed (${expectedPlatform}).`,
    );

    // Clean restart (POSIX: SIGTERM makes Chromium shut down normally; Windows has no graceful
    // signal, so this step runs on macOS only): the second start must open the same key.
    if (process.platform !== 'win32') {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      await exited;
      await sleep(3000);
      const before = diagnosticEvents().length;
      deadline = Date.now() + 90_000;
      start();
      const check = await waitForEvent('integrity_checked', before);
      if (check.code !== 'quick') fail(`after a clean shutdown the check was ${check.code}`);
      await waitForEvent('renderer_ready', before);
      console.log('OK: clean restart opened the existing key and database (quick check).');
    }

    // No waiting for Windows' `Local State` any more: the first start already proved the key is
    // on disk (T2.32). The next kill is right after startup.
    // Unclean shutdown: the next start must run a full integrity check, then start normally.
    await kill();
    let skip = diagnosticEvents().length;
    deadline = Date.now() + 90_000;
    start();
    const integrity = await waitForEvent('integrity_checked', skip);
    if (integrity.code !== 'full')
      fail(`after an unclean shutdown the integrity check was ${JSON.stringify(integrity)}`);
    await waitForEvent('renderer_ready', skip);
    console.log('OK: unclean shutdown detected, full integrity check passed.');

    // Damaged database (synthetic, empty clinic): the recovery screen, not a crash.
    await kill();
    const fd = openSync(join(dataDir, 'clinic.db'), 'r+');
    writeSync(fd, Buffer.alloc(8192, 0x5a), 0, 8192, 0);
    closeSync(fd);
    skip = diagnosticEvents().length;
    deadline = Date.now() + 90_000;
    start();
    const recovery = await waitForEvent('recovery_mode_entered', skip);
    if (!['database_unreadable', 'integrity_failed'].includes(recovery.code))
      fail(`unexpected recovery reason ${JSON.stringify(recovery)}`);
    await waitForEvent('renderer_ready', skip);
    if (
      diagnosticEvents()
        .slice(skip)
        .some((e) => e.event === 'ipc_rejected')
    )
      fail('the app rejected its own renderer in recovery mode');
    await sleep(3000);
    if (exitCode !== null) fail(`app exited in recovery mode with code ${exitCode}`);
    // The damaged file is never deleted or replaced by recovery mode itself.
    if (!existsSync(join(dataDir, 'clinic.db'))) fail('recovery mode removed the database file');
    console.log(`OK: damaged database opens the recovery screen (${recovery.code}).`);
  }
} finally {
  // Chromium helper processes can keep the pipes open; do not wait for them.
  await kill();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(decoyDir, { recursive: true, force: true });
}
process.exit(0);
