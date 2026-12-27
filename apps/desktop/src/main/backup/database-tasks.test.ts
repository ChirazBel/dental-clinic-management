import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openEncryptedRaw } from '../db/connection';
import {
  createClinicFixture,
  FIXTURE_MARKER,
  type ClinicFixture,
} from '../test-fixtures/clinic-fixture';
import { bulkInsertPatients, syntheticPatients } from '../test-fixtures/synthetic-patients';
import { sourceWorkerTasks } from '../test-fixtures/worker-tasks';
import { TEST_KEY, useTempDir } from '../test-utils';
import { BackupService } from './backup-service';
import { inlineDatabaseTasks, WorkerDatabaseTasks, type DatabaseTasks } from './database-tasks';

const WRONG_KEY = 'cd'.repeat(32);

/**
 * Longest time the calling thread was unavailable while `work` ran. `ownTime`: total time that the
 * test itself has kept the thread busy, which is not counted.
 */
async function longestFreeze(work: () => Promise<unknown>, ownTime: () => number): Promise<number> {
  const clock = () => performance.now() - ownTime();
  let last = clock();
  let longest = 0;
  const measure = () => {
    const now = clock();
    longest = Math.max(longest, now - last);
    last = now;
  };
  const timer = setInterval(measure, 5);
  try {
    await work();
  } finally {
    clearInterval(timer);
    measure();
  }
  return longest;
}

