import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION } from '../db/migrations';
import { openEncryptedRaw } from '../db/connection';
import { verifyAuditChain } from '../services/audit';
import {
  createClinicFixture,
  FIXTURE_MARKER,
  type ClinicFixture,
} from '../test-fixtures/clinic-fixture';
import { TEST_KEY, useTempDir } from '../test-utils';
import { BackupError, BackupService } from './backup-service';
import { extractBackup } from './extract';
import { readBackupHeader } from './format';

const T0 = new Date('2026-12-21T09:00:00Z');

describe('BackupService', () => {
  const tempDir = useTempDir();
  const open: ClinicFixture[] = [];
  afterEach(async () => {
    for (const f of open.splice(0)) await f.local.close();
  });

  async function setup(options: { withKey?: boolean } = {}) {
    const dataDir = tempDir();
    const fixture = await createClinicFixture(dataDir, TEST_KEY, T0);
    open.push(fixture);
    if (options.withKey === false) {
      await fixture.local.db
        .updateTable('recovery_key')
        .set({ retired_at: T0.toISOString() })
        .execute();
    }
    let now = T0;
    const clock = {
      set: (d: Date) => (now = d),
      advance: (ms: number) => (now = new Date(now.getTime() + ms)),
    };
    const service = new BackupService({
      db: fixture.local.db,
      raw: fixture.local.raw,
      dbKeyHex: TEST_KEY,
      dataDir,
      device: fixture.device,
      appVersion: '0.1.0-test',
      now: () => now,
    });
    const dest = tempDir();
    return { fixture, service, dataDir, dest, clock };
  }

  async function bmkOf(fixture: ClinicFixture): Promise<Buffer> {
    const row = await fixture.local.db
      .selectFrom('recovery_key')
      .select('bmk')
      .where('key_id', '=', fixture.keyId)
      .executeTakeFirstOrThrow();
    return Buffer.from(row.bmk, 'hex');
  }

  describe('destinations', () => {
    it('accepts an existing writable folder outside the data folder and leaves no probe file', async () => {
      const { service, dest } = await setup();
      const view = await service.addDestination('u1', { path: dest, label: 'Disque USB' });
      expect(view).toMatchObject({ label: 'Disque USB', available: true });
      expect(readdirSync(dest)).toEqual([]);
      expect(await service.listDestinations()).toHaveLength(1);
    });

    it.each([
      ['a relative path', () => 'relative/folder', 'destination_invalid'],
      ['a missing folder', (d: string) => join(d, 'missing'), 'destination_unavailable'],
    ])('refuses %s', async (_label, pathOf, code) => {
      const { service, dest } = await setup();
      await expect(service.addDestination('u1', { path: pathOf(dest) })).rejects.toMatchObject({
        code,
      });
    });

    it('refuses a file, the data folder, a folder inside it and a folder containing it', async () => {
      const { service, dest, dataDir } = await setup();
      writeFileSync(join(dest, 'file.txt'), 'x');
      await expect(
        service.addDestination('u1', { path: join(dest, 'file.txt') }),
      ).rejects.toMatchObject({ code: 'destination_invalid' });
      await expect(service.addDestination('u1', { path: dataDir })).rejects.toMatchObject({
        code: 'destination_inside_data_dir',
      });
      mkdirSync(join(dataDir, 'sub'));
      await expect(
        service.addDestination('u1', { path: join(dataDir, 'sub') }),
      ).rejects.toMatchObject({ code: 'destination_inside_data_dir' });
      await expect(
        service.addDestination('u1', { path: join(dataDir, '..') }),
      ).rejects.toMatchObject({ code: 'destination_inside_data_dir' });
    });

    it('refuses the same folder twice', async () => {
      const { service, dest } = await setup();
      await service.addDestination('u1', { path: dest });
      await expect(service.addDestination('u1', { path: dest })).rejects.toMatchObject({
        code: 'destination_duplicate',
      });
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'refuses a read-only folder',
      async () => {
        const { service, dest } = await setup();
        chmodSync(dest, 0o500);
        try {
          await expect(service.addDestination('u1', { path: dest })).rejects.toMatchObject({
            code: 'destination_not_writable',
          });
        } finally {
          chmodSync(dest, 0o700);
        }
      },
    );

    it('removes a destination and audits additions and removals by id only', async () => {
      const { service, dest, fixture } = await setup();
      const view = await service.addDestination('u1', { path: dest });
      await service.removeDestination('u1', view.id);
      expect(await service.listDestinations()).toEqual([]);
      await expect(service.removeDestination('u1', view.id)).rejects.toMatchObject({
        code: 'not_found',
      });
      const audit = await fixture.local.db
        .selectFrom('audit_log')
        .select(['action', 'entity_id', 'details'])
        .where('action', 'like', 'backup.%')
        .execute();
      expect(audit.map((a) => a.action)).toEqual([
        'backup.destination_added',
        'backup.destination_removed',
      ]);
      expect(JSON.stringify(audit)).not.toContain(dest);
    });
  });

  describe('running a backup', () => {
    it('requires a confirmed recovery key and a destination', async () => {
      const a = await setup({ withKey: false });
      await a.service.addDestination('u1', { path: a.dest });
      await expect(a.service.run({ kind: 'manual', userId: 'u1' })).rejects.toMatchObject({
        code: 'recovery_not_configured',
      });
      const b = await setup();
      await expect(b.service.run({ kind: 'manual', userId: 'u1' })).rejects.toMatchObject({
        code: 'no_destination',
      });
    });

    it('writes a verified, encrypted backup with no plaintext or key material', async () => {
      const { service, dest, dataDir, fixture } = await setup();
      const d = await service.addDestination('u1', { path: dest });
      const [result] = await service.run({ kind: 'manual', userId: 'u1' });
      expect(result).toMatchObject({ destinationId: d.id, status: 'verified', errorCode: null });

      const files = readdirSync(dest);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^dcm-backup-20261221T090000Z-[0-9a-f]{8}\.dcmbackup$/);
      const bytes = readFileSync(join(dest, files[0]!));
      expect(bytes.includes(Buffer.from(FIXTURE_MARKER))).toBe(false);
      expect(bytes.includes(Buffer.from('SQLite format 3'))).toBe(false);
      expect(bytes.includes(Buffer.from(TEST_KEY))).toBe(false);
      expect(bytes.includes(Buffer.from(TEST_KEY, 'hex'))).toBe(false);
      const bmk = await bmkOf(fixture);
      expect(bytes.includes(bmk)).toBe(false);
      expect(bytes.includes(Buffer.from(bmk.toString('hex')))).toBe(false);
      expect(bytes.includes(Buffer.from(fixture.recoveryCode))).toBe(false);

      // The work folder is gone.
      expect(
        existsSync(join(dataDir, 'backup-work')) ? readdirSync(join(dataDir, 'backup-work')) : [],
      ).toEqual([]);

      const [record] = await service.history();
      expect(record).toMatchObject({
        id: result!.backupId,
        status: 'verified',
        kind: 'manual',
        size: bytes.length,
        errorCode: null,
      });
      const { header } = await readBackupHeader(join(dest, files[0]!));
      expect(header).toMatchObject({
        backup_id: result!.backupId,
        clinic_id: fixture.clinicId,
        source_device_id: fixture.device.deviceId,
        key_id: fixture.keyId,
        schema_version: LATEST_SCHEMA_VERSION,
        app_version: '0.1.0-test',
      });

      const audit = await fixture.local.db
        .selectFrom('audit_log')
        .select(['action', 'entity_id'])
        .where('action', '=', 'backup.created')
        .execute();
      expect(audit).toEqual([{ action: 'backup.created', entity_id: result!.backupId }]);
      expect(await verifyAuditChain(fixture.local.db)).toMatchObject({ valid: true });
    });

    it('stores a snapshot that opens with its own key only and holds the data', async () => {
      const { service, dest, fixture } = await setup();
      await service.addDestination('u1', { path: dest });
      await service.run({ kind: 'manual', userId: 'u1' });
      const file = join(dest, readdirSync(dest)[0]!);
      const work = tempDir();
      const { manifest, snapshotFile } = await extractBackup(file, await bmkOf(fixture), work);
      expect(manifest.snapshot_key).not.toBe(TEST_KEY);
      expect(() => openEncryptedRaw(snapshotFile, TEST_KEY)).toThrow();
      const raw = openEncryptedRaw(snapshotFile, manifest.snapshot_key);
      try {
        expect(
          raw.prepare("select value from app_setting where key = 'test.marker'").get(),
        ).toEqual({ value: JSON.stringify(FIXTURE_MARKER) });
        expect(manifest.tables.user_account).toBe(1);
        expect(manifest.audit.valid).toBe(true);
        expect(manifest.audit.heads).toEqual([
          expect.objectContaining({ deviceId: fixture.device.deviceId }),
        ]);
      } finally {
        raw.close();
      }
      // The snapshot file on disk is not a plaintext SQLite database either.
      expect(readFileSync(snapshotFile).includes(Buffer.from(FIXTURE_MARKER))).toBe(false);
    });

    it('writes to every destination and reports a missing one as failed without a partial file', async () => {
      const { service, dest, fixture } = await setup();
      const second = tempDir();
      const gone = tempDir();
      await service.addDestination('u1', { path: dest });
      await service.addDestination('u1', { path: second });
      const g = await service.addDestination('u1', { path: gone });
      rmSync(gone, { recursive: true });
      const results = await service.run({ kind: 'manual', userId: 'u1' });
      expect(results.map((r) => r.status)).toEqual(['verified', 'verified', 'failed']);
      expect(results[2]).toMatchObject({
        destinationId: g.id,
        errorCode: 'destination_unavailable',
      });
      expect(readdirSync(dest)).toHaveLength(1);
      expect(readdirSync(second)).toHaveLength(1);
      expect(existsSync(gone)).toBe(false);
      const failed = await fixture.local.db
        .selectFrom('audit_log')
        .select('details')
        .where('action', '=', 'backup.failed')
        .executeTakeFirstOrThrow();
      expect(JSON.parse(failed.details)).toMatchObject({ error_code: 'destination_unavailable' });
    });

    it('refuses a second run while one is in progress', async () => {
      const { service, dest } = await setup();
      await service.addDestination('u1', { path: dest });
      const first = service.run({ kind: 'manual', userId: 'u1' });
      await expect(service.run({ kind: 'manual', userId: 'u1' })).rejects.toMatchObject({
        code: 'busy',
      });
      await first;
      expect(readdirSync(dest)).toHaveLength(1);
    });

    it('refuses everything once blocked for a restore', async () => {
      const { service, dest } = await setup();
      service.block();
      await expect(service.addDestination('u1', { path: dest })).rejects.toBeInstanceOf(
        BackupError,
      );
      await expect(service.run({ kind: 'manual', userId: 'u1' })).rejects.toMatchObject({
        code: 'blocked',
      });
      expect(await service.runScheduledIfDue()).toBeNull();
    });
  });

  describe('verification of existing backups', () => {
    it('reports verified, damaged and missing files', async () => {
      const { service, dest } = await setup();
      await service.addDestination('u1', { path: dest });
      const [r] = await service.run({ kind: 'manual', userId: 'u1' });
      expect(await service.verify('u1', r!.backupId)).toBe('verified');

      const file = join(dest, readdirSync(dest)[0]!);
      const bytes = readFileSync(file);
      bytes[bytes.length - 100] = bytes[bytes.length - 100]! ^ 0x01;
      writeFileSync(file, bytes);
      expect(await service.verify('u1', r!.backupId)).toBe('damaged');
      expect((await service.history())[0]).toMatchObject({
        status: 'failed',
        errorCode: 'damaged',
      });

      const [r2] = await service.run({ kind: 'manual', userId: 'u1' });
      rmSync(join(dest, (await service.history()).find((h) => h.id === r2!.backupId)!.fileName));
      expect(await service.verify('u1', r2!.backupId)).toBe('missing');
      await expect(service.verify('u1', 'nope')).rejects.toMatchObject({ code: 'not_found' });
    });
  });

  describe('interrupted backups (S18)', () => {
    it('cleans up running records, partial files and work folders at start', async () => {
      const { service, dest, dataDir, fixture } = await setup();
      const d = await service.addDestination('u1', { path: dest });
      await fixture.local.db
        .insertInto('backup_record')
        .values({
          id: '01950000-0000-7000-8000-000000000001',
          destination_id: d.id,
          file_name: 'dcm-backup-20261221T080000Z-00000001.dcmbackup',
          kind: 'scheduled',
          started_at: '2026-12-21T08:00:00.000Z',
          completed_at: null,
          status: 'running',
          size: null,
          sha256: null,
          error_code: null,
          schema_version: '0003_backup',
          key_id: fixture.keyId,
          anchors: '[]',
          verified_at: null,
        })
        .execute();
      writeFileSync(join(dest, 'dcm-backup-20261221T080000Z-00000001.dcmbackup.partial'), 'x');
      // A partial whose record never committed, and an unrelated user file that must stay.
      writeFileSync(join(dest, 'dcm-backup-20261221T070000Z-0000abcd.dcmbackup.partial'), 'x');
      writeFileSync(join(dest, 'notes.txt'), 'keep');
      mkdirSync(join(dataDir, 'backup-work', 'leftover'), { recursive: true });
      writeFileSync(join(dataDir, 'backup-work', 'leftover', 'snapshot.db'), 'x');

      expect(await service.recoverInterrupted()).toBe(1);
      expect(readdirSync(dest)).toEqual(['notes.txt']);
      expect(existsSync(join(dataDir, 'backup-work'))).toBe(false);
      expect((await service.history())[0]).toMatchObject({
        status: 'failed',
        errorCode: 'interrupted',
      });
      expect(await verifyAuditChain(fixture.local.db)).toMatchObject({ valid: true });
    });
  });

  describe('schedule and retention', () => {
    it('runs a scheduled backup once per day after the slot, catching up a missed one', async () => {
      const { service, dest, clock } = await setup();
      await service.addDestination('u1', { path: dest });
      // 09:00 UTC = 10:00 Tunis, before the default 13:00 slot; yesterday's slot was missed.
      expect(await service.runScheduledIfDue()).toHaveLength(1);
      expect(await service.runScheduledIfDue()).toBeNull();
      clock.set(new Date('2026-12-21T11:59:00Z')); // 12:59 Tunis
      expect(await service.runScheduledIfDue()).toBeNull();
      clock.set(new Date('2026-12-21T12:00:00Z')); // 13:00 Tunis
      expect(await service.runScheduledIfDue()).toHaveLength(1);
      clock.set(new Date('2026-12-21T18:00:00Z'));
      expect(await service.runScheduledIfDue()).toBeNull();
      await service.setSchedule('u1', { enabled: false, time: '13:00' });
      clock.set(new Date('2026-12-22T18:00:00Z'));
      expect(await service.runScheduledIfDue()).toBeNull();
      await expect(service.setSchedule('u1', { enabled: true, time: '25:00' })).rejects.toThrow();
    });

    it('retries a failed scheduled backup after an hour', async () => {
      const { service, dest, clock } = await setup();
      const d = await service.addDestination('u1', { path: dest });
      chmodSync(dest, 0o700);
      rmSync(dest, { recursive: true });
      expect((await service.runScheduledIfDue())?.[0]).toMatchObject({ status: 'failed' });
      clock.advance(30 * 60 * 1000);
      expect(await service.runScheduledIfDue()).toBeNull();
      mkdirSync(dest);
      clock.advance(31 * 60 * 1000);
      expect((await service.runScheduledIfDue())?.[0]).toMatchObject({
        destinationId: d.id,
        status: 'verified',
      });
    });

    it('keeps 7 daily, 4 weekly and 12 monthly scheduled backups and never prunes manual ones', async () => {
      const { service, dest, clock } = await setup();
      await service.addDestination('u1', { path: dest });
      await service.run({ kind: 'manual', userId: 'u1' });
      const start = new Date('2026-01-01T12:30:00Z'); // 13:30 Tunis
      for (let day = 0; day < 400; day += 3) {
        clock.set(new Date(start.getTime() + day * 86400000));
        await service.run({ kind: 'scheduled', userId: null });
      }
      const history = await service.history(500);
      const kept = history.filter((h) => h.status === 'verified');
      const files = readdirSync(dest).sort();
      expect(files).toEqual(kept.map((h) => h.fileName).sort());
      expect(kept.filter((h) => h.kind === 'manual')).toHaveLength(1);
      const scheduled = kept.filter((h) => h.kind === 'scheduled');
      // 7 days + older weekly + older monthly, overlapping; bounded by 7 + 4 + 12.
      expect(scheduled.length).toBeGreaterThanOrEqual(12);
      expect(scheduled.length).toBeLessThanOrEqual(23);
      expect(history.filter((h) => h.status === 'pruned').length).toBe(134 - scheduled.length);
      // 134 real encrypted, verified backups: 43 s alone on the Windows runner, more under load.
    }, 180_000);
  });

  it('summarises the state for the dashboard', async () => {
    const { service, dest } = await setup();
    expect(await service.overview()).toMatchObject({
      destinations: 0,
      lastVerifiedAt: null,
      lastAttempt: null,
      schedule: { enabled: true, time: '13:00' },
    });
    await service.addDestination('u1', { path: dest });
    await service.run({ kind: 'manual', userId: 'u1' });
    expect(await service.overview()).toMatchObject({
      destinations: 1,
      availableDestinations: 1,
      lastVerifiedAt: T0.toISOString(),
      lastVerifiedWithCurrentKeyAt: T0.toISOString(),
      lastAttempt: { status: 'verified' },
      running: false,
    });
  });
});
