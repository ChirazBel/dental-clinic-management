/**
 * Child process used by restore-crash.test.ts (S17): applies a staged restore and kills itself
 * with SIGKILL right after the journal enters the requested state, as a power cut would.
 * Usage: node --import tsx restore-killer.ts <dataDir> <state> [fail]
 */
import { verifyInstallation } from '../backup/installation';
import { applyPendingRestore } from '../backup/restore-journal';
import { fakeOs } from './fake-os';
import { killSelf } from './kill-self';

const [dataDir, state, fail] = process.argv.slice(2) as [string, string, string | undefined];
await applyPendingRestore(dataDir, {
  verify: () =>
    fail === 'fail'
      ? Promise.resolve(false)
      : verifyInstallation(dataDir, { os: fakeOs(), allowInsecureDevKey: false }),
  afterStep: (s) => {
    if (s === state) killSelf(s);
  },
});
process.stdout.write('completed\n');
