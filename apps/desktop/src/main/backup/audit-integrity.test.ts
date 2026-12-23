import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appendAudit, hashAuditEntry } from '../services/audit';
import { createClinicFixture, type ClinicFixture } from '../test-fixtures/clinic-fixture';
import { TEST_KEY, useTempDir } from '../test-utils';
import { anchorsDigest, recordAuditVerification, verifyAuditIntegrity } from './audit-integrity';
import { BackupService } from './backup-service';

const T0 = new Date('2026-12-21T09:00:00Z');

describe('audit integrity (T2.10)', { timeout: 60_000 }, () => {
  const tempDir = useTempDir();
  const open: ClinicFixture[] = [];
  afterEach(async () => {
    for (const f of open.splice(0)) await f.local.close();
  });

  async function setup() {
    const dataDir = tempDir();
    const fixture = await createClinicFixture(dataDir, TEST_KEY, T0);
    open.push(fixture);
    let now = T0.getTime();
    const service = new BackupService({
      db: fixture.local.db,
      raw: fixture.local.raw,
      dbKeyHex: TEST_KEY,
      dataDir,
      device: fixture.device,
      appVersion: '0.1.0-test',
      now: () => new Date(now),
    });
    const dest = tempDir();
    await service.addDestination(null, { path: dest, label: 'USB' });
    const { db } = fixture.local;
    const event = async (n: number) => {
      now += 60_000;
      await db.transaction().execute(async (trx) =>
        appendAudit(
          trx,
          {
            deviceId: fixture.device.deviceId,
            hlc: await fixture.device.nextHlc(trx),
            now: new Date(now),
          },
          { action: 'auth.login', userId: null, details: { n } },
        ),
      );
    };
    const backup = async () => {
      now += 60_000;
      const [result] = await service.run({ kind: 'manual', userId: null });
      expect(result?.status).toBe('verified');
      return result!.backupId;
    };
    /** One backup to every folder, whatever happens in each (a folder may be unplugged). */
    const backupAll = async () => {
      now += 60_000;
      return service.run({ kind: 'manual', userId: null });
    };
    const verify = () => verifyAuditIntegrity(db, { now: new Date(now) });
    const bypass = () =>
      fixture.local.raw.exec('drop trigger audit_log_no_update; drop trigger audit_log_no_delete;');
    const maxSeq = () =>
      (fixture.local.raw.prepare('select max(seq) as s from audit_log').get() as { s: number }).s;
    return { fixture, db, dest, service, event, backup, backupAll, verify, bypass, maxSeq };
  }

  it('is intact but unconfirmed before any backup exists', async () => {
    const { event, verify } = await setup();
    await event(1);
    expect(await verify()).toMatchObject({
      status: 'intact_unconfirmed',
      problem: null,
      unconfirmedReason: 'no_backups',
      attention: [],
      files: { checked: 0, confirmed: 0, damaged: 0, missing: 0, ignored: 0 },
      newestRecordedAt: null,
    });
  });

  it('confirms the log against the anchors inside the newest backup files', async () => {
    const { db, event, backup, verify } = await setup();
    await event(1);
    await backup();
    await event(2);
    const second = await backup();
    await event(3);
    const result = await verify();
    const started = await db
      .selectFrom('backup_record')
      .select('started_at')
      .where('id', '=', second)
      .executeTakeFirstOrThrow();
    expect(result).toMatchObject({
      status: 'intact',
      problem: null,
      unconfirmedReason: null,
      devices: 1,
      attention: [],
      files: { checked: 2, confirmed: 2, damaged: 0, missing: 0, ignored: 0 },
      folders: { reachable: 1, unreachable: 0 },
      confirmedUpTo: started.started_at,
      newestRecordedAt: started.started_at,
    });
    expect(result.anchors).toBeGreaterThanOrEqual(2);
    expect(result.entries).toBeGreaterThan(5);
  });

  it('pins each backup’s anchors in its backup.created entry', async () => {
    const { db, backup } = await setup();
    const id = await backup();
    const [record, entry] = await Promise.all([
      db
        .selectFrom('backup_record')
        .select('anchors')
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
      db
        .selectFrom('audit_log')
        .select('details')
        .where('action', '=', 'backup.created')
        .where('entity_id', '=', id)
        .executeTakeFirstOrThrow(),
    ]);
    const digest = (JSON.parse(entry.details) as { anchors_sha256: string }).anchors_sha256;
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).toBe(anchorsDigest(JSON.parse(record.anchors)));
  });

  it('says when no backup folder could be reached (disk unplugged)', async () => {
    const { dest, event, backup, verify } = await setup();
    await backup();
    await event(1);
    const away = `${dest}-unplugged`;
    renameSync(dest, away);
    const result = await verify();
    renameSync(away, dest);
    expect(result).toMatchObject({
      status: 'intact_unconfirmed',
      unconfirmedReason: 'files_unavailable',
      attention: [],
      files: { confirmed: 0, damaged: 0, missing: 0 },
      folders: { reachable: 0, unreachable: 1 },
    });
  });

  it('detects a modified entry (tampering)', async () => {
    const { fixture, event, backup, verify, bypass } = await setup();
    await event(1);
    await backup();
    await event(2);
    bypass();
    fixture.local.raw.exec(`update audit_log set details = '{"n":42}' where action = 'auth.login'`);
    const result = await verify();
    expect(result).toMatchObject({
      status: 'broken',
      problem: 'hash_mismatch',
      deviceId: fixture.device.deviceId,
    });
    expect(result.brokenAt?.seq).toBeGreaterThan(0);
    expect(result.brokenAt?.occurredAt).toMatch(/^2026-12-21T/);
  });

  it('detects a deleted entry in the middle of the log (deletion)', async () => {
    const { fixture, event, backup, verify, bypass } = await setup();
    await event(1);
    await event(2);
    await backup();
    bypass();
    fixture.local.raw.exec(
      `delete from audit_log where seq = (select min(seq) from audit_log where action = 'auth.login')`,
    );
    expect(await verify()).toMatchObject({ status: 'broken', problem: 'broken_link' });
  });

  it('detects the newest entries being cut off before a backup (truncation)', async () => {
    const { fixture, event, backup, verify, bypass, maxSeq } = await setup();
    await event(1);
    const before = maxSeq();
    await event(2);
    await event(3);
    await backup();
    bypass();
    // Cut the log back to before the backup, and remove the backup's own records so that
    // nothing in the database refers to it any more: only the file on the disk remembers.
    fixture.local.raw.exec(`delete from audit_log where seq > ${before}`);
    fixture.local.raw.exec('delete from backup_record');
    expect(await verify()).toMatchObject({ status: 'broken', problem: 'anchor_missing' });
  });

  it('detects a truncation that also removed the backup’s audit entry', async () => {
    const { fixture, event, backup, verify, bypass } = await setup();
    await event(1);
    await backup();
    bypass();
    fixture.local.raw.exec(`delete from audit_log where action = 'backup.created'`);
    expect(await verify()).toMatchObject({ status: 'broken', problem: 'backup_entry_missing' });
  });

  it('detects a deleted backup record (its file and its audit entry remain)', async () => {
    const { fixture, backup, verify } = await setup();
    await backup();
    fixture.local.raw.exec('delete from backup_record');
    expect(await verify()).toMatchObject({ status: 'broken', problem: 'backup_record_missing' });
  });

  it('detects a deleted backup record even when its audit entry was removed too', async () => {
    const { fixture, event, backup, verify, bypass } = await setup();
    await backup();
    await event(1);
    bypass();
    // The attacker removes the record and its entry but the chain stays linked: they rebuild
    // it entry by entry from the gap (hashes recomputed).
    fixture.local.raw.exec('delete from backup_record;');
    rebuildChain(fixture, (row) => row['action'] !== 'backup.created');
    // The rebuilt chain is internally consistent, and the entries before the backup hash as
    // before. What gives it away is the authenticated backup file on the disk: made by this
    // database, and unknown to it.
    expect(await verify()).toMatchObject({ status: 'broken', problem: 'backup_record_missing' });
  });

  it('detects rewritten anchors in a backup record (against its audit entry)', async () => {
    const { db, event, backup, verify } = await setup();
    await event(1);
    const id = await backup();
    await db.updateTable('backup_record').set({ anchors: '[]' }).where('id', '=', id).execute();
    expect(await verify()).toMatchObject({ status: 'broken', problem: 'anchor_record_mismatch' });
  });

  it('detects rewritten anchors against the backup file when the entry has no digest', async () => {
    const { fixture, db, event, backup, verify, bypass } = await setup();
    await event(1);
    const id = await backup();
    // An entry written before the digest existed (PR 2b): only the file can tell.
    bypass();
    const row = fixture.local.raw
      .prepare(`select * from audit_log where action = 'backup.created'`)
      .get() as { seq: number; details: string };
    const details = JSON.parse(row.details) as Record<string, unknown>;
    delete details['anchors_sha256'];
    // Re-hash the whole chain from that entry so that only the anchors question remains.
    rehashFrom(fixture, row.seq, JSON.stringify(details));
    await db.updateTable('backup_record').set({ anchors: '[]' }).where('id', '=', id).execute();
    expect(await verify()).toMatchObject({ status: 'broken', problem: 'anchor_record_mismatch' });
  });

  it('reports unreadable anchors in a backup record', async () => {
    const { db, backup, verify } = await setup();
    const id = await backup();
    await db
      .updateTable('backup_record')
      .set({ anchors: '[{"deviceId":"x"}]' })
      .where('id', '=', id)
      .execute();
    expect(await verify()).toMatchObject({ status: 'broken', problem: 'anchor_record_invalid' });
  });

  it('reports a damaged backup file as needing attention, not as a broken log', async () => {
    const { dest, event, backup, verify } = await setup();
    await event(1);
    await backup();
    const [name] = readdirSync(dest);
    const file = join(dest, name!);
    const bytes = readFileSync(file);
    // A small backup is a single chunk: its tag no longer authenticates the manifest.
    bytes[bytes.length - 1]! ^= 0xff;
    writeFileSync(file, bytes);
    expect(await verify()).toMatchObject({
      status: 'attention',
      problem: null,
      attention: ['damaged_files'],
      files: { checked: 1, confirmed: 0, damaged: 1 },
    });
  });

  it('ignores backup files of another installation and of a replaced timeline', async () => {
    const other = await setup();
    await other.backup();
    const { dest, event, backup, verify } = await setup();
    await event(1);
    await backup();
    // A backup file of another clinic copied into this clinic's folder.
    for (const name of readdirSync(other.dest)) {
      writeFileSync(
        join(dest, name.replace(/^dcm-backup-\d{8}/, 'dcm-backup-20991231')),
        readFileSync(join(other.dest, name)),
      );
    }
    expect(await verify()).toMatchObject({
      status: 'intact',
      files: { confirmed: 1, ignored: 1 },
    });
  });

  it('ignores newer backups of the timeline a restore abandoned', async () => {
    const { fixture, db, backup, verify, bypass } = await setup();
    const restored = await backup();
    const later = await backup();
    // The database as a restore of the first backup would leave it: it never knew the second
    // backup (no record, no entry), and it recorded which backup it came from.
    bypass();
    await db.deleteFrom('backup_record').where('id', '=', later).execute();
    rebuildChain(fixture, (row) => row['entity_id'] !== later);
    await db.transaction().execute(async (trx) =>
      appendAudit(
        trx,
        { deviceId: fixture.device.deviceId, hlc: await fixture.device.nextHlc(trx), now: T0 },
        {
          action: 'restore.completed',
          userId: null,
          entityType: 'backup',
          entityId: restored,
          details: {
            previous_device_id: '01900000-0000-7000-8000-0000000000ee',
            source_device_id: fixture.device.deviceId,
          },
        },
      ),
    );
    expect(await verify()).toMatchObject({ status: 'intact', files: { confirmed: 1 } });
  });

  // --- Review findings H1/H2 (2026-12-22) -------------------------------------------------------

  it('reads every folder: a reconnected disk exposes a log cut off while it was away (H1)', async () => {
    const { fixture, dest, service, event, backup, backupAll, verify, bypass, maxSeq } =
      await setup();
    const diskB = tempDir();
    await service.addDestination(null, { path: diskB, label: 'Rotation disk' });
    await event(1);
    const cut = maxSeq();
    await event(2);
    await backup(); // to disk A and disk B
    const away = `${diskB}-in-the-safe`;
    renameSync(diskB, away);
    // The attacker cuts the log back, removes every trace of that backup from the database
    // (records and, with the cut, its backup.created entry) and deletes its file on disk A.
    bypass();
    fixture.local.raw.exec(`delete from audit_log where seq > ${cut}`);
    fixture.local.raw.exec('delete from backup_record');
    for (const name of readdirSync(dest)) rmSync(join(dest, name));
    // Three newer backups on disk A; disk B is away, so its attempts fail.
    for (const n of [3, 4, 5]) {
      await event(n);
      const results = await backupAll();
      expect(results.map((r) => r.status).sort()).toEqual(['failed', 'verified']);
    }
    // Nothing on this computer contradicts the cut-off log (documented limit).
    expect((await verify()).status).not.toBe('broken');
    // Disk B comes back: its genuine file, older than the three on disk A, is read, and its
    // authenticated anchors are not in the log any more.
    renameSync(away, diskB);
    expect(await verify()).toMatchObject({
      status: 'broken',
      problem: 'anchor_missing',
      files: { confirmed: 3 },
      folders: { reachable: 2, unreachable: 0 },
    });
  });

  it('never calls a damaged newest backup intact, even when older ones agree (H2)', async () => {
    const { dest, event, backup, verify } = await setup();
    await event(1);
    await backup();
    await event(2);
    await backup();
    const newest = readdirSync(dest).sort().at(-1)!;
    const bytes = readFileSync(join(dest, newest));
    bytes[bytes.length - 1]! ^= 0xff;
    writeFileSync(join(dest, newest), bytes);
    expect(await verify()).toMatchObject({
      status: 'attention',
      attention: ['damaged_files'],
      files: { confirmed: 1, damaged: 1, missing: 0 },
    });
  });

  it('reports a backup file whose header cannot be read as damaged, not missing (H2)', async () => {
    const { dest, backup, verify } = await setup();
    await backup();
    const [name] = readdirSync(dest);
    writeFileSync(join(dest, name!), Buffer.from('not a backup any more'));
    expect(await verify()).toMatchObject({
      status: 'attention',
      attention: ['damaged_files'],
      files: { confirmed: 0, damaged: 1, missing: 0 },
    });
  });

  it('reports an older backup renamed to the newest one’s name as damaged (H2)', async () => {
    const { dest, event, backup, verify } = await setup();
    await event(1);
    await backup();
    await event(2);
    await backup();
    const [older, newest] = readdirSync(dest).sort();
    rmSync(join(dest, newest!));
    renameSync(join(dest, older!), join(dest, newest!));
    const result = await verify();
    expect(result.status).toBe('attention');
    expect(result.attention).toContain('damaged_files');
  });

  it('distinguishes a backup deleted from a connected folder from an unplugged disk (H2)', async () => {
    const { dest, event, backup, verify } = await setup();
    await event(1);
    await backup();
    await event(2);
    await backup();
    rmSync(join(dest, readdirSync(dest).sort().at(-1)!));
    expect(await verify()).toMatchObject({
      status: 'attention',
      attention: ['missing_files'],
      files: { confirmed: 1, damaged: 0, missing: 1 },
      folders: { reachable: 1, unreachable: 0 },
    });
  });

  it('a truncation hidden by damaging the newest backup is not intact (H2)', async () => {
    const { fixture, dest, event, backup, verify, bypass, maxSeq } = await setup();
    await event(1);
    await backup();
    await event(2);
    const cut = maxSeq();
    await event(3);
    await backup();
    // Cut the log, remove the newest backup's record, and damage its file instead of deleting it.
    bypass();
    fixture.local.raw.exec(`delete from audit_log where seq > ${cut}`);
    fixture.local.raw.exec(
      'delete from backup_record where started_at = (select max(started_at) from backup_record)',
    );
    const newest = readdirSync(dest).sort().at(-1)!;
    const bytes = readFileSync(join(dest, newest));
    bytes[bytes.length - 1]! ^= 0xff;
    writeFileSync(join(dest, newest), bytes);
    const result = await verify();
    expect(result.status).toBe('attention');
    expect(result.files).toMatchObject({ confirmed: 1, damaged: 1 });
  });

  it('cannot see a truncation whose every local trace was removed (documented limit)', async () => {
    const { fixture, db, dest, event, backup, verify, bypass, maxSeq } = await setup();
    await event(1);
    const first = await backup();
    await event(2);
    const cut = maxSeq();
    await event(3);
    await backup();
    bypass();
    fixture.local.raw.exec(`delete from audit_log where seq > ${cut}`);
    fixture.local.raw.exec(
      'delete from backup_record where started_at = (select max(started_at) from backup_record)',
    );
    rmSync(join(dest, readdirSync(dest).sort().at(-1)!));
    const { started_at } = await db
      .selectFrom('backup_record')
      .select('started_at')
      .where('id', '=', first)
      .executeTakeFirstOrThrow();
    // Only an anchor kept off this computer can reveal this (SECURITY_REVIEW §4e): the result
    // says what it rests on, the newest backup known to the trail and the newest confirmed.
    expect(await verify()).toMatchObject({
      status: 'intact',
      newestRecordedAt: started_at,
      confirmedUpTo: started_at,
    });
  });

  it('shows the newest backup in the trail separately from the newest confirmed one (H2)', async () => {
    const { db, dest, event, backup, verify } = await setup();
    await event(1);
    const first = await backup();
    const away = `${dest}-unplugged`;
    renameSync(dest, away);
    await event(2);
    // The only backup folder is unplugged: nothing confirms the log, and the result says which
    // backup the trail knows of.
    const result = await verify();
    renameSync(away, dest);
    expect(result).toMatchObject({ status: 'intact_unconfirmed', confirmedUpTo: null });
    const { started_at } = await db
      .selectFrom('backup_record')
      .select('started_at')
      .where('id', '=', first)
      .executeTakeFirstOrThrow();
    expect(result.newestRecordedAt).toBe(started_at);
  });

  it('does not let invalid or foreign files take the place of this installation’s files', async () => {
    const other = await setup();
    await other.backup();
    const { dest, event, backup, verify } = await setup();
    await event(1);
    await backup();
    const [foreign] = readdirSync(other.dest);
    for (const suffix of ['aaaaaaaa', 'bbbbbbbb', 'cccccccc']) {
      // Newer names than this clinic's backup: three of another clinic, three of rubbish.
      writeFileSync(
        join(dest, `dcm-backup-20991231T000000Z-${suffix}.dcmbackup`),
        readFileSync(join(other.dest, foreign!)),
      );
      writeFileSync(
        join(dest, `dcm-backup-20991230T000000Z-${suffix}.dcmbackup`),
        Buffer.from('rubbish'),
      );
    }
    expect(await verify()).toMatchObject({
      status: 'intact',
      files: { confirmed: 1, damaged: 0, ignored: 6 },
    });
  });

  it.skipIf(process.platform === 'win32')(
    'skips a pipe or a link named like a backup instead of waiting on it (L1)',
    async () => {
      const { dest, backup, verify } = await setup();
      await backup();
      execFileSync('mkfifo', [join(dest, 'dcm-backup-20991231T000000Z-ffffffff.dcmbackup')]);
      symlinkSync('/dev/zero', join(dest, 'dcm-backup-20991231T000001Z-eeeeeeee.dcmbackup'));
      expect(await verify()).toMatchObject({
        status: 'intact',
        files: { confirmed: 1, ignored: 2 },
      });
    },
  );

  it('detects two entries swapped in place (reordering)', async () => {
    const { fixture, event, backup, verify, bypass } = await setup();
    await event(1);
    await event(2);
    await backup();
    bypass();
    const [a, b] = fixture.local.raw
      .prepare(`select seq from audit_log where action = 'auth.login' order by seq`)
      .all() as { seq: number }[];
    fixture.local.raw.exec(
      `update audit_log set seq = -1 where seq = ${a!.seq};
       update audit_log set seq = ${a!.seq} where seq = ${b!.seq};
       update audit_log set seq = ${b!.seq} where seq = -1;`,
    );
    expect(await verify()).toMatchObject({ status: 'broken', problem: 'broken_link' });
  });

  it('records a verification as audit.verified with codes and counts only', async () => {
    const { fixture, db, backup, verify } = await setup();
    await backup();
    const result = await verify();
    await recordAuditVerification(db, fixture.device, null, result, new Date());
    const entry = await db
      .selectFrom('audit_log')
      .select(['details', 'user_id'])
      .where('action', '=', 'audit.verified')
      .executeTakeFirstOrThrow();
    const details = JSON.parse(entry.details) as Record<string, unknown>;
    expect(Object.keys(details).sort()).toEqual(
      [
        'anchors',
        'devices',
        'entries',
        'files_confirmed',
        'files_damaged',
        'files_missing',
        'folders_unreachable',
        'result',
      ].sort(),
    );
    expect(details['result']).toBe('intact');
    expect(Object.values(details).every((v) => typeof v === 'number' || v === 'intact')).toBe(true);
    // The verification itself extends the chain and keeps it intact.
    expect((await verify()).status).toBe('intact');
  });

  it('never returns a hash, a key or the backup master key', async () => {
    const { fixture, db, event, backup, verify } = await setup();
    await event(1);
    await backup();
    const secrets = [
      TEST_KEY,
      ...(await db.selectFrom('recovery_key').select(['bmk', 'wrapped_bmk']).execute()).flatMap(
        (r) => [r.bmk, r.wrapped_bmk],
      ),
      ...(await db.selectFrom('audit_log').select('hash').execute()).map((r) => r.hash),
      fixture.recoveryCode,
    ];
    const text = JSON.stringify(await verify());
    for (const secret of secrets) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/[0-9a-f]{64}/);
  });
});

