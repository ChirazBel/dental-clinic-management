/**
 * `npm run demo`: opens the development build on an invented clinic, made on first use.
 *
 *   npm run demo            open the clinic
 *   npm run demo -- --new   make it again, around today; what was changed in it is lost
 *   npm run demo -- --no-open   only make it
 *
 * The clinic lives in `.demo` at the root of the repository (ignored by git), away from the data
 * of `npm run dev` and of an installed application. Invented data only: its key is not protected.
 */
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { clinicDateKey } from '@dcm/i18n';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from '../src/main/test-fixtures/demo-clinic';
import { prepareDemo } from '../src/main/test-fixtures/demo-installation';

const say = (text: string) => process.stdout.write(`${text}\n`);
const options = process.argv.slice(2);
const unknown = options.filter((option) => !['--new', '--no-open'].includes(option));
if (unknown.length > 0) {
  console.error(`Unknown option: ${unknown.join(' ')}`);
  process.exit(1);
}
const dir = resolve(import.meta.dirname, '../../../.demo');
say('Preparing the invented clinic…');
const demo = await prepareDemo(dir, { fresh: options.includes('--new') });
say(`
Invented clinic in ${dir}
  Users:          ${DEMO_ACCOUNTS.map((a) => `${a.username} (${a.roles.join(', ')})`).join('; ')}
  Password:       ${DEMO_PASSWORD}
  Recovery code:  ${demo.recoveryCode}
Never enter real patients here: the key of this database is not protected.`);
if (demo.day !== clinicDateKey(Date.now())) {
  say(`Its appointments are around ${demo.day}. To make it again: npm run demo -- --new`);
}
if (!options.includes('--no-open')) {
  // A shell, because npm is a script on Windows. Nothing here comes from the user.
  const { status } = spawnSync('npm run dev', {
    cwd: join(import.meta.dirname, '..'),
    shell: true,
    stdio: 'inherit',
    env: { ...process.env, DCM_DATA_DIR: dir, DCM_INSECURE_DEV_KEYSTORE: '1' },
  });
  process.exitCode = status ?? 1;
}
