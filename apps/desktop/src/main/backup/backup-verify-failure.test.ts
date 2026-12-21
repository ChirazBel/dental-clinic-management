import { readdirSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClinicFixture, type ClinicFixture } from '../test-fixtures/clinic-fixture';
import { TEST_KEY, useTempDir } from '../test-utils';
import { BackupService } from './backup-service';
import { BackupFormatError } from './format';

// Simulates a backup that does not read back correctly (a faulty disk or share corrupting the
// written bytes): the read-back verification is what must catch it.
vi.mock('./extract', () => ({
  extractBackup: vi.fn(() => Promise.reject(new BackupFormatError('damaged'))),
}));

describe('backup verification failure', () => {
  const tempDir = useTempDir();
  const open: ClinicFixture[] = [];
  afterEach(async () => {
    for (const f of open.splice(0)) await f.local.close();
  });

  it('never declares success nor leaves a file when the read-back fails', async () => {
    const dataDir = tempDir();
    const dest = tempDir();
    const fixture = await createClinicFixture(dataDir, TEST_KEY);
    open.push(fixture);
    const service = new BackupService({
      db: fixture.local.db,
      raw: fixture.local.raw,
      dbKeyHex: TEST_KEY,
      dataDir,
      device: fixture.device,
      appVersion: '0.1.0-test',
    });
    await service.addDestination(null, { path: dest });
    const [result] = await service.run({ kind: 'manual', userId: null });
    expect(result).toMatchObject({ status: 'failed', errorCode: 'verification_failed' });
    expect(readdirSync(dest)).toEqual([]);
    expect((await service.history())[0]).toMatchObject({
      status: 'failed',
      errorCode: 'verification_failed',
      verifiedAt: null,
    });
    expect((await service.overview()).lastVerifiedAt).toBeNull();
  });
});
