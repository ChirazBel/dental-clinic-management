/**
 * The "fresh process" of the first-run tests: like the application's key check process, it
 * starts with only what is on disk (the lazily persisted OS master key) and exits with a code.
 * Usage: node --import tsx first-run-checker.ts <dataDir> pending|installed
 */
import { join } from 'node:path';
import { verifyInstallation } from '../backup/installation';
import { checkPendingDatabase, KEY_CHECK_EXIT_CODES } from '../first-run';
import { lazyPersistingOs } from './lazy-os';

const [dataDir, what] = process.argv.slice(2) as [string, 'pending' | 'installed'];
const access = { os: lazyPersistingOs(join(dataDir, 'Local State')), allowInsecureDevKey: false };
if (what === 'installed') {
  process.exit((await verifyInstallation(dataDir, access)) ? 0 : 11);
}
const result = await checkPendingDatabase(dataDir, access);
process.exit(result === 'failed' ? 1 : KEY_CHECK_EXIT_CODES[result]);
