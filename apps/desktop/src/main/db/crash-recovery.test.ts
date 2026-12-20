import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { uuidv7 } from '@dcm/shared';
import { describe, expect, it } from 'vitest';
import { verifyAuditChain } from '../services/audit';
import { recordChange } from '../services/change-recorder';
import { DeviceContext } from '../services/device';
import { TEST_KEY, useTempDir } from '../test-utils';
import { openDatabase } from './connection';

const fixture = join(import.meta.dirname, '../test-fixtures/crash-writer.ts');

describe('crash recovery', () => {
  const tempDir = useTempDir();

  it('keeps committed changes and discards a transaction interrupted by a process kill', async () => {
    const file = join(tempDir(), 'clinic.db');
    const child = spawnSync(process.execPath, ['--import', 'tsx', fixture, file, TEST_KEY], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(child.stdout).toContain('committed');
    // Killed, not exited normally.
    expect(child.status === null || child.status !== 0).toBe(true);
    // The killed process left its WAL behind: recovery happens on the next open.
    expect(readdirSync(join(file, '..')).some((f) => f.endsWith('-wal'))).toBe(true);

    const local = await openDatabase({ file, keyHex: TEST_KEY });
    try {
      expect(await local.db.selectFrom('sync_outbox').selectAll().execute()).toHaveLength(2);
      expect(await verifyAuditChain(local.db)).toMatchObject({ valid: true, entries: 2 });
      expect(local.raw.pragma('integrity_check', { simple: true })).toBe('ok');

      // The device keeps working: identity preserved, clock monotonic, chain continues.
      const deviceId = child.stdout.trim().split(' ')[1];
      const device = await DeviceContext.load(local.db);
      expect(device.deviceId).toBe(deviceId);
      const lastBefore = (
        await local.db
          .selectFrom('sync_outbox')
          .select('hlc')
          .orderBy('seq', 'desc')
          .executeTakeFirstOrThrow()
      ).hlc;
      const event = await local.db.transaction().execute((trx) =>
        recordChange(trx, device, {
          entityType: 'patient',
          entityId: uuidv7(),
          operation: 'create',
          baseVersion: 0,
          schemaVersion: 1,
          payload: {},
          userId: null,
        }),
      );
      expect(event.hlc > lastBefore).toBe(true);
      expect(await verifyAuditChain(local.db)).toMatchObject({ valid: true, entries: 3 });
    } finally {
      await local.close();
    }
  });

  it('encrypts the write-ahead log as well as the main database file', async () => {
    const file = join(tempDir(), 'clinic.db');
    const local = await openDatabase({ file, keyHex: TEST_KEY });
    const marker = 'WAL-PLAINTEXT-MARKER';
    await local.db
      .insertInto('app_setting')
      .values({
        key: 'marker',
        value: JSON.stringify(marker),
        updated_at: new Date().toISOString(),
      })
      .execute();
    // Not checkpointed: the change is only in the WAL at this point.
    expect(existsSync(`${file}-wal`)).toBe(true);
    expect(readFileSync(`${file}-wal`).includes(Buffer.from(marker))).toBe(false);
    await local.close();
  });
});