describe('database tasks (T3.12)', () => {
  const tempDir = useTempDir();
  const open: ClinicFixture[] = [];
  afterEach(async () => {
    for (const f of open.splice(0)) await f.local.close();
  });

  async function clinic() {
    const dataDir = tempDir();
    const fixture = await createClinicFixture(dataDir, TEST_KEY);
    open.push(fixture);
    const serviceWith = (tasks: DatabaseTasks) =>
      new BackupService({
        db: fixture.local.db,
        raw: fixture.local.raw,
        dbKeyHex: TEST_KEY,
        dataDir,
        device: fixture.device,
        appVersion: '0.1.0-test',
        tasks,
      });
    return { fixture, dataDir, serviceWith };
  }

  /** A worker that never answers: a task caught in the middle, without depending on timing. */
  function hangingTasks(): WorkerDatabaseTasks {
    const script = join(tempDir(), 'hang.mjs');
    writeFileSync(script, 'setInterval(() => {}, 1000);');
    return new WorkerDatabaseTasks(pathToFileURL(script));
  }

  describe.each([
    ['worker', sourceWorkerTasks],
    ['inline', () => inlineDatabaseTasks],
  ])('%s', (_name, make) => {
    it('snapshots committed data that is still in the WAL, under a new key only', async () => {
      const { fixture } = await clinic();
      const file = join(tempDir(), 'snapshot.db');
      const tasks = make();
      const info = await tasks.snapshot(fixture.file, TEST_KEY, file);
      expect(info.snapshotKey).toMatch(/^[0-9a-f]{64}$/);
      expect(info.snapshotKey).not.toBe(TEST_KEY);
      expect(info.audit.valid).toBe(true);
      expect(() => openEncryptedRaw(file, TEST_KEY)).toThrow();
      expect(readFileSync(file).includes(Buffer.from(FIXTURE_MARKER))).toBe(false);
      const raw = openEncryptedRaw(file, info.snapshotKey);
      expect(raw.prepare("select value from app_setting where key = 'test.marker'").get()).toEqual({
        value: JSON.stringify(FIXTURE_MARKER),
      });
      raw.close();
      expect(await tasks.inspect(file, info.snapshotKey)).toEqual({
        schemaVersion: info.schemaVersion,
        tables: info.tables,
        heads: info.audit.heads,
        documents: info.documents,
      });
    });

    it('answers failures with a code that carries no key and no path', async () => {
      const { fixture } = await clinic();
      const file = join(tempDir(), 'snapshot.db');
      const error = await make()
        .snapshot(fixture.file, WRONG_KEY, file)
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ name: 'SnapshotError', code: 'snapshot_failed' });
      expect(String((error as Error).stack)).not.toContain(WRONG_KEY);
      expect((error as Error).message).toBe('snapshot_failed');
      expect(existsSync(file)).toBe(false);
      await expect(make().inspect(join(tempDir(), 'none.db'), TEST_KEY)).rejects.toMatchObject({
        name: 'SnapshotError',
      });
    });
  });

  it('keeps the calling thread free during a backup of 50 000 patients', async () => {
    const { fixture, serviceWith } = await clinic();
    bulkInsertPatients(fixture.local.raw, syntheticPatients(50_000));
    const service = serviceWith(sourceWorkerTasks());
    const dest = tempDir();
    await service.addDestination(null, { path: dest });

    // The clinic keeps writing while the snapshot is taken.
    let writes = 0;
    let writing = 0;
    let slowestWrite = 0;
    const writer = setInterval(() => {
      const start = performance.now();
      fixture.local.raw
        .prepare("insert into app_setting (key, value, updated_at) values (?, '1', 'x')")
        .run(`during.${writes++}`);
      const time = performance.now() - start;
      writing += time;
      slowestWrite = Math.max(slowestWrite, time);
    }, 20);
    let status: string | undefined;
    const freeze = await longestFreeze(
      async () => {
        status = (await service.run({ kind: 'manual', userId: null }))[0]?.status;
      },
      () => writing,
    ).finally(() => clearInterval(writer));
    expect(status).toBe('verified');
    expect(writes).toBeGreaterThan(5);
    // Measured 13 to 29 ms on the development container; 1.6 s with the tasks run inline.
    expect(freeze, `slowest write: ${slowestWrite} ms`).toBeLessThan(500);
    // Each write waits until the disk has it (`synchronous = FULL`): up to 17 ms there, much longer
    // on a busy shared runner. This is the disk, not the backup, so it has its own limit, which a
    // lock held by the snapshot would exceed.
    expect(slowestWrite).toBeLessThan(2_000);
  }, 120_000);

  it('records an interrupted attempt and leaves no file when stopped during a snapshot', async () => {
    const { serviceWith, dataDir } = await clinic();
    const tasks = hangingTasks();
    const service = serviceWith(tasks);
    const dest = tempDir();
    await service.addDestination(null, { path: dest });
    const run = service.run({ kind: 'manual', userId: null });
    while (!existsSync(join(dataDir, 'backup-work'))) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 50));
    await tasks.stop();
    expect(await run).toMatchObject([{ status: 'failed', errorCode: 'interrupted' }]);
    expect(readdirSync(dest)).toEqual([]);
    expect((await service.history())[0]).toMatchObject({
      status: 'failed',
      errorCode: 'interrupted',
    });
    await expect(tasks.snapshot('x', TEST_KEY, 'y')).rejects.toMatchObject({ code: 'interrupted' });
  });

  it('never calls a good backup damaged because the check could not run', async () => {
    const { serviceWith } = await clinic();
    const dest = tempDir();
    const good = serviceWith(inlineDatabaseTasks);
    await good.addDestination(null, { path: dest });
    const [made] = await good.run({ kind: 'manual', userId: null });

    const tasks = hangingTasks();
    const check = serviceWith(tasks).verify(null, made!.backupId);
    const settled = expect(check).rejects.toMatchObject({ code: 'interrupted' });
    await new Promise((r) => setTimeout(r, 300));
    await tasks.stop();
    await settled;

    const script = join(tempDir(), 'broken.mjs');
    writeFileSync(script, 'throw new Error("secret detail");');
    const broken = serviceWith(new WorkerDatabaseTasks(pathToFileURL(script)));
    await expect(broken.verify(null, made!.backupId)).rejects.toMatchObject({
      code: 'backup_failed',
      message: 'backup_failed',
    });
    expect((await good.history())[0]).toMatchObject({ status: 'verified', errorCode: null });
  });

  it('still reports a backup whose snapshot is really damaged', async () => {
    const { serviceWith } = await clinic();
    const dest = tempDir();
    const service = serviceWith(sourceWorkerTasks());
    await service.addDestination(null, { path: dest });
    const [made] = await service.run({ kind: 'manual', userId: null });
    const file = join(dest, readdirSync(dest)[0]!);
    const bytes = readFileSync(file);
    bytes[bytes.length - 40]! ^= 0xff;
    writeFileSync(file, bytes);
    expect(await service.verify(null, made!.backupId)).toBe('damaged');
  });
});
