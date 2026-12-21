import { SyncEventSchema, uuidv7 } from '@dcm/shared';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../test-utils';
import { verifyAuditChain } from './audit';
import { recordChange } from './change-recorder';
import { DeviceContext } from './device';

describe('recordChange (transactional outbox)', () => {
  const openDb = useTestDatabase();

  it('writes a valid sync event and an audit entry atomically', async () => {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    const entityId = uuidv7();
    const event = await db.transaction().execute((trx) =>
      recordChange(trx, device, {
        entityType: 'patient',
        entityId,
        operation: 'create',
        baseVersion: 0,
        schemaVersion: 1,
        payload: { fields: { lastName: 'Test' } },
        userId: null,
        changedFields: ['lastName'],
      }),
    );
    expect(SyncEventSchema.safeParse(event).success).toBe(true);
    const outbox = await db.selectFrom('sync_outbox').selectAll().execute();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({
      event_id: event.eventId,
      status: 'pending',
      entity_id: entityId,
    });
    const audit = await db.selectFrom('audit_log').selectAll().execute();
    expect(audit).toHaveLength(1);
    // The audit log records field names, never values.
    expect(audit[0]!.details).toContain('lastName');
    expect(audit[0]!.details).not.toContain('Test');
    expect(await verifyAuditChain(db)).toMatchObject({ valid: true });
  });

  it('leaves no trace when the surrounding transaction rolls back', async () => {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    await expect(
      db.transaction().execute(async (trx) => {
        await recordChange(trx, device, {
          entityType: 'patient',
          entityId: uuidv7(),
          operation: 'create',
          baseVersion: 0,
          schemaVersion: 1,
          payload: {},
          userId: null,
        });
        throw new Error('domain write failed');
      }),
    ).rejects.toThrow('domain write failed');
    expect(await db.selectFrom('sync_outbox').selectAll().execute()).toHaveLength(0);
    expect(await db.selectFrom('audit_log').selectAll().execute()).toHaveLength(0);
  });

  it('refuses to update append-only financial records', async () => {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    await expect(
      db.transaction().execute((trx) =>
        recordChange(trx, device, {
          entityType: 'payment',
          entityId: uuidv7(),
          operation: 'update',
          baseVersion: 1,
          schemaVersion: 1,
          payload: {},
          userId: null,
        }),
      ),
    ).rejects.toThrow(/append-only/);
  });

  it('keeps a stable device id and a monotonic clock across restarts', async () => {
    const { db } = await openDb();
    let time = 2_000_000_000_000;
    const first = await DeviceContext.load(db, () => time);
    const a = await db.transaction().execute((trx) => first.nextHlc(trx));
    time -= 60_000; // clock moved backwards between runs
    const second = await DeviceContext.load(db, () => time);
    expect(second.deviceId).toBe(first.deviceId);
    const b = await db.transaction().execute((trx) => second.nextHlc(trx));
    expect(b > a).toBe(true);
  });
});
