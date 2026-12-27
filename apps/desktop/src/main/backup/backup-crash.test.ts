import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/connection';
import { verifyAuditChain } from '../services/audit';
import { DeviceContext } from '../services/device';
import { killedAt } from '../test-fixtures/kill-self';
import { TEST_KEY, useTempDir } from '../test-utils';
import { BackupService } from './backup-service';

const fixture = join(import.meta.dirname, '../test-fixtures/backup-killer.ts');

describe('S18: backup interrupted by a crash', () => {
  const tempDir = useTempDir();

  it.each(['snapshot', 'documents', 'write', 'verify'])(
    'leaves no valid-looking file and recovers when killed during %s',
    async (stage) => {
      const dataDir = tempDir();
      const dest = tempDir();
      const child = spawnSync(
        process.execPath,
        ['--import', 'tsx', fixture, dataDir, dest, TEST_KEY, stage],
        { encoding: 'utf8', timeout: 120_000 },
      );
      expect(child.stdout).toContain('ready');
      // Killed at the requested stage, before completing.
      expect(killedAt(child, stage), child.stdout + child.stderr).toBe(true);
      // Nothing with the final name exists: only a partial file at most.
      expect(readdirSync(dest).filter((f) => f.endsWith('.dcmbackup'))).toEqual([]);

      const local = await openDatabase({ file: join(dataDir, 'clinic.db'), keyHex: TEST_KEY });
      try {
        expect(local.raw.pragma('integrity_check', { simple: true })).toBe('ok');
        const device = await DeviceContext.load(local.db);
        const service = new BackupService({
          db: local.db,
          raw: local.raw,
          dbKeyHex: TEST_KEY,
          dataDir,
          device,
          appVersion: '0.1.0-test',
        });
        await service.recoverInterrupted();
        // Documents already copied are complete files, kept for the next backup.
        const documents = stage === 'documents' ? ['dcm-documents'] : [];
        expect(readdirSync(dest)).toEqual(documents);
        const names = documents.flatMap((d) => readdirSync(join(dest, d)));
        expect(names.filter((n) => n.length !== 2)).toEqual([]);
        expect(readdirSync(dataDir).includes('backup-work')).toBe(false);
        const history = await service.history();
        if (stage === 'snapshot') {
          // Killed before any attempt was recorded: the snapshot is taken first.
          expect(history).toEqual([]);
        } else {
          expect(history[0]).toMatchObject({ status: 'failed', errorCode: 'interrupted' });
        }
        expect(await verifyAuditChain(local.db)).toMatchObject({ valid: true });

        // The next backup succeeds.
        const [result] = await service.run({
          kind: stage === 'documents' ? 'scheduled' : 'manual',
          userId: null,
        });
        expect(result).toMatchObject({ status: 'verified', missingDocuments: 0 });
        expect(readdirSync(dest)).toHaveLength(1 + documents.length);
      } finally {
        await local.close();
      }
    },
    180_000,
  );
});
