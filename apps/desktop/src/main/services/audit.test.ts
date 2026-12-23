import { describe, expect, it } from 'vitest';
import type { LocalDatabase } from '../db/connection';
import { useTestDatabase } from '../test-utils';
import { appendAudit, hashAuditEntry, verifyAuditChain } from './audit';

const DEVICE_A = '01900000-0000-7000-8000-00000000000a';
const DEVICE_B = '01900000-0000-7000-8000-00000000000b';

async function append(local: LocalDatabase, deviceId: string, i: number) {
  await local.db.transaction().execute((trx) =>
    appendAudit(
      trx,
      {
        deviceId,
        hlc: `${1_766_000_000_000 + i}-0000-${deviceId}`,
        now: new Date(1_766_000_000_000 + i),
      },
      { action: 'test.action', userId: null, details: { n: i } },
    ),
  );
}

describe('audit log', () => {
  const openDb = useTestDatabase();

  async function seed(n: number, deviceId = DEVICE_A) {
    const local = await openDb();
    for (let i = 0; i < n; i++) await append(local, deviceId, i);
    return local;
  }

  function bypassTriggers(local: LocalDatabase) {
    local.raw.exec('drop trigger audit_log_no_update; drop trigger audit_log_no_delete;');
  }

  it('builds a verifiable hash chain', async () => {
    const local = await seed(5);
    const result = await verifyAuditChain(local.db);
    expect(result).toMatchObject({ valid: true, entries: 5 });
    expect(result.valid && result.heads).toEqual([
      expect.objectContaining({ deviceId: DEVICE_A, entries: 5 }),
    ]);
  });

  it('keeps one chain per device so entries from several computers can interleave', async () => {
    const local = await openDb();
    for (let i = 0; i < 6; i++) await append(local, i % 2 === 0 ? DEVICE_A : DEVICE_B, i);
    const result = await verifyAuditChain(local.db);
    expect(result).toMatchObject({ valid: true, entries: 6 });
    expect(result.valid && result.heads.map((h) => h.entries)).toEqual([3, 3]);
  });

  it('cannot be updated or deleted through SQL', async () => {
    const local = await seed(2);
    expect(() => local.raw.exec(`update audit_log set action = 'x'`)).toThrow(/append-only/);
    expect(() => local.raw.exec(`delete from audit_log`)).toThrow(/append-only/);
    expect(await verifyAuditChain(local.db)).toMatchObject({ valid: true, entries: 2 });
  });

  it('detects a modified entry even if the triggers are bypassed', async () => {
    const local = await seed(4);
    bypassTriggers(local);
    local.raw.exec(`update audit_log set details = '{"n":99}' where seq = 2`);
    expect(await verifyAuditChain(local.db)).toEqual({
      valid: false,
      deviceId: DEVICE_A,
      reason: 'hash_mismatch',
      brokenAtSeq: 2,
    });
  });

  it('detects a deleted entry in the middle of a chain', async () => {
    const local = await seed(4);
    bypassTriggers(local);
    local.raw.exec('delete from audit_log where seq = 2');
    expect(await verifyAuditChain(local.db)).toMatchObject({
      valid: false,
      reason: 'broken_link',
      brokenAtSeq: 3,
    });
  });

  it('detects a forged entry whose hash was recomputed but that is spliced into the chain', async () => {
    const local = await seed(3);
    const first = local.raw.prepare('select * from audit_log where seq = 1').get() as Record<
      string,
      string | null
    >;
    const forged = {
      id: '01900000-0000-7000-8000-0000000000ff',
      occurred_at: '2026-01-01T00:00:00.000Z',
      hlc: `1766000000000-0001-${DEVICE_A}`,
      device_id: DEVICE_A,
      user_id: null,
      action: 'forged.action',
      entity_type: null,
      entity_id: null,
      details: '{}',
      prev_hash: first['hash'] as string, // claims to follow entry 1, but entry 2 already does
    };
    local.raw
      .prepare(
        `insert into audit_log (id, occurred_at, hlc, device_id, user_id, action, entity_type, entity_id, details, prev_hash, hash)
         values (@id, @occurred_at, @hlc, @device_id, @user_id, @action, @entity_type, @entity_id, @details, @prev_hash, @hash)`,
      )
      .run({ ...forged, hash: hashAuditEntry(forged) });
    expect(await verifyAuditChain(local.db)).toMatchObject({
      valid: false,
      reason: 'broken_link',
      brokenAtSeq: 4,
    });
  });

  it('detects removal of the newest entries only against an external anchor', async () => {
    const local = await seed(5);
    const before = await verifyAuditChain(local.db);
    if (!before.valid) throw new Error('expected a valid chain');
    const anchor = { deviceId: DEVICE_A, hash: before.heads[0]!.hash };

    bypassTriggers(local);
    local.raw.exec('delete from audit_log where seq >= 4');
    // Without an anchor the shortened chain is internally consistent (documented limitation)…
    expect(await verifyAuditChain(local.db)).toMatchObject({ valid: true, entries: 3 });
    // …but the anchor recorded earlier outside the database exposes the truncation.
    expect(await verifyAuditChain(local.db, [anchor])).toEqual({
      valid: false,
      deviceId: DEVICE_A,
      reason: 'anchor_missing',
    });
  });

  it('accepts an anchor that is older than the current head', async () => {
    const local = await seed(2);
    const early = await verifyAuditChain(local.db);
    if (!early.valid) throw new Error('expected a valid chain');
    await append(local, DEVICE_A, 10);
    expect(
      await verifyAuditChain(local.db, [{ deviceId: DEVICE_A, hash: early.heads[0]!.hash }]),
    ).toMatchObject({
      valid: true,
      entries: 3,
    });
  });

  it('verifies in bounded batches across devices with the same result', async () => {
    const local = await openDb();
    for (let i = 0; i < 7; i++) {
      await append(local, DEVICE_A, i);
      await append(local, DEVICE_B, i);
    }
    const whole = await verifyAuditChain(local.db);
    expect(whole).toMatchObject({ valid: true, entries: 14 });
    for (const batchSize of [1, 2, 3, 13, 14, 15]) {
      expect(await verifyAuditChain(local.db, [], { batchSize })).toEqual(whole);
    }
    local.raw.exec('drop trigger audit_log_no_update;');
    local.raw.exec(`update audit_log set details = '{"n":99}' where seq = 9`);
    for (const batchSize of [1, 4, 8, 9, 100]) {
      expect(await verifyAuditChain(local.db, [], { batchSize })).toMatchObject({
        valid: false,
        reason: 'hash_mismatch',
        brokenAtSeq: 9,
      });
    }
  });

  it('checks the position an anchor was recorded at, not only its hash', async () => {
    const local = await seed(4);
    const result = await verifyAuditChain(local.db);
    if (!result.valid) throw new Error('expected a valid chain');
    const head = result.heads[0]!;
    expect(await verifyAuditChain(local.db, [{ ...head }])).toMatchObject({ valid: true });
    expect(await verifyAuditChain(local.db, [{ ...head, entries: 3 }])).toEqual({
      valid: false,
      deviceId: DEVICE_A,
      reason: 'anchor_missing',
    });
  });
});