/** Rewrites one entry's details and re-hashes the chain from it (an attacker with the key). */
function rehashFrom(fixture: ClinicFixture, seq: number, details: string): void {
  const raw = fixture.local.raw;
  const rows = raw
    .prepare('select * from audit_log where device_id = ? and seq >= ? order by seq')
    .all(fixture.device.deviceId, seq) as Record<string, string | number | null>[];
  let prev = (
    raw
      .prepare(
        'select hash from audit_log where device_id = ? and seq < ? order by seq desc limit 1',
      )
      .get(fixture.device.deviceId, seq) as { hash: string } | undefined
  )?.hash;
  prev ??= '0'.repeat(64);
  for (const row of rows) {
    const fields = {
      id: row['id'] as string,
      occurred_at: row['occurred_at'] as string,
      hlc: row['hlc'] as string,
      device_id: row['device_id'] as string,
      user_id: row['user_id'] as string | null,
      action: row['action'] as string,
      entity_type: row['entity_type'] as string | null,
      entity_id: row['entity_id'] as string | null,
      details: row['seq'] === seq ? details : (row['details'] as string),
      prev_hash: prev,
    };
    prev = hashAuditEntry(fields);
    raw
      .prepare('update audit_log set details = ?, prev_hash = ?, hash = ? where seq = ?')
      .run(fields.details, fields.prev_hash, prev, row['seq']);
  }
}

