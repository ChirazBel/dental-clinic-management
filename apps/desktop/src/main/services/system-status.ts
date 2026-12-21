import type { Kysely } from 'kysely';
import { currentSchemaVersion } from '../db/connection';
import type { Database } from '../db/schema';
import type { SystemStatus } from '../../shared/ipc';
import type { KeyProtection } from '../security/keystore';

export async function getSystemStatus(
  db: Kysely<Database>,
  info: { appVersion: string; deviceId: string; keyProtection: KeyProtection },
): Promise<SystemStatus> {
  const pending = await db
    .selectFrom('sync_outbox')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('status', '!=', 'sent')
    .executeTakeFirstOrThrow();
  return {
    appVersion: info.appVersion,
    database: {
      ok: true,
      schemaVersion: await currentSchemaVersion(db),
      keyProtection: info.keyProtection,
    },
    deviceId: info.deviceId,
    // Sync transport is implemented in Phase 6; until then no server can be configured.
    sync: { configured: false, pendingOutbox: Number(pending.n) },
  };
}
