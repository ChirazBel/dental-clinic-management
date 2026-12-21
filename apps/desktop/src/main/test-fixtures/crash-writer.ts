/**
 * Child process used by crash-recovery.test.ts. Commits two changes, then starts a third
 * transaction and kills itself with SIGKILL before it commits, as a power cut or crash would.
 * Usage: node --import tsx crash-writer.ts <dbFile> <keyHex>
 */
import { uuidv7 } from '@dcm/shared';
import { openDatabase } from '../db/connection';
import { recordChange } from '../services/change-recorder';
import { DeviceContext } from '../services/device';

const [file, keyHex] = process.argv.slice(2);
const local = await openDatabase({ file: file!, keyHex: keyHex! });
const device = await DeviceContext.load(local.db);

const change = () => ({
  entityType: 'patient' as const,
  entityId: uuidv7(),
  operation: 'create' as const,
  baseVersion: 0,
  schemaVersion: 1,
  payload: {},
  userId: null,
});

for (let i = 0; i < 2; i++) {
  await local.db.transaction().execute((trx) => recordChange(trx, device, change()));
}
process.stdout.write(`committed ${device.deviceId}\n`);

await local.db.transaction().execute(async (trx) => {
  await recordChange(trx, device, change());
  // Die mid-transaction: nothing of this third change may survive.
  process.kill(process.pid, 'SIGKILL');
});
