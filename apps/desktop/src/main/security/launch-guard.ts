/**
 * Command-line policy of packaged builds (T2.33).
 *
 * Electron fuses block Node's options, but not Chromium's switches. A modified shortcut, login
 * item or launcher could add switches such as `--use-mock-keychain` (macOS: database key wrapped
 * with a published key), `--password-store=kwallet6` (Linux: same, through the fixed-key
 * fallback) or `--remote-debugging-port` (any local process drives the clinic window over
 * CDP). The packaged application needs no command-line input at all, so it accepts none:
 *
 *  1. Allowlist of raw arguments. A normal launch has no argument after the executable. The
 *     only other accepted form is exactly one internal argument, {@link KEY_CHECK_FLAG}, whose
 *     value must be a temporary profile created by the application itself (T2.32). Anything
 *     else, whatever its prefix (`--`, `-`, or `/` on Windows) and including `--updated` from
 *     an NSIS update and positional file paths, is refused. See docs/SECURITY_REVIEW.md §4d for
 *     the launch paths checked (Explorer/Start-menu shortcuts, NSIS "run after install",
 *     LaunchServices, app.relaunch).
 *  2. Denylist of Chromium switches, checked on Chromium's own parsed command line: a second
 *     layer for switches that reach it by any other route (parsing differences).
 *
 * The check runs as the first statement of the main process, before the single-instance lock,
 * any key access or any window, and before Electron starts the remote-debugging handler (which
 * happens after the main script has run, in PreMainMessageLoopRun). A refused launch logs a
 * code, shows a native error and exits immediately.
 *
 * Development and test builds (not packaged) are not restricted: Playwright and electron-vite
 * pass their own switches, and those builds never use the production data directory.
 */
import { realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';

/** The only internal argument: the first-run key verification process (T2.32). */
export const KEY_CHECK_FLAG = '--dcm-first-run-key-check';
/** Prefix of the temporary profile directory created for that process under tmpdir. */
export const KEY_CHECK_PROFILE_PREFIX = 'dcm-key-check-';

/**
 * Chromium switches refused on Chromium's parsed command line of a packaged build. Electron
 * itself adds `allow-file-access-from-files` (it only affects file:// pages, which this app
 * never loads), so that switch is deliberately absent.
 */
export const FORBIDDEN_SWITCHES = [
  // Remote control of the clinic window and of Node.
  'remote-debugging-port',
  'remote-debugging-pipe',
  'remote-debugging-address',
  'remote-allow-origins',
  'auto-open-devtools-for-tabs',
  'inspect',
  'inspect-brk',
  'inspect-port',
  'js-flags',
  // Key store selection (published-key fallbacks).
  'use-mock-keychain',
  'password-store',
  'enable-features',
  'disable-features',
  'force-fieldtrials',
  // Data location and network interception.
  'user-data-dir',
  'proxy-server',
  'proxy-pac-url',
  'proxy-bypass-list',
  'host-rules',
  'host-resolver-rules',
  'ignore-certificate-errors',
  'ignore-certificate-errors-spki-list',
  // Isolation and sandbox.
  'disable-web-security',
  'disable-site-isolation-trials',
  'no-sandbox',
  'disable-gpu-sandbox',
  'single-process',
  'in-process-gpu',
  'load-extension',
  'renderer-cmd-prefix',
  'utility-cmd-prefix',
  'gpu-launcher',
] as const;
export type ForbiddenSwitch = (typeof FORBIDDEN_SWITCHES)[number];

export type LaunchRejection =
  /** An argument other than the internal one, or more than one argument. */
  | 'unexpected_argument'
  /** The internal argument with a value that is not a profile made by the application. */
  | 'invalid_key_check_argument'
  /** A denylisted switch on Chromium's parsed command line. */
  | 'forbidden_switch';

export type LaunchDecision =
  | { allowed: true; mode: 'normal' }
  /** `profile` is null only in development builds, where the process then exits with 1. */
  | { allowed: true; mode: 'key_check'; profile: string | null }
  | { allowed: false; reason: LaunchRejection; forbiddenSwitch?: ForbiddenSwitch };

/** Exit code of a refused launch (distinct from the key check's codes 0, 1, 10 and 11). */
export const LAUNCH_REFUSED_EXIT_CODE = 3;

/**
 * The temporary profile named by the internal argument, if it is a directory directly under the
 * (real) temporary directory with the application's prefix; null otherwise.
 */
export function keyCheckProfile(value: string, tempDir: string = tmpdir()): string | null {
  if (value === '') return null;
  try {
    const parent = realpathSync(tempDir);
    const real = realpathSync(value);
    const ok =
      dirname(real) === parent &&
      basename(real).startsWith(KEY_CHECK_PROFILE_PREFIX) &&
      statSync(real).isDirectory();
    return ok ? real : null;
  } catch {
    return null;
  }
}

function keyCheckValue(argument: string): string | null {
  const prefix = `${KEY_CHECK_FLAG}=`;
  return argument.startsWith(prefix) ? argument.slice(prefix.length) : null;
}

/** Applies the launch policy. Pure apart from resolving the key-check profile path. */
export function decideLaunch(input: {
  /** process.argv: the executable first. */
  argv: readonly string[];
  isPackaged: boolean;
  /** Chromium's parsed command line (app.commandLine.hasSwitch). */
  hasSwitch: (name: string) => boolean;
  tempDir?: string;
}): LaunchDecision {
  if (!input.isPackaged) {
    // Development builds: argv[1] is the application path and tools add their own switches.
    const flag = input.argv.find((a) => a === KEY_CHECK_FLAG || keyCheckValue(a) !== null);
    if (flag === undefined) return { allowed: true, mode: 'normal' };
    const value = keyCheckValue(flag);
    return {
      allowed: true,
      mode: 'key_check',
      profile: value === null ? null : keyCheckProfile(value, input.tempDir),
    };
  }

  const args = input.argv.slice(1);
  let decision: LaunchDecision;
  if (args.length === 0) {
    decision = { allowed: true, mode: 'normal' };
  } else if (args.length === 1 && keyCheckValue(args[0]!) !== null) {
    const profile = keyCheckProfile(keyCheckValue(args[0]!)!, input.tempDir);
    if (!profile) return { allowed: false, reason: 'invalid_key_check_argument' };
    decision = { allowed: true, mode: 'key_check', profile };
  } else {
    return { allowed: false, reason: 'unexpected_argument' };
  }

  const forbidden = FORBIDDEN_SWITCHES.find((name) => input.hasSwitch(name));
  if (forbidden) return { allowed: false, reason: 'forbidden_switch', forbiddenSwitch: forbidden };
  return decision;
}

/**
 * Diagnostic code of a refusal: the reason, or `forbidden:<switch>` for a denylisted switch
 * (a name from the constant list above, never a value; at most 48 characters).
 */
export function launchRejectionCode(decision: Extract<LaunchDecision, { allowed: false }>): string {
  return decision.forbiddenSwitch ? `forbidden:${decision.forbiddenSwitch}` : decision.reason;
}

/** Shown before the application exits (French, Arabic and English, like other startup errors). */
export const LAUNCH_REFUSED_TITLE = 'Lancement refusé / تم رفض التشغيل / Launch refused';
export const LAUNCH_REFUSED_MESSAGE = [
  "L'application a été lancée avec des paramètres non autorisés et ne démarrera pas. " +
    "Lancez-la depuis le menu Démarrer ou le dossier Applications. Si un raccourci l'a lancée, " +
    'faites-le vérifier par votre support informatique.',
  'تم تشغيل التطبيق بمعطيات غير مسموح بها ولن يبدأ. شغّله من قائمة ابدأ أو من مجلد التطبيقات. ' +
    'إذا تم تشغيله من اختصار، فاطلب من الدعم المعلوماتي التحقق منه.',
  'The application was started with arguments it does not accept and will not start. ' +
    'Start it from the Start menu or the Applications folder. If a shortcut started it, ' +
    'have your IT support check that shortcut.',
].join('\n\n');
