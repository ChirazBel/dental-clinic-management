/** Patient documents in backups and restores (T3.6). Synthetic data only. */
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type LocalDatabase } from '../db/connection';
import { loadOrCreateDatabaseKey, writeProtectedKeyFile } from '../security/keystore';
import { KdfParamsSchema, WrappedKeySchema } from '../security/recovery-code';
import { listDocuments, readDocument } from '../services/documents';
import { createClinicFixture, type ClinicFixture } from '../test-fixtures/clinic-fixture';
import { addSyntheticDocument } from '../test-fixtures/add-document';
import { syntheticPng } from '../test-fixtures/synthetic-documents';
import { fakeOs, useTempDir } from '../test-utils';
import { BackupService } from './backup-service';
import { documentPart } from './extract';
import {
  bufferSource,
  fileDigest,
  MANIFEST_PART,
  ManifestSchema,
  SNAPSHOT_PART,
  writeBackupFile,
  readBackupManifest,
  type BackupManifest,
} from './format';
import { verifyInstallation } from './installation';
import { applyPendingRestore } from './restore-journal';
import { memoryThrottle, RestoreService } from './restore-service';
import { createSnapshot } from './snapshot';

const access = { os: fakeOs(), allowInsecureDevKey: false };
type Installation = ClinicFixture & { dataDir: string };

