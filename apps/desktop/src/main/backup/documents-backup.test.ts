/** Patient documents in backups and restores (T3.6). Synthetic data only. */
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

  async function backups(inst: Installation) {
    const dest = tempDir();
    const service = new BackupService({
      db: inst.local.db,
      raw: inst.local.raw,
      dbKeyHex: inst.keyHex,
      dataDir: inst.dataDir,
      device: inst.device,
      appVersion: '0.1.0-test',
    });
    await service.addDestination(null, { path: dest });
    const run = async () => {
      const [result] = await service.run({ kind: 'manual', userId: null });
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

  const stage = (inst: Installation, file: string, target: string) =>
    new RestoreService({ dataDir: target, current: null, throttle: memoryThrottle(), ...access }) //
      .stage({ file, recoveryCode: inst.recoveryCode, entryPoint: 'setup', userId: null });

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
});
