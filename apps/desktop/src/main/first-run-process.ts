/**
 * The separate process that verifies the first-run key (T2.32), and the code that starts it.
 *
 * The verification process is the application's own executable started with
 * {@link KEY_CHECK_FLAG}. It:
 * - takes no single-instance lock, opens no window and registers no IPC;
 * - uses a temporary Chromium profile, created and removed by the parent, that holds only a
 *   copy of the data directory's `Local State` file, so on Windows it can decrypt the key only if the DPAPI-wrapped
 *   safeStorage key is already persisted on disk (macOS: a fresh Keychain lookup);
 * - opens the pending database read-only in effect (nothing is created or rewritten) and
 *   reports the outcome as an exit code. It prints nothing; no key or path leaves it.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { App, SafeStorage } from 'electron';
import {
  checkPendingDatabase,
  KEY_CHECK_EXIT_CODES,
  keyCheckResultFromExitCode,
  type KeyCheckResult,
} from './first-run';
import { KEY_CHECK_FLAG, KEY_CHECK_PROFILE_PREFIX } from './security/launch-guard';

export { KEY_CHECK_FLAG };
/** Chromium's per-profile state file, which holds the Windows safeStorage key. */
const LOCAL_STATE = 'Local State';
/** One verification attempt never takes longer than this. */
const ATTEMPT_TIMEOUT_MS = 30_000;

const running = new Set<ChildProcess>();

/** Stops verification processes still running (the application is quitting). */
export function stopKeyChecks(): void {
  for (const child of running) child.kill();
  running.clear();
}

/**
 * Runs in the verification process, before `app` is ready. Exits with a result code.
 * `profile` is the temporary profile validated by the launch policy (security/launch-guard.ts);
 * a packaged build never gets here without a valid one.
 */
export function runKeyCheckProcess(input: {
  app: App;
  safeStorage: SafeStorage;
  dataDir: string;
  allowInsecureDevKey: boolean;
  profile: string | null;
}): void {
  const { app, profile } = input;
  if (!profile) {
    app.exit(1);
    return;
  }
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.disableHardwareAcceleration();
  app.dock?.hide();
  app
    .whenReady()
    .then(() =>
      checkPendingDatabase(input.dataDir, {
        os: input.safeStorage,
        allowInsecureDevKey: input.allowInsecureDevKey,
      }),
    )
    .then((result) => app.exit(result === 'failed' ? 1 : KEY_CHECK_EXIT_CODES[result]))
    .catch(() => app.exit(1));
}

/**
 * Starts the verification process and returns its outcome. The process inherits the
 * environment (so it resolves the same data directory) and receives only the temporary profile
 * created here, which holds a copy of `Local State` as it is on disk now; no key, no data path.
 */
export async function checkKeyInFreshProcess(
  app: App,
  dataDir: string,
  /** Diagnostics for an attempt that did not end with a result code (codes only). */
  report: (detail: string) => void = () => undefined,
): Promise<KeyCheckResult> {
  const profile = mkdtempSync(join(tmpdir(), KEY_CHECK_PROFILE_PREFIX));
  try {
    const localState = join(dataDir, LOCAL_STATE);
    if (existsSync(localState)) copyFileSync(localState, join(profile, LOCAL_STATE));
    // The only argument is the internal one (the launch policy refuses anything else in a
    // packaged build). No key-store switch is ever passed on (T2.33): the check reads the real
    // OS store, and a parent running with a store that is not real protection never gets
    // here, since its OS protection is refused before any key is written.
    const flag = `${KEY_CHECK_FLAG}=${profile}`;
    const args = app.isPackaged ? [flag] : [app.getAppPath(), flag];
    const env = { ...process.env };
    delete env['ELECTRON_RENDERER_URL'];
    return await new Promise<KeyCheckResult>((resolve) => {
      const child = spawn(process.execPath, args, { env, stdio: 'ignore', windowsHide: true });
      running.add(child);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, ATTEMPT_TIMEOUT_MS);
      child.once('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        running.delete(child);
        report(`spawn_${error.code ?? 'error'}`);
        resolve('failed');
      });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        running.delete(child);
        const result = keyCheckResultFromExitCode(code);
        if (result === 'failed') {
          report(timedOut ? 'timeout' : signal ? `signal_${signal}` : `exit_${code}`);
        }
        resolve(result);
      });
    });
  } finally {
    // Chromium helpers of the child may still hold files for a moment (Windows).
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(
      () => undefined,
    );
  }
}
