import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../test-utils';
import { appendAudit, verifyAuditChain } from './audit';

describe('audit log', () => {
  const openDb = useTestDatabase();

  async function seed(n: number) {
    const local = await openDb();
    for (let i = 0; i < n; i++) {
      await local.db.transaction().execute((trx) =>
        appendAudit(
          trx,
          {
            deviceId: 'dev',
            hlc: `176600000000${i}-0000-dev`,
            now: new Date(1_766_000_000_000 + i),
          },
          { action: 'test.action', userId: null, details: { n: i } },
        ),
      );
    }
    return local;
  }

  it('builds a verifiable hash chain', async () => {
    const local = await seed(5);
    expect(await verifyAuditChain(local.db)).toEqual({ valid: true, entries: 5 });
  });

  it('cannot be updated or deleted through SQL', async () => {
    const local = await seed(2);
    expect(() => local.raw.exec(`update audit_log set action = 'x'`)).toThrow(/append-only/);
    expect(() => local.raw.exec(`delete from audit_log`)).toThrow(/append-only/);
  });

  it('detects tampering even if the triggers are bypassed', async () => {
    const local = await seed(4);
    local.raw.exec('drop trigger audit_log_no_update');
    local.raw.exec(`update audit_log set details = '{"n":99}' where seq = 2`);
    expect(await verifyAuditChain(local.db)).toEqual({ valid: false, brokenAtSeq: 2 });
  });
});