describe('patient documents in a backup', () => {
  const tempDir = useTempDir();
  const toClose: LocalDatabase[] = [];
  afterEach(async () => {
    for (const c of toClose.splice(0)) await c.close();
  });

  async function installation(): Promise<Installation> {
    const dataDir = tempDir();
    const keyHex = randomBytes(32).toString('hex');
    await writeProtectedKeyFile({ file: join(dataDir, 'keystore.json'), hex: keyHex, ...access });
    const fixture = await createClinicFixture(dataDir, keyHex);
    toClose.push(fixture.local);
    return { ...fixture, dataDir };
  }

  async function backups(inst: Installation, freeSpace?: () => Promise<number | null>) {
    const dest = tempDir();
    const service = new BackupService({
      db: inst.local.db,
      raw: inst.local.raw,
      dbKeyHex: inst.keyHex,
      dataDir: inst.dataDir,
      device: inst.device,
      appVersion: '0.1.0-test',
      ...(freeSpace ? { freeSpace } : {}),
    });
    await service.addDestination(null, { path: dest });
    const run = async (kind: 'manual' | 'scheduled' = 'manual') => {
      const [result] = await service.run({ kind, userId: null });
      const [record] = await service.history(1);
      return { result: result!, record: record!, file: join(dest, record!.fileName) };
    };
    return { service, dest, run };
  }

  const bmkOf = async (inst: Installation) =>
    Buffer.from(
      (await inst.local.db.selectFrom('recovery_key').select('bmk').executeTakeFirstOrThrow()).bmk,
      'hex',
    );

  const stage = (
    inst: Installation,
    file: string,
    target: string,
    acceptMissingDocuments = false,
  ) =>
    new RestoreService({ dataDir: target, current: null, throttle: memoryThrottle(), ...access }) //
      .stage({
        file,
        recoveryCode: inst.recoveryCode,
        acceptMissingDocuments,
        entryPoint: 'setup',
        userId: null,
      });

  async function start(dataDir: string): Promise<LocalDatabase> {
    const applied = await applyPendingRestore(dataDir, {
      verify: () => verifyInstallation(dataDir, access),
    });
    expect(applied.outcome).toBe('applied');
    const key = await loadOrCreateDatabaseKey({
      file: join(dataDir, 'keystore.json'),
      existingDatabaseFile: join(dataDir, 'clinic.db'),
      ...access,
    });
    const local = await openDatabase({ file: join(dataDir, 'clinic.db'), keyHex: key.hex });
    toClose.push(local);
    return local;
  }

  const stagedDir = (target: string) => {
    const root = join(target, 'restore');
    return join(
      root,
      readdirSync(root).find((name) => name !== 'journal.json')!,
    );
  };
  const stored = (dataDir: string, id: string) => join(dataDir, 'documents', `${id}.dcmdoc`);

  it('brings documents back, readable, on a computer that never had them', async () => {
    const a = await installation();
    const content = syntheticPng(7);
    const { patientId, documentId } = await addSyntheticDocument(a, tempDir(), content);
    const { result, file } = await (await backups(a)).run();
    expect(result).toMatchObject({ status: 'verified', missingDocuments: 0 });
    expect(readFileSync(file).includes(content.subarray(0, 24))).toBe(false);

    const target = tempDir();
    await stage(a, file, target);
    const local = await start(target);
    const documents = await listDocuments(local.db, patientId);
    expect(documents).toEqual(await listDocuments(a.local.db, patientId));
    const read = await readDocument(local.db, join(target, 'documents'), documentId);
    expect(Buffer.from(read.bytes).equals(content)).toBe(true);
  });

  it('replaces the documents of the previous clinic with the database, or puts both back', async () => {
    const a = await installation();
    const inA = await addSyntheticDocument(a, tempDir());
    const { file } = await (await backups(a)).run();
    const b = await installation();
    const inB = await addSyntheticDocument(b, tempDir());
    await b.local.close();

    await stage(a, file, b.dataDir);
    const failed = await applyPendingRestore(b.dataDir, { verify: () => Promise.resolve(false) });
    expect(failed.outcome).toBe('rolled_back');
    expect(readdirSync(join(b.dataDir, 'documents'))).toEqual([`${inB.documentId}.dcmdoc`]);

    await applyPendingRestore(b.dataDir, { verify: () => Promise.resolve(true) });
    await stage(a, file, b.dataDir);
    await start(b.dataDir);
    expect(readdirSync(join(b.dataDir, 'documents'))).toEqual([`${inA.documentId}.dcmdoc`]);
  });

  it('leaves no document behind when a backup without any is restored', async () => {
    const a = await installation();
    const { file } = await (await backups(a)).run();
    const b = await installation();
    await addSyntheticDocument(b, tempDir());
    await b.local.close();
    await stage(a, file, b.dataDir);
    await start(b.dataDir);
    expect(existsSync(join(b.dataDir, 'documents'))).toBe(false);
  });

  it('saves everything else when a document is missing or damaged here, and says so', async () => {
    const a = await installation();
    const kept = await addSyntheticDocument(a, tempDir(), syntheticPng(1));
    const lost = await addSyntheticDocument(a, tempDir(), syntheticPng(2));
    const damaged = await addSyntheticDocument(a, tempDir(), syntheticPng(3));
    rmSync(stored(a.dataDir, lost.documentId));
    const bytes = readFileSync(stored(a.dataDir, damaged.documentId));
    bytes[50]! ^= 1;
    writeFileSync(stored(a.dataDir, damaged.documentId), bytes);

    const b = await backups(a);
    const { result, record, file } = await b.run();
    expect(result).toMatchObject({ status: 'verified', missingDocuments: 2 });
    expect(record.missingDocuments).toBe(2);
    expect((await b.service.overview()).missingDocuments).toBe(2);
    const audit = await a.local.db
      .selectFrom('audit_log')
      .select('details')
      .where('action', '=', 'backup.created')
      .executeTakeFirstOrThrow();
    expect(JSON.parse(audit.details)).toMatchObject({ missing_documents: 2 });

    const target = tempDir();
    await stage(a, file, target);
    const local = await start(target);
    const dir = join(target, 'documents');
    expect((await readDocument(local.db, dir, kept.documentId)).type).toBe('image/png');
    for (const { documentId } of [lost, damaged]) {
      await expect(readDocument(local.db, dir, documentId)).rejects.toMatchObject({
        code: 'document_missing',
      });
    }
  });

  it('refuses a backup whose documents are not those of its database', async () => {
    const a = await installation();
    const { documentId } = await addSyntheticDocument(a, tempDir());
    const good = stored(a.dataDir, documentId);
    const other = join(tempDir(), 'other');
    writeFileSync(other, randomBytes(200));
    const bmk = await bmkOf(a);
    const real = await readBackupManifest((await (await backups(a)).run()).file, bmk);

    const forged = async (name: string, path: string) => {
      const snapshot = await createSnapshot(a.file, a.keyHex, join(tempDir(), 's.db'));
      const digest = await fileDigest(path);
      const manifest: BackupManifest = {
        ...real.manifest,
        snapshot_key: snapshot.snapshotKey,
        tables: snapshot.tables,
        audit: snapshot.audit,
        parts: [
          { name: SNAPSHOT_PART, size: snapshot.size, sha256: snapshot.sha256 },
          { name, ...digest },
        ],
      };
      const bytes = Buffer.from(JSON.stringify(manifest));
      const { backup_id, clinic_id, source_device_id, created_at } = real.header;
      const { app_version, schema_version, key_id, kdf, wrapped_bmk } = real.header;
      const file = join(tempDir(), 'forged.dcmbackup');
      await writeBackupFile(file, {
        header: {
          backup_id,
          clinic_id,
          source_device_id,
          created_at,
          app_version,
          schema_version,
          key_id,
          kdf: KdfParamsSchema.parse(kdf),
          wrapped_bmk: WrappedKeySchema.parse(wrapped_bmk),
        },
        bmk,
        parts: [
          { name: MANIFEST_PART, size: bytes.length, read: () => bufferSource(bytes) },
          {
            name: SNAPSHOT_PART,
            size: snapshot.size,
            read: () => bufferSource(readFileSync(snapshot.file)),
          },
          { name, size: digest.size, read: () => bufferSource(readFileSync(path)) },
        ],
      });
      return file;
    };

    // The helper itself makes a valid backup when nothing is forged.
    await stage(a, await forged(documentPart(documentId), good), tempDir());
    const unknown = '01900000-0000-7000-8000-000000000001';
    for (const [name, path] of [
      [documentPart(documentId), other],
      [documentPart(unknown), good],
      ['documents/x', good],
    ] as const) {
      const target = tempDir();
      await expect(stage(a, await forged(name, path), target)).rejects.toMatchObject({
        code: 'invalid_content',
      });
      expect(readdirSync(target)).toEqual([]);
    }
  });

  it('has room in the manifest for as many documents as a backup may hold', () => {
    const { shape } = ManifestSchema;
    const id = '01900000-0000-7000-8000-000000000001';
    const part = { name: documentPart(id), size: 25 * 1024 * 1024, sha256: 'a'.repeat(64) };
    expect(shape.parts.safeParse([part]).success).toBe(true);
    expect(JSON.stringify(part).length * 100_000).toBeLessThan(31 * 1024 * 1024);
  });

  describe('stored once for all automatic backups (T3.15)', () => {
    const filesIn = (dest: string) =>
      readdirSync(join(dest, 'dcm-documents'), { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => join(e.parentPath, e.name))
        .sort();
    const manifestOf = async (inst: Installation, file: string) =>
      readBackupManifest(file, await bmkOf(inst));

    it('copies a document once, whatever the number of backups, and brings all back', async () => {
      const a = await installation();
      const content = syntheticPng(1);
      const first = await addSyntheticDocument(a, tempDir(), content);
      const b = await backups(a);
      const one = await b.run('scheduled');
      expect(one.result).toMatchObject({ status: 'verified', missingDocuments: 0 });
      const [stored1] = filesIn(b.dest);
      expect(filesIn(b.dest)).toHaveLength(1);
      // An encrypted file with a name that says nothing, not even the id of the document.
      expect(stored1).toMatch(/[/\\]([0-9a-f]{2})[/\\]\1[0-9a-f]{62}\.dcmdoc$/);
      expect(readFileSync(stored1!).includes(content.subarray(0, 24))).toBe(false);
      expect(readFileSync(one.file).includes(first.documentId)).toBe(false);

      const second = await addSyntheticDocument(a, tempDir(), syntheticPng(2));
      const two = await b.run('scheduled');
      expect(filesIn(b.dest)).toHaveLength(2);
      const { header, manifest } = await manifestOf(a, two.file);
      expect([header.format, manifest.format]).toEqual([2, 2]);
      expect(manifest.parts.map((p) => p.name)).toEqual([SNAPSHOT_PART]);
      expect(manifest.documents).toHaveLength(2);

      const target = tempDir();
      await stage(a, two.file, target);
      const local = await start(target);
      for (const { documentId } of [first, second]) {
        const read = await readDocument(local.db, join(target, 'documents'), documentId);
        expect(read.type).toBe('image/png');
      }
    });

    it('keeps a manual backup complete in one file, without the folder', async () => {
      const a = await installation();
      const { documentId } = await addSyntheticDocument(a, tempDir());
      const b = await backups(a);
      const { file } = await b.run('manual');
      expect(readdirSync(b.dest)).toHaveLength(1);
      expect((await manifestOf(a, file)).header.format).toBe(1);
      const target = tempDir();
      await stage(a, file, target);
      expect(readdirSync(join(stagedDir(target), 'documents'))).toEqual([`${documentId}.dcmdoc`]);
    });

    it('repairs a document missing or damaged in the folder at the next automatic backup', async () => {
      const a = await installation();
      await addSyntheticDocument(a, tempDir(), syntheticPng(1));
      await addSyntheticDocument(a, tempDir(), syntheticPng(2));
      const b = await backups(a);
      const { record } = await b.run('scheduled');
      const [damaged, lost] = filesIn(b.dest);
      const good = readFileSync(damaged!);
      const bytes = Buffer.from(good);
      bytes[60]! ^= 1;
      writeFileSync(damaged!, bytes); // same size: only its content tells
      rmSync(lost!);

      expect(await b.service.verify(null, record.id)).toBe('documents_missing');
      expect((await b.service.history(1))[0]).toMatchObject({
        status: 'missing',
        errorCode: 'documents_missing',
      });
      await b.run('scheduled');
      expect(filesIn(b.dest)).toEqual([damaged, lost]);
      expect(readFileSync(damaged!).equals(good)).toBe(true);
      expect(await b.service.verify(null, record.id)).toBe('verified');
    });

    it('restores nothing when documents are missing, unless that is accepted', async () => {
      const a = await installation();
      const kept = await addSyntheticDocument(a, tempDir(), syntheticPng(1));
      const lost = await addSyntheticDocument(a, tempDir(), syntheticPng(2));
      const b = await backups(a);
      const { file } = await b.run('scheduled');
      const lostSha = (await manifestOf(a, file)).manifest.documents!.find(
        (d) => d.id === lost.documentId,
      )!.sha256;
      // Exchanged with another file of the folder: refused by its content.
      const [x, y] = filesIn(b.dest);
      const lostPath = x!.includes(lostSha) ? x! : y!;
      writeFileSync(lostPath, readFileSync(lostPath === x ? y! : x!));

      const target = tempDir();
      await expect(stage(a, file, target)).rejects.toMatchObject({ code: 'documents_missing' });
      expect(readdirSync(target)).toEqual([]);

      await stage(a, file, target, true);
      const local = await start(target);
      const dir = join(target, 'documents');
      expect((await readDocument(local.db, dir, kept.documentId)).type).toBe('image/png');
      await expect(readDocument(local.db, dir, lost.documentId)).rejects.toMatchObject({
        code: 'document_missing',
      });
      const entry = await local.db
        .selectFrom('audit_log')
        .select('details')
        .where('action', '=', 'restore.completed')
        .executeTakeFirstOrThrow();
      expect(JSON.parse(entry.details)).toMatchObject({ missing_documents: 1 });
    });

    it('says when the folder is not next to the file, and works once it is', async () => {
      const a = await installation();
      await addSyntheticDocument(a, tempDir());
      const b = await backups(a);
      const { file } = await b.run('scheduled');
      const elsewhere = tempDir();
      const copy = join(elsewhere, 'copy.dcmbackup');
      writeFileSync(copy, readFileSync(file));
      const target = tempDir();
      const restore = new RestoreService({
        dataDir: target,
        current: null,
        throttle: memoryThrottle(),
        ...access,
      });
      expect((await restore.inspect(copy)).documents).toBe('separate_folder_missing');
      await expect(stage(a, copy, target)).rejects.toMatchObject({ code: 'documents_missing' });
      renameSync(join(b.dest, 'dcm-documents'), join(elsewhere, 'dcm-documents'));
      expect((await restore.inspect(copy)).documents).toBe('separate');
      await stage(a, copy, target);
    });

    it('uses the documents of this computer when the folder has lost them', async () => {
      const a = await installation();
      const { documentId } = await addSyntheticDocument(a, tempDir());
      const b = await backups(a);
      const { file } = await b.run('scheduled');
      rmSync(join(b.dest, 'dcm-documents'), { recursive: true });
      await a.local.close();
      await stage(a, file, a.dataDir);
      const local = await start(a.dataDir);
      const read = await readDocument(local.db, join(a.dataDir, 'documents'), documentId);
      expect(read.type).toBe('image/png');
    });

    it('refuses before writing anything when the disk is too small', async () => {
      const a = await installation();
      await addSyntheticDocument(a, tempDir());
      let free: number | null = 1024 * 1024;
      const b = await backups(a, () => Promise.resolve(free));
      for (const kind of ['manual', 'scheduled'] as const) {
        expect((await b.run(kind)).result).toMatchObject({
          status: 'failed',
          errorCode: 'destination_full',
        });
      }
      expect(readdirSync(b.dest)).toEqual([]);
      free = null; // unknown: tried anyway
      expect((await b.run('scheduled')).result.status).toBe('verified');
    });

    it('needs room only for the documents that are not in the folder yet', async () => {
      const a = await installation();
      const size = 24 * 1024 * 1024;
      const big = Buffer.concat([syntheticPng(1), randomBytes(size)]);
      await addSyntheticDocument(a, tempDir(), big);
      let free = 100 * 1024 * 1024;
      const b = await backups(a, () => Promise.resolve(free));
      expect((await b.run('scheduled')).result.status).toBe('verified');
      free = 30 * 1024 * 1024; // the margin and the database, not the document again
      expect((await b.run('manual')).result.errorCode).toBe('destination_full');
      expect((await b.run('scheduled')).result.status).toBe('verified');
    });

    it('removes copies that a crash interrupted, and never a document', async () => {
      const a = await installation();
      await addSyntheticDocument(a, tempDir());
      const b = await backups(a);
      await b.run('scheduled');
      const before = filesIn(b.dest);
      const folder = join(b.dest, 'dcm-documents');
      writeFileSync(join(folder, `${'a'.repeat(64)}.${'b'.repeat(12)}.partial`), 'x');
      writeFileSync(join(folder, 'autre.partial'), 'not ours');
      await b.service.recoverInterrupted();
      expect(filesIn(b.dest)).toEqual([...before, join(folder, 'autre.partial')].sort());
    });

    it('fails, and leaves no backup, when the folder cannot hold the documents', async () => {
      const a = await installation();
      await addSyntheticDocument(a, tempDir());
      const b = await backups(a);
      writeFileSync(join(b.dest, 'dcm-documents'), 'a file, not a folder');
      expect((await b.run('scheduled')).result.status).toBe('failed');
      expect(readdirSync(b.dest)).toEqual(['dcm-documents']);
    });

    it('refuses a backup that lists documents its database does not describe', async () => {
      const a = await installation();
      const { documentId } = await addSyntheticDocument(a, tempDir());
      const bmk = await bmkOf(a);
      const real = await manifestOf(a, (await (await backups(a)).run('scheduled')).file);
      const [document] = real.manifest.documents!;
      const forged = async (change: Partial<BackupManifest>) => {
        const snapshot = await createSnapshot(a.file, a.keyHex, join(tempDir(), 's.db'));
        const manifest: BackupManifest = {
          ...real.manifest,
          snapshot_key: snapshot.snapshotKey,
          tables: snapshot.tables,
          audit: snapshot.audit,
          parts: [{ name: SNAPSHOT_PART, size: snapshot.size, sha256: snapshot.sha256 }],
          ...change,
        };
        const bytes = Buffer.from(JSON.stringify(manifest));
        const { nonce_prefix: _p, chunk_size: _c, wrapped_dek: _d, ...header } = real.header;
        const folder = tempDir();
        const file = join(folder, 'forged.dcmbackup');
        await writeBackupFile(file, {
          header,
          bmk,
          parts: [
            { name: MANIFEST_PART, size: bytes.length, read: () => bufferSource(bytes) },
            {
              name: SNAPSHOT_PART,
              size: snapshot.size,
              read: () => bufferSource(readFileSync(snapshot.file)),
            },
          ],
        });
        return file;
      };
      // The helper itself makes a valid backup: only the folder is missing.
      await stage(a, await forged({}), tempDir(), true);
      const unknown = '01900000-0000-7000-8000-000000000001';
      for (const change of [
        { documents: [{ ...document!, id: unknown }] },
        { documents: [{ ...document!, sha256: 'a'.repeat(64) }] },
        { documents: [document!, document!] },
        { documents: undefined }, // format 2 always lists them
        { format: 1 as const }, // not the format of the header
      ]) {
        const target = tempDir();
        await expect(stage(a, await forged(change), target, true)).rejects.toMatchObject({
          code: 'invalid_content',
        });
        expect(readdirSync(target)).toEqual([]);
      }
      expect(document!.id).toBe(documentId);
    });

    it('keeps the files of the documents when old backups are removed', async () => {
      const a = await installation();
      await addSyntheticDocument(a, tempDir());
      const dest = tempDir();
      let now = new Date('2026-01-01T12:30:00Z');
      const service = new BackupService({
        db: a.local.db,
        raw: a.local.raw,
        dbKeyHex: a.keyHex,
        dataDir: a.dataDir,
        device: a.device,
        appVersion: '0.1.0-test',
        now: () => now,
      });
      await service.addDestination(null, { path: dest });
      for (let day = 0; day < 10; day++) {
        now = new Date(now.getTime() + 86_400_000);
        await service.run({ kind: 'scheduled', userId: null });
      }
      const history = await service.history();
      expect(history.some((h) => h.status === 'pruned')).toBe(true);
      expect(filesIn(dest)).toHaveLength(1);
      const oldest = history.filter((h) => h.status === 'verified').at(-1)!;
      expect(await service.verify(null, oldest.id)).toBe('verified');
    });
  });
});
