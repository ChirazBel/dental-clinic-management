/**
 * Child process of first-run-crash.test.ts (T2.32): one first start of an installation, with
 * the Windows-like lazily persisted OS key of lazy-os.ts, optionally killed with SIGKILL at a
 * given stage, as a crash, a power cut or the user closing the application would.
 *
 * Usage: node --import tsx first-run-killer.ts <dataDir> <killStage|none> <persistAt|never> <timeoutMs>
 *  - killStage: before_key (key not yet written), during_check (key and pending database
 *    written, OS key not persisted), before_rename (key verified, clinic.db not yet created).
 *  - persistAt: the verification attempt at which the OS writes its key to disk.
 * Prints `completed <json>` or `failed <code>`.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  FirstRunError,
  keyCheckResultFromExitCode,
  prepareFirstRun,
  type KeyCheckResult,
} from '../first-run';
import { killSelf } from './kill-self';
import { lazyPersistingOs } from './lazy-os';

const [dataDir, stage, persistAt, timeout] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
];
const lazy = lazyPersistingOs(join(dataDir, 'Local State'));
const os = {
  ...lazy,
  encryptStringAsync: (plain: string) => {
    if (stage === 'before_key') killSelf(stage);
    return lazy.encryptStringAsync(plain);
  },
};
const checker = join(import.meta.dirname, 'first-run-checker.ts');

function freshProcess(): Promise<KeyCheckResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', checker, dataDir, 'pending'], {
      stdio: 'ignore',
    });
    child.once('exit', (code) => resolve(keyCheckResultFromExitCode(code)));
  });
}

let attempts = 0;
const results: KeyCheckResult[] = [];
try {
  const result = await prepareFirstRun({
    dataDir,
    access: { os, allowInsecureDevKey: false },
    timeoutMs: Number(timeout),
    retryIntervalMs: 100,
    checkInFreshProcess: async () => {
      attempts += 1;
      // Setup must never see a database before its key is verified.
      if (existsSync(join(dataDir, 'clinic.db'))) {
        process.stdout.write('premature_database\n');
        process.exit(3);
      }
      if (stage === 'during_check') killSelf(stage);
      if (String(attempts) === persistAt) lazy.persist();
      const outcome = await freshProcess();
      results.push(outcome);
      if (outcome === 'ok' && stage === 'before_rename') killSelf(stage);
      return outcome;
    },
  });
  process.stdout.write(`completed ${JSON.stringify({ ...result, attempts, results })}\n`);
} catch (error) {
  if (!(error instanceof FirstRunError)) throw error;
  process.stdout.write(`failed ${error.code} ${JSON.stringify({ attempts, results })}\n`);
}