/** Rebuilds the whole log from the entries `keep` accepts, with recomputed hashes. */
function rebuildChain(
  fixture: ClinicFixture,
  keep: (row: Record<string, string | number | null>) => boolean,
): void {
  const raw = fixture.local.raw;
  const rows = raw.prepare('select * from audit_log order by seq').all() as Record<
    string,
    string | number | null
  >[];
  raw.exec('delete from audit_log');
  const prev = new Map<string, string>();
  for (const row of rows.filter(keep)) {
    const device = row['device_id'] as string;
    const fields = {
      id: row['id'] as string,
      occurred_at: row['occurred_at'] as string,
      hlc: row['hlc'] as string,
      device_id: device,
      user_id: row['user_id'] as string | null,
      action: row['action'] as string,
      entity_type: row['entity_type'] as string | null,
      entity_id: row['entity_id'] as string | null,
      details: row['details'] as string,
      prev_hash: prev.get(device) ?? '0'.repeat(64),
    };
    const hash = hashAuditEntry(fields);
    prev.set(device, hash);
    raw
      .prepare(
        `insert into audit_log (id, occurred_at, hlc, device_id, user_id, action, entity_type, entity_id, details, prev_hash, hash)
         values (@id, @occurred_at, @hlc, @device_id, @user_id, @action, @entity_type, @entity_id, @details, @prev_hash, @hash)`,
      )
      .run({ ...fields, hash });
  }
}
