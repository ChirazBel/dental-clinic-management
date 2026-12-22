#!/usr/bin/env node
/**
 * T2.33: launches the packaged application with hostile command lines and checks, from files
 * the application writes in normal operation, that every such launch is refused before any key
 * or database is created and without ever opening a remote-debugging port. It also checks that
 * the ordinary operating-system launch paths still start the application:
 *
 *  - Windows: a shortcut (.lnk) opened through the shell, as Explorer and the Start menu do,
 *    without arguments (starts) and with `--remote-debugging-port` (refused);
 *  - macOS: LaunchServices (`open -n -a`), as Finder and the Dock do, without arguments
 *    (starts) and with `--args --use-mock-keychain` (refused);
 *  - Linux (not a supported clinic platform): direct launches. With DCM_SMOKE_KEYRING=unlocked
 *    (an unlocked GNOME keyring on a D-Bus session), the application starts with a real key;
 *    with DCM_SMOKE_KEYRING=locked (GNOME, keyring not unlocked: Chromium falls back to its
 *    published "peanuts" key while reporting gnome_libsecret) it refuses to create a key.
 *
 * A refused launch shows a native error box (Windows, macOS) and waits for it to be closed; the
 * script kills it once the refusal is in the diagnostic log. On Linux the message goes to stderr
 * and the process exits with code 3.
 *
 * Safety: like smoke-packaged.mjs, refuses to run if the production data directory is not empty
 * and deletes only what the application created during the run.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { connect } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const APP_NAME = 'Dental Clinic Manager';
const PORT = 9333;
const appDir = join(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'));
const releaseDir = join(appDir, 'release', version);
const keyring = process.env.DCM_SMOKE_KEYRING ?? '';
const platform = process.platform;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

let currentCase = '';
function fail(message) {
  console.error(`LAUNCH GUARD TEST FAILED [${currentCase}]: ${message}`);
  console.error(
    `Diagnostic events:\n${events()
      .map((e) => JSON.stringify(e))
      .join('\n')}`,
  );
  console.error(`Data directory: ${listing().join(', ') || '(absent)'}`);
  cleanup();
  process.exit(1);
}

function findBundle() {
  if (platform === 'darwin') {
    const dir = process.arch === 'arm64' ? 'mac-arm64' : 'mac';
    return join(releaseDir, dir, `${APP_NAME}.app`);
  }
  return '';
}

function findExecutable() {
  if (platform === 'win32') return join(releaseDir, 'win-unpacked', `${APP_NAME}.exe`);
  if (platform === 'darwin') return join(findBundle(), 'Contents', 'MacOS', APP_NAME);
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
  if (platform === 'win32')
    return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), APP_NAME);
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', APP_NAME);
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), APP_NAME);
}

const executable = findExecutable();
if (!executable || !existsSync(executable)) {
  console.error(`packaged executable not found under ${releaseDir}`);
  process.exit(1);
}
const dataDir = productionDataDir();
if (existsSync(dataDir) && readdirSync(dataDir).length > 0) {
  console.error(`refusing to run: ${dataDir} is not empty (it may hold real data)`);
  process.exit(1);
}

function events() {
  try {
    return readFileSync(join(dataDir, 'logs', 'diagnostics.log'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}
function listing() {
  try {
    return readdirSync(dataDir);
  } catch {
    return [];
  }
}

/** Polls the remote-debugging port for the whole case; `opened` turns true on any connection. */
function watchPort() {
  const state = { opened: false, stopped: false };
  void (async () => {
    while (!state.stopped) {
      await new Promise((resolve) => {
        const socket = connect({ port: PORT, host: '127.0.0.1' });
        socket.once('connect', () => {
          state.opened = true;
          socket.destroy();
          resolve();
        });
        socket.once('error', resolve);
      });
      await sleep(100);
    }
  })();
  return state;
}

/** Kills every process of the application (also those started by the shell or LaunchServices). */
function killAll() {
  try {
    if (platform === 'win32')
      execFileSync('taskkill', ['/F', '/T', '/IM', `${APP_NAME}.exe`], { stdio: 'ignore' });
    // The full path of the main executable (macOS truncates process names to 16 characters);
    // helper processes end with it.
    else execFileSync('pkill', ['-9', '-f', executable], { stdio: 'ignore' });
  } catch {
    // Nothing left to kill.
  }
}

