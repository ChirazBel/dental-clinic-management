import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type LocalDatabase } from '../db/connection';
import { loadOrCreateDatabaseKey, writeProtectedKeyFile } from '../security/keystore';
import { verifyAuditChain } from '../services/audit';
import { createClinicFixture } from '../test-fixtures/clinic-fixture';
import { killedAt } from '../test-fixtures/kill-self';
import { addSyntheticDocument } from '../test-fixtures/add-document';
import { fakeOs, useTempDir } from '../test-utils';
import { BackupService } from './backup-service';
import { verifyInstallation } from './installation';
import { applyPendingRestore, readJournal } from './restore-journal';
import { memoryThrottle, RestoreService } from './restore-service';

const killer = join(import.meta.dirname, '../test-fixtures/restore-killer.ts');
const access = { os: fakeOs(), allowInsecureDevKey: false };

describe('S17: restore interrupted by a process kill', () => {
  const tempDir = useTempDir();
  const toClose: LocalDatabase[] = [];
  afterEach(async () => {
    for (const c of toClose.splice(0)) await c.close();
  });

  async function installation() {
    const dataDir = tempDir();
    const keyHex = randomBytes(32).toString('hex');
    await writeProtectedKeyFile({ file: join(dataDir, 'keystore.json'), hex: keyHex, ...access });
    const f = await createClinicFixture(dataDir, keyHex);
    const { documentId } = await addSyntheticDocument({ ...f, dataDir }, tempDir());
    return { ...f, dataDir, documentId };
  }

  async function staged() {
    const source = await installation();
    toClose.push(source.local);
    const dest = tempDir();
    const backups = new BackupService({
      db: source.local.db,
      raw: source.local.raw,
      dbKeyHex: source.keyHex,
      dataDir: source.dataDir,
      device: source.device,
      appVersion: '0.1.0-test',
    });
    await backups.addDestination(null, { path: dest });
    await backups.run({ kind: 'manual', userId: null });
    const target = await installation();
    await target.local.close();
    await new RestoreService({
      dataDir: target.dataDir,
      current: null,
      throttle: memoryThrottle(),
      ...access,
    }).stage({
      file: join(dest, readdirSync(dest)[0]!),
      recoveryCode: source.recoveryCode,
      entryPoint: 'recovery',
      userId: null,
    });
    return { source, target };
  }

  /** The documents always belong to the database next to them. */
  const documentsIn = (dataDir: string) => readdirSync(join(dataDir, 'documents'));

  async function clinicOf(dataDir: string): Promise<string> {
    const key = await loadOrCreateDatabaseKey({
      file: join(dataDir, 'keystore.json'),
      existingDatabaseFile: join(dataDir, 'clinic.db'),
      ...access,
    });
    const local = await openDatabase({ file: join(dataDir, 'clinic.db'), keyHex: key.hex });
    toClose.push(local);
    expect(await verifyAuditChain(local.db)).toMatchObject({ valid: true });
    return (await local.db.selectFrom('clinic').select('clinic_id').executeTakeFirstOrThrow())
      .clinic_id;
  }

  function kill(dataDir: string, state: string, fail = false) {
    const child = spawnSync(
      process.execPath,
      ['--import', 'tsx', killer, dataDir, state, ...(fail ? ['fail'] : [])],
      { encoding: 'utf8', timeout: 60_000 },
    );
    expect(killedAt(child, state), child.stdout + child.stderr).toBe(true);
  }

  it.each(['moving_out', 'moving_in', 'verifying', 'done'])(
    'ends with the restored installation when killed after %s',
    async (state) => {
      const { source, target } = await staged();
      kill(target.dataDir, state);
      expect(readJournal(target.dataDir)?.state).toBe(state);
      const next = await applyPendingRestore(target.dataDir, {
        verify: () => verifyInstallation(target.dataDir, access),
      });
      expect(next.outcome).toBe(state === 'done' ? 'finalized' : 'applied');
      expect(await clinicOf(target.dataDir)).toBe(source.clinicId);
      expect(documentsIn(target.dataDir)).toEqual([`${source.documentId}.dcmdoc`]);
    },
    60_000,
  );

  it.each(['rolling_back', 'rolled_back'])(
    'ends with the previous installation when a failed restore is killed after %s',
    async (state) => {
      const { target } = await staged();
      kill(target.dataDir, state, true);
      await applyPendingRestore(target.dataDir, {
        verify: () => verifyInstallation(target.dataDir, access),
      });
      expect(await clinicOf(target.dataDir)).toBe(target.clinicId);
      expect(documentsIn(target.dataDir)).toEqual([`${target.documentId}.dcmdoc`]);
    },
    60_000,
  );
});
