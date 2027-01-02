/** Lost documents brought back from backups (T3.16). Synthetic data only. */
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LocalDatabase } from '../db/connection';
import { verifyAuditChain } from '../services/audit';
import { readDocument } from '../services/documents';
import { addSyntheticDocument } from '../test-fixtures/add-document';
import { createClinicFixture, type ClinicFixture } from '../test-fixtures/clinic-fixture';
import { syntheticPng } from '../test-fixtures/synthetic-documents';
import { useTempDir } from '../test-utils';
import { BackupService } from './backup-service';

type Clinic = ClinicFixture & { dataDir: string; service: BackupService; dest: string };

describe('lost documents', () => {
  const tempDir = useTempDir();
  const toClose: LocalDatabase[] = [];
  afterEach(async () => {
    for (const c of toClose.splice(0)) await c.close();
  });

  async function clinic(): Promise<Clinic> {
    const dataDir = tempDir();
    const fixture = await createClinicFixture(dataDir, randomBytes(32).toString('hex'));
    toClose.push(fixture.local);
    const service = new BackupService({
      db: fixture.local.db,
      raw: fixture.local.raw,
      dbKeyHex: fixture.keyHex,
      dataDir,
      device: fixture.device,
      appVersion: '0.1.0-test',
    });
    const dest = tempDir();
    await service.addDestination(null, { path: dest });
    return { ...fixture, dataDir, service, dest };
  }

  const add = (c: Clinic, seed: number) => addSyntheticDocument(c, tempDir(), syntheticPng(seed));
  const fileOf = (c: Clinic, id: string) => join(c.dataDir, 'documents', `${id}.dcmdoc`);
  const run = async (c: Clinic, kind: 'manual' | 'scheduled') => {
    expect((await c.service.run({ kind, userId: null }))[0]).toMatchObject({ status: 'verified' });
    return join(c.dest, (await c.service.history(1))[0]!.fileName);
  };
  const opens = async (c: Clinic, id: string, seed: number) => {
    const { bytes } = await readDocument(c.local.db, join(c.dataDir, 'documents'), id);
    expect(Buffer.from(bytes).equals(syntheticPng(seed))).toBe(true);
  };
  const lastAudit = async (c: Clinic) => {
    const row = await c.local.db
      .selectFrom('audit_log')
      .selectAll()
      .orderBy('seq', 'desc')
      .executeTakeFirstOrThrow();
    return { action: row.action, entityId: row.entity_id, details: JSON.parse(row.details) };
  };

  it.each(['manual', 'scheduled'] as const)(
    'brings back missing and damaged files from a %s backup, and touches no other',
    async (kind) => {
      const c = await clinic();
      const [gone, bad, good] = [await add(c, 1), await add(c, 2), await add(c, 3)];
      await run(c, kind);
      rmSync(fileOf(c, gone.documentId));
      const bytes = readFileSync(fileOf(c, bad.documentId));
      bytes[40]! ^= 1;
      writeFileSync(fileOf(c, bad.documentId), bytes);
      await expect(opens(c, bad.documentId, 2)).rejects.toMatchObject({ code: 'document_damaged' });

      expect(await c.service.recoverDocuments(null)).toEqual({
        checked: 3,
        missing: 2,
        recovered: 2,
        unavailableFolders: 0,
        unreadableBackups: 0,
      });
      await opens(c, gone.documentId, 1);
      await opens(c, bad.documentId, 2);
      await opens(c, good.documentId, 3);
      expect(readdirSync(join(c.dataDir, 'documents'))).toHaveLength(3);
      expect(await lastAudit(c)).toEqual({
        action: 'backup.documents_recovered',
        entityId: null,
        details: { lost_documents: 2, recovered_documents: 2 },
      });
      expect(await verifyAuditChain(c.local.db)).toMatchObject({ valid: true });

      // Nothing to do any more, and nothing to record.
      const entries = c.local.raw.prepare('select count(*) from audit_log').pluck();
      const before = entries.get();
      expect(await c.service.recoverDocuments(null)).toMatchObject({ checked: 3, missing: 0 });
      expect(entries.get()).toBe(before);
    },
  );

  it('brings back one document only when asked for one', async () => {
    const c = await clinic();
    const [a, b] = [await add(c, 1), await add(c, 2)];
    await run(c, 'manual');
    rmSync(fileOf(c, a.documentId));
    rmSync(fileOf(c, b.documentId));
    expect(await c.service.recoverDocuments(null, { documentId: a.documentId })).toMatchObject({
      checked: 1,
      missing: 1,
      recovered: 1,
    });
    await opens(c, a.documentId, 1);
    expect(existsSync(fileOf(c, b.documentId))).toBe(false);
    expect(await lastAudit(c)).toMatchObject({ entityId: a.documentId });
    await expect(
      c.service.recoverDocuments(null, { documentId: '01900000-0000-7000-8000-000000000001' }),
    ).rejects.toMatchObject({ code: 'document_not_found' });
  });

  it('passes over damaged backups and altered copies, and uses an older one', async () => {
    const c = await clinic();
    const { documentId } = await add(c, 1);
    const older = await run(c, 'manual');
    await run(c, 'scheduled');
    const newest = join(c.dest, 'dcm-backup-29991231T000000Z-00000000.dcmbackup');
    copyFileSync(older, newest);
    truncateSync(newest, readFileSync(newest).length - 50);
    writeFileSync(join(c.dest, 'dcm-backup-29991231T000001Z-00000000.dcmbackup'), 'junk');
    // The copy next to the automatic backup was replaced by another file of the same size.
    const folder = join(c.dest, 'dcm-documents');
    const copy = join(
      folder,
      readdirSync(folder, { recursive: true })
        .map(String)
        .find((f) => f.endsWith('.dcmdoc'))!,
    );
    writeFileSync(copy, Buffer.alloc(readFileSync(copy).length, 7));
    rmSync(fileOf(c, documentId));

    const result = await c.service.recoverDocuments(null);
    expect(result).toMatchObject({ missing: 1, recovered: 1 });
    expect(result.unreadableBackups).toBeGreaterThanOrEqual(1);
    await opens(c, documentId, 1);
  });

  it('says what it could not find, and which folders it could not read', async () => {
    const c = await clinic();
    await run(c, 'manual');
    const { documentId } = await add(c, 1); // after the only backup
    rmSync(fileOf(c, documentId));
    expect(await c.service.recoverDocuments(null)).toMatchObject({
      missing: 1,
      recovered: 0,
      unavailableFolders: 0,
    });
    expect(await lastAudit(c)).toMatchObject({
      details: { lost_documents: 1, recovered_documents: 0 },
    });
    renameSync(c.dest, `${c.dest}-away`);
    expect(await c.service.recoverDocuments(null)).toMatchObject({
      recovered: 0,
      unavailableFolders: 1,
    });
    renameSync(`${c.dest}-away`, c.dest);
  });

  it.each(['manual', 'scheduled'] as const)(
    'searches a chosen %s backup kept elsewhere, made with a retired recovery code',
    async (kind) => {
      const c = await clinic();
      const { documentId } = await add(c, 1);
      const elsewhere = `${c.dest}-usb`;
      const name = (await run(c, kind)).slice(c.dest.length + 1);
      await c.local.db
        .updateTable('recovery_key')
        .set({ retired_at: '2027-01-01T00:00:00.000Z' })
        .execute();
      renameSync(c.dest, elsewhere);
      mkdirSync(c.dest);
      rmSync(fileOf(c, documentId));
      expect(await c.service.recoverDocuments(null)).toMatchObject({ recovered: 0 });
      const file = join(elsewhere, name);
      expect(await c.service.recoverDocuments(null, { file })).toMatchObject({ recovered: 1 });
      await opens(c, documentId, 1);
      rmSync(elsewhere, { recursive: true });
    },
  );

  it('refuses a chosen file that is not a backup of this clinic', async () => {
    const [a, b] = [await clinic(), await clinic()];
    await add(b, 1);
    const foreign = await run(b, 'manual');
    const { documentId } = await add(a, 2);
    rmSync(fileOf(a, documentId));
    const junk = join(tempDir(), 'x.dcmbackup');
    writeFileSync(junk, 'not a backup, whatever its name says');
    for (const [file, code] of [
      [foreign, 'backup_not_ours'],
      [junk, 'not_a_backup'],
      [tempDir(), 'not_a_backup'],
      [join(tempDir(), 'gone.dcmbackup'), 'file_not_found'],
    ] as const) {
      await expect(a.service.recoverDocuments(null, { file })).rejects.toMatchObject({ code });
    }
    expect(existsSync(fileOf(a, documentId))).toBe(false);
    // In a shared folder, another clinic's backups are simply not ours.
    copyFileSync(foreign, join(a.dest, foreign.slice(b.dest.length + 1)));
    expect(await a.service.recoverDocuments(null)).toMatchObject({
      recovered: 0,
      unreadableBackups: 0,
    });
  });

  it('does not run beside a backup, nor once a restore is staged', async () => {
    const c = await clinic();
    await add(c, 1);
    const backup = c.service.run({ kind: 'manual', userId: null });
    await expect(c.service.recoverDocuments(null)).rejects.toMatchObject({ code: 'busy' });
    await backup;
    const search = c.service.recoverDocuments(null);
    await expect(c.service.run({ kind: 'manual', userId: null })).rejects.toMatchObject({
      code: 'busy',
    });
    await search;
    c.service.block();
    expect(() => c.service.recoverDocuments(null)).toThrow(
      expect.objectContaining({ code: 'blocked' }),
    );
  });
});
