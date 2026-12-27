/**
 * Child process used by backup-crash.test.ts (S18). Builds a synthetic clinic with ~24 MB of
 * filler, starts a backup and kills itself with SIGKILL at the requested stage, as a crash or
 * power cut would.
 * Usage: node --import tsx backup-killer.ts <dataDir> <destDir> <keyHex> <snapshot|documents|write|verify>
 * `documents`: an automatic backup, killed while it copies patient documents to the folder.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BackupService } from '../backup/backup-service';
import { addSyntheticDocument } from './add-document';
import { createClinicFixture } from './clinic-fixture';
import { killSelf } from './kill-self';
import { syntheticPng } from './synthetic-documents';
import { sourceWorkerTasks } from './worker-tasks';

const [dataDir, destDir, keyHex, stage] = process.argv.slice(2) as [string, string, string, string];
const fixture = await createClinicFixture(dataDir, keyHex);
fixture.local.raw.exec('create table filler (b blob)');
const insert = fixture.local.raw.prepare('insert into filler values (randomblob(1048576))');
for (let i = 0; i < 24; i++) insert.run();

if (stage === 'documents') {
  // Several large files: the kill lands while one of them is being written.
  for (let i = 0; i < 4; i++) {
    const content = Buffer.concat([syntheticPng(i), randomBytes(16 * 1048576)]);
    await addSyntheticDocument({ ...fixture, dataDir }, dirname(dataDir), content);
  }
}

const service = new BackupService({
  db: fixture.local.db,
  raw: fixture.local.raw,
  dbKeyHex: keyHex,
  dataDir,
  device: fixture.device,
  appVersion: '0.1.0-test',
  // As in the application: the kill lands while a worker thread is writing the snapshot.
  tasks: sourceWorkerTasks(),
});
await service.addDestination(null, { path: destDir });
process.stdout.write(`ready ${fixture.device.deviceId}\n`);

const work = join(dataDir, 'backup-work');
function reached(): boolean {
  if (stage === 'documents') {
    const folder = join(destDir, 'dcm-documents');
    if (!existsSync(folder)) return false;
    const names = readdirSync(folder);
    return names.some((n) => n.endsWith('.partial')) && names.some((n) => n.length === 2);
  }
  if (stage === 'write') {
    const partial = readdirSync(destDir).find((f) => f.endsWith('.partial'));
    return partial !== undefined && statSync(join(destDir, partial)).size > 4 * 1048576;
  }
  if (!existsSync(work)) return false;
  for (const run of readdirSync(work)) {
    const entries = readdirSync(join(work, run));
    if (stage === 'snapshot' && entries.includes('snapshot.db')) return true;
    if (stage === 'verify' && entries.some((e) => e.startsWith('verify-'))) return true;
  }
  return false;
}
const timer = setInterval(() => {
  if (reached()) killSelf(stage);
}, 1);
await service.run({ kind: stage === 'documents' ? 'scheduled' : 'manual', userId: null });
clearInterval(timer);
process.stdout.write('completed\n');
