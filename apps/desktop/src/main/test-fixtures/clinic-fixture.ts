/**
 * Synthetic clinic database for backup and restore tests (and the cross-OS CI scripts).
 * Never contains real data: every value is invented.
 */
import { join } from 'node:path';
import { openDatabase, type LocalDatabase } from '../db/connection';
import { createUser } from '../services/accounts';
import { ensureClinic } from '../services/clinic';
import { DeviceContext } from '../services/device';
import { acknowledgeRecoveryCode, issueRecoveryCode } from '../services/recovery';

export const FIXTURE_MARKER = 'SYNTHETIC-PLAINTEXT-MARKER-7f3c';
export const FIXTURE_PASSWORD = 'corail-velo-lampe-29';

export interface ClinicFixture {
  local: LocalDatabase;
  device: DeviceContext;
  file: string;
  keyHex: string;
  recoveryCode: string;
  keyId: string;
  clinicId: string;
}

export async function createClinicFixture(
  dir: string,
  keyHex: string,
  now = new Date('2026-12-21T09:00:00Z'),
): Promise<ClinicFixture> {
  const file = join(dir, 'clinic.db');
  const local = await openDatabase({ file, keyHex });
  const device = await DeviceContext.load(local.db);
  const clinicId = await ensureClinic(local.db, now);
  await local.db.transaction().execute((trx) =>
    createUser(
      { trx, device, userId: null, now },
      {
        username: 'admin.test',
        displayName: 'Admin Test',
        password: FIXTURE_PASSWORD,
        roles: ['administrator'],
        mustChangePassword: false,
      },
    ),
  );
  const issued = await local.db
    .transaction()
    .execute((trx) => issueRecoveryCode({ trx, device, userId: null, now }));
  const groups = issued.code.split('-');
  const [g1, g2] = issued.confirmGroups;
  await local.db
    .transaction()
    .execute((trx) =>
      acknowledgeRecoveryCode({ trx, device, userId: null, now }, issued.keyId, [
        groups[g1 - 1]!,
        groups[g2 - 1]!,
      ]),
    );
  // A recognisable value that must never appear in plaintext in a backup file.
  await local.db
    .insertInto('app_setting')
    .values({
      key: 'test.marker',
      value: JSON.stringify(FIXTURE_MARKER),
      updated_at: now.toISOString(),
    })
    .execute();
  return {
    local,
    device,
    file,
    keyHex,
    recoveryCode: issued.code,
    keyId: issued.keyId,
    clinicId,
  };
}
