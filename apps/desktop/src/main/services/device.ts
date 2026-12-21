import { HybridLogicalClock, decodeHlc, encodeHlc, uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from '../db/schema';

/**
 * Identity of this installation and its hybrid logical clock.
 *
 * The device id is generated once, on first start, and never changes. It is used as the
 * HLC node id, as the source of every sync event and in every audit entry.
 */
export class DeviceContext {
  private constructor(
    readonly deviceId: string,
    readonly clock: HybridLogicalClock,
  ) {}

  static async load(db: Kysely<Database>, now: () => number = Date.now): Promise<DeviceContext> {
    let row = await db.selectFrom('local_device').selectAll().executeTakeFirst();
    if (!row) {
      const deviceId = uuidv7();
      await db
        .insertInto('local_device')
        .values({
          singleton: 1,
          device_id: deviceId,
          created_at: new Date(now()).toISOString(),
          last_hlc: null,
        })
        .onConflict((oc) => oc.doNothing())
        .execute();
      row = await db.selectFrom('local_device').selectAll().executeTakeFirstOrThrow();
    }
    const last = row.last_hlc ? decodeHlc(row.last_hlc) : undefined;
    return new DeviceContext(
      row.device_id,
      new HybridLogicalClock(row.device_id, now, undefined, last),
    );
  }

  /** Issues the next timestamp and persists it in the caller's transaction. */
  async nextHlc(trx: Transaction<Database>): Promise<string> {
    const encoded = encodeHlc(this.clock.tick());
    await trx
      .updateTable('local_device')
      .set({ last_hlc: encoded })
      .where('singleton', '=', 1)
      .execute();
    return encoded;
  }
}