let child = null;
let exitCode = null;
function startDirect(args) {
  exitCode = null;
  child = spawn(executable, args, { stdio: 'ignore' });
  child.on('exit', (code) => (exitCode = code ?? -1));
}
function startThroughOs(args) {
  exitCode = null;
  child = null;
  if (platform === 'win32') {
    // A shortcut like the ones the NSIS installer creates, opened through ShellExecute.
    const dir = mkdtempSync(join(tmpdir(), 'dcm-lnk-'));
    const lnk = join(dir, `${APP_NAME}.lnk`);
    const quote = (s) => s.replaceAll("'", "''");
    execFileSync('powershell', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${quote(lnk)}');` +
        `$s.TargetPath='${quote(executable)}';$s.Arguments='${quote(args.join(' '))}';` +
        `$s.WorkingDirectory='${quote(join(executable, '..'))}';$s.Save()`,
    ]);
    // Opened through ShellExecute, like a double-click in Explorer or the Start menu.
    execFileSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath '${quote(lnk)}'`],
      { stdio: 'ignore' },
    );
    return dir;
  }
  if (platform === 'darwin') {
    const extra = args.length > 0 ? ['--args', ...args] : [];
    execFileSync('open', ['-n', '-a', findBundle(), ...extra], { stdio: 'ignore' });
    return null;
  }
  throw new Error('no OS launcher on this platform');
}

async function waitFor(predicate, what, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) fail(`no ${what} within ${timeoutMs / 1000} s`);
    await sleep(250);
  }
}

const FORBIDDEN_FILES = ['keystore.json', 'clinic.db', 'clinic.db.firstrun', 'Local State'];

function cleanup() {
  killAll();
  if (child && exitCode === null) child.kill('SIGKILL');
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
}

/** One hostile launch: refused with `expected`, nothing created, port never open. */
async function expectRefused(name, args, expected, how = 'direct') {
  currentCase = name;
  cleanup();
  await sleep(1000);
  const port = watchPort();
  await sleep(300);
  if (port.opened) fail(`port ${PORT} is already in use before the launch`);
  const lnkDir = how === 'os' ? startThroughOs(args) : (startDirect(args), null);
  await waitFor(
    () => events().some((e) => e.event === 'launch_rejected') || exitCode !== null,
    'launch_rejected event',
    60_000,
  );
  // Leave time for anything that would happen after a refusal that did not stop the process.
  await sleep(3000);
  port.stopped = true;
  const rejected = events().find((e) => e.event === 'launch_rejected');
  if (!rejected) fail(`the launch was not refused (exit code ${exitCode})`);
  if (rejected.code !== expected) fail(`refused with ${rejected.code}, expected ${expected}`);
  if (events().some((e) => e.event !== 'launch_rejected'))
    fail('the application went on after the refusal');
  for (const file of FORBIDDEN_FILES)
    if (existsSync(join(dataDir, file))) fail(`${file} exists after a refused launch`);
  if (listing().some((f) => f.startsWith('keystore'))) fail('a key file exists');
  if (port.opened) fail(`port ${PORT} was opened`);
  if (platform === 'linux' && how === 'direct' && exitCode !== 3)
    fail(`exit code ${exitCode}, expected 3`);
  const left = listing().filter((f) => f !== 'logs');
  console.log(
    `OK ${name}: refused (${rejected.code}), no key, no database, port ${PORT} never open` +
      (left.length ? `; also present: ${left.join(', ')}` : ''),
  );
  killAll();
  if (lnkDir) rmSync(lnkDir, { recursive: true, force: true });
}

/** A key file that any published Chromium key decrypts to a 64-hex key is not protected. */
function keyFileIsPubliclyReadable() {
  const file = JSON.parse(readFileSync(join(dataDir, 'keystore.json'), 'utf8'));
  if (file.protection !== 'os') return true;
  const blob = Buffer.from(file.data, 'base64').subarray(3);
  for (const password of ['peanuts', '', 'mock_password'])
    for (const iterations of [1, 1003]) {
      try {
        const key = pbkdf2Sync(password, 'saltysalt', iterations, 16, 'sha1');
        const d = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
        const text = Buffer.concat([d.update(blob), d.final()]).toString('latin1');
        if (/^[0-9a-f]{64}$/.test(text)) return true;
      } catch {
        // Not this key.
      }
    }
  return false;
}

/** An ordinary launch starts, verifies an OS-protected key and serves the window. */
async function expectStarts(name, how) {
  currentCase = name;
  cleanup();
  await sleep(1000);
  const port = watchPort();
  const lnkDir = how === 'os' ? startThroughOs([]) : (startDirect([]), null);
  await waitFor(
    () =>
      events().some((e) => e.event === 'renderer_ready') &&
      events().some((e) => e.event === 'first_run_key_verified'),
    'started application',
    150_000,
  );
  port.stopped = true;
  const names = events().map((e) => `${e.event}:${e.code ?? ''}`);
  if (names.some((n) => n.startsWith('launch_rejected'))) fail('an ordinary launch was refused');
  if (!names.includes('first_run_key_verified:fresh_process'))
    fail('the key was not verified from a new process');
  if (keyFileIsPubliclyReadable()) fail('the key file is readable with a published key');
  if (port.opened) fail(`port ${PORT} was opened by an ordinary launch`);
  console.log(`OK ${name}: started with an OS-protected key verified from a new process`);
  killAll();
  if (child && exitCode === null) child.kill('SIGKILL');
  await sleep(3000);
  if (lnkDir) rmSync(lnkDir, { recursive: true, force: true });
}

/** GNOME without an unlocked keyring: no key is written, the reason is a published key. */
async function expectWeakStoreRefused(name) {
  currentCase = name;
  cleanup();
  await sleep(1000);
  startDirect([]);
  await waitFor(
    () => events().some((e) => e.event === 'startup_failed') || exitCode !== null,
    'startup_failed event',
    90_000,
  );
  const reason = events().find((e) => e.event === 'os_protection_rejected')?.code;
  if (reason !== 'public_key' && reason !== 'weak_format')
    fail(`expected a published-key refusal, got ${reason}`);
  for (const file of ['keystore.json', 'clinic.db', 'clinic.db.firstrun'])
    if (existsSync(join(dataDir, file))) fail(`${file} exists`);
  console.log(`OK ${name}: refused (${reason}), no key, no database`);
  killAll();
}

const profileDir = mkdtempSync(join(tmpdir(), 'dcm-key-check-'));
const notAProfile = join(tmpdir(), `dcm-smoke-not-a-profile-${process.pid}`);
mkdirSync(notAProfile, { recursive: true });

try {
  console.log(
    `Launch guard test of ${executable} (${platform}${keyring ? `, keyring ${keyring}` : ''})`,
  );
  const hostile = [
    ['remote debugging port', [`--remote-debugging-port=${PORT}`], 'unexpected_argument'],
    ['remote debugging pipe', ['--remote-debugging-pipe'], 'unexpected_argument'],
    ['single-dash switch', [`-remote-debugging-port=${PORT}`], 'unexpected_argument'],
    ['mock keychain', ['--use-mock-keychain'], 'unexpected_argument'],
    ['basic password store', ['--password-store=basic'], 'unexpected_argument'],
    ['kwallet6 password store', ['--password-store=kwallet6'], 'unexpected_argument'],
    ['feature switch', ['--disable-features=UseKeychainKeyProvider'], 'unexpected_argument'],
    ['NSIS update flag', ['--updated'], 'unexpected_argument'],
    ['positional path', ['backup.dcmbackup'], 'unexpected_argument'],
    [
      'internal flag, foreign directory',
      [`--dcm-first-run-key-check=${notAProfile}`],
      'invalid_key_check_argument',
    ],
    [
      'internal flag plus a switch',
      [`--dcm-first-run-key-check=${profileDir}`, `--remote-debugging-port=${PORT}`],
      'unexpected_argument',
    ],
  ];
  if (platform === 'win32')
    hostile.push(['slash switch', [`/remote-debugging-port=${PORT}`], 'unexpected_argument']);
  for (const [name, args, expected] of hostile) await expectRefused(name, args, expected);

  if (platform === 'win32') {
    await expectRefused(
      'shortcut with a debugging switch',
      [`--remote-debugging-port=${PORT}`],
      'unexpected_argument',
      'os',
    );
    await expectStarts('shortcut without arguments', 'os');
  } else if (platform === 'darwin') {
    await expectRefused(
      'LaunchServices with --args',
      ['--use-mock-keychain'],
      'unexpected_argument',
      'os',
    );
    await expectStarts('LaunchServices without arguments', 'os');
  } else if (keyring === 'unlocked') {
    await expectStarts('GNOME, unlocked keyring', 'direct');
  } else if (keyring === 'locked') {
    await expectWeakStoreRefused('GNOME, keyring not unlocked');
  }
  console.log('Launch guard test passed.');
} finally {
  cleanup();
  rmSync(profileDir, { recursive: true, force: true });
  rmSync(notAProfile, { recursive: true, force: true });
}
