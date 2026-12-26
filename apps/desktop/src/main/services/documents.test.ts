/** Patient documents (T3.6). Synthetic data only. */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import {
  DocumentInputSchema,
  MAX_DOCUMENT_BYTES,
  type DocumentInput,
  type DocumentWithdrawReason,
} from '../../shared/documents';
import { detectDocumentType, removePartialDocuments } from '../documents/store';
import { syntheticPdf, syntheticPng } from '../test-fixtures/synthetic-documents';
import { patientData } from '../test-fixtures/synthetic-patients';
import { useTempDir, useTestDatabase } from '../test-utils';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import {
  addDocument,
  correctDocument,
  listDocuments,
  readDocument,
  withdrawDocument,
} from './documents';
import { createPatient } from './patients';
import type { WriteContext } from './synced-write';

const T0 = new Date('2026-12-21T09:00:00Z').getTime();

describe('patient documents', () => {
  const openDb = useTestDatabase();
  const tempDir = useTempDir();

  async function setup() {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    const dir = join(tempDir(), 'documents');
    const source = tempDir();
    let now = T0;
    const tick = () => new Date((now += 1000));
    const write = <T>(fn: (w: WriteContext) => Promise<T>) =>
      db.transaction().execute((trx) => fn({ trx, device, userId: null, now: tick() }));
    const patient = async (lastName: string) => {
      const created = await write((w) => createPatient(w, patientData({ lastName }), true));
      if (created.status !== 'created') throw new Error('not created');
      return created.patient.id;
    };
    const id = await patient('Trabelsi');
    const chosen = (content: Buffer, name = 'Radio Trabelsi.png') => {
      const path = join(source, name);
      writeFileSync(path, content);
      return path;
    };
    return {
      db,
      dir,
      id,
      patient,
      chosen,
      add: (content: Buffer, input: DocumentInput = {}, patientId = id) =>
        addDocument(
          { db, device, dir, userId: null, now: tick() },
          patientId,
          chosen(content),
          DocumentInputSchema.parse({ category: 'xray_panoramic', ...input }),
        ),
      addPath: (path: string) =>
        addDocument(
          { db, device, dir, userId: null, now: tick() },
          id,
          path,
          DocumentInputSchema.parse({ category: 'other' }),
        ),
      list: () => listDocuments(db, id),
      read: (document: string) => readDocument(db, dir, document),
      correct: (document: string, base: string | null, input: DocumentInput) =>
        write((w) => correctDocument(w, document, base, DocumentInputSchema.parse(input))),
      withdraw: (document: string, base: string | null, reason: DocumentWithdrawReason) =>
        write((w) => withdrawDocument(w, document, base, reason)),
      files: () => (existsSync(dir) ? readdirSync(dir) : []),
    };
  }

  it('stores a document encrypted, and returns exactly the same bytes', async () => {
    const d = await setup();
    const pdf = syntheticPdf('Compte rendu invente');
    const added = await d.add(pdf, {
      category: 'lab',
      title: '  Prothèse   inventée ',
      capturedOn: '2026-12-01',
    });
    expect(added).toMatchObject({
      category: 'lab',
      title: 'Prothèse inventée',
      capturedOn: '2026-12-01',
      type: 'application/pdf',
      size: pdf.length,
      amendmentId: null,
      withdrawn: null,
    });
    expect(await d.list()).toEqual([added]);
    const content = await d.read(added.id);
    expect(content.type).toBe('application/pdf');
    expect(Buffer.from(content.bytes).equals(pdf)).toBe(true);

    expect(d.files()).toEqual([`${added.id}.dcmdoc`]);
    const stored = readFileSync(join(d.dir, d.files()[0]!));
    for (const text of ['%PDF', 'Compte rendu', 'Trabelsi']) {
      expect(stored.includes(Buffer.from(text)), text).toBe(false);
    }
  });

  it('gives every file its own key, which never leaves the database', async () => {
    const d = await setup();
    const a = await d.add(syntheticPng(1));
    await d.add(syntheticPng(2));
    const keys = (await d.db.selectFrom('document_file').select('key_hex').execute()).map(
      (r) => r.key_hex,
    );
    expect(new Set(keys).size).toBe(2);
    const visible = JSON.stringify([
      await d.db.selectFrom('sync_outbox').selectAll().execute(),
      await d.db.selectFrom('audit_log').selectAll().execute(),
      await d.list(),
      (await d.read(a.id)).type,
    ]);
    for (const key of keys) expect(visible).not.toContain(key);
  });

  it('records one event and one audit entry per write, without values in the audit', async () => {
    const d = await setup();
    const { id } = await d.add(syntheticPng(), { title: 'Titre inventé' });
    const corrected = await d.correct(id, null, { category: 'photo', title: 'Autre titre' });
    await d.withdraw(id, corrected.amendmentId, 'wrong_patient');
    const events = await d.db.selectFrom('sync_outbox').selectAll().orderBy('seq').execute();
    expect(events.map((e) => `${e.entity_type}.${e.operation}`)).toEqual([
      'patient.create',
      'document.create',
      'document_amendment.create',
      'document_amendment.create',
    ]);
    const audit = await d.db.selectFrom('audit_log').selectAll().execute();
    expect(audit).toHaveLength(4);
    expect(JSON.stringify(audit)).not.toMatch(/titre|panoramic|photo|wrong_patient|Radio/i);
    expect((await verifyAuditChain(d.db)).valid).toBe(true);
  });

  it('corrects and withdraws by adding records; nothing is changed or deleted', async () => {
    const d = await setup();
    const added = await d.add(syntheticPng(), { title: 'Avant' });
    const corrected = await d.correct(added.id, null, { category: 'photo', title: 'Après' });
    expect(corrected).toMatchObject({ category: 'photo', title: 'Après', withdrawn: null });
    expect(corrected.amended).not.toBeNull();
    // Someone who still looks at the first description cannot overwrite the second.
    await expect(d.correct(added.id, null, { category: 'lab' })).rejects.toMatchObject({
      code: 'stale_version',
    });
    await expect(d.withdraw(added.id, null, 'duplicate')).rejects.toMatchObject({
      code: 'stale_version',
    });
    const withdrawn = await d.withdraw(added.id, corrected.amendmentId, 'entered_in_error');
    expect(withdrawn).toMatchObject({
      title: 'Après',
      withdrawn: { reason: 'entered_in_error' },
    });
    await expect(
      d.correct(added.id, withdrawn.amendmentId, { category: 'lab' }),
    ).rejects.toMatchObject({ code: 'document_withdrawn' });
    expect((await d.read(added.id)).type).toBe('image/png');

    const original = await d.db.selectFrom('document').selectAll().executeTakeFirstOrThrow();
    expect(original).toMatchObject({ category: 'xray_panoramic', title: 'Avant', version: 1 });
    for (const table of ['document', 'document_amendment']) {
      await expect(sql`update ${sql.table(table)} set title = 'x'`.execute(d.db)).rejects.toThrow(
        'append_only',
      );
      await expect(sql`delete from ${sql.table(table)}`.execute(d.db)).rejects.toThrow(
        'append_only',
      );
    }
  });

  it('refuses the same file twice for a patient, unless the first one was withdrawn', async () => {
    const d = await setup();
    const first = await d.add(syntheticPng());
    await expect(d.add(syntheticPng())).rejects.toMatchObject({ code: 'document_exists' });
    expect(d.files()).toEqual([`${first.id}.dcmdoc`]);
    await d.add(syntheticPng(), {}, await d.patient('Gharbi'));
    await d.withdraw(first.id, null, 'wrong_patient');
    await d.add(syntheticPng());
    expect(await d.list()).toHaveLength(2);
  });

  it('decides the type from the content, never from the name', async () => {
    const d = await setup();
    const refused: [string, Buffer | string][] = [
      ['page.png', '<html><script>alert(1)</script></html>'],
      ['dessin.png', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
      ['programme.pdf', Buffer.from('MZ\u0000\u0001')],
      ['vide.jpg', ''],
    ];
    for (const [name, content] of refused) {
      await expect(d.addPath(d.chosen(Buffer.from(content), name))).rejects.toMatchObject({
        code: 'document_type',
      });
    }
    expect(await d.addPath(d.chosen(syntheticPng(), 'image.pdf'))).toMatchObject({
      type: 'image/png',
    });
    expect(detectDocumentType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectDocumentType(Buffer.from('RIFF\u0001\u0001\u0001\u0001WEBPVP8 '))).toBe(
      'image/webp',
    );
  });

  it('refuses a file that is too large, a folder, a missing file and an unknown patient', async () => {
    const d = await setup();
    const large = Buffer.alloc(MAX_DOCUMENT_BYTES + 1);
    syntheticPng().copy(large);
    await expect(d.add(large)).rejects.toMatchObject({ code: 'document_too_large' });
    const folder = join(tempDir(), 'x.png');
    mkdirSync(folder);
    for (const path of [folder, join(folder, 'absent.png')]) {
      await expect(d.addPath(path)).rejects.toMatchObject({ code: 'document_unreadable' });
    }
    await expect(
      d.add(syntheticPng(), {}, '01900000-0000-7000-8000-000000000000'),
    ).rejects.toMatchObject({ code: 'patient_not_found' });
    expect(d.files()).toEqual([]);
  });

  it('leaves neither a file nor a record when recording fails', async () => {
    const d = await setup();
    await sql`create trigger refuse before insert on document_file
      begin select raise(abort, 'test'); end`.execute(d.db);
    await expect(d.add(syntheticPng())).rejects.toThrow('test');
    expect(d.files()).toEqual([]);
    expect(await d.list()).toEqual([]);
  });

  it('refuses a damaged, exchanged or missing file instead of showing something else', async () => {
    const d = await setup();
    const a = await d.add(syntheticPng(1));
    const b = await d.add(syntheticPng(2));
    const path = (id: string) => join(d.dir, `${id}.dcmdoc`);
    const bytes = readFileSync(path(a.id));
    for (const at of [0, 10, 40, bytes.length - 1]) {
      const damaged = Buffer.from(bytes);
      damaged[at]! ^= 1;
      writeFileSync(path(a.id), damaged);
      await expect(d.read(a.id)).rejects.toMatchObject({ code: 'document_damaged' });
    }
    writeFileSync(path(a.id), bytes.subarray(0, 20));
    await expect(d.read(a.id)).rejects.toMatchObject({ code: 'document_damaged' });
    renameSync(path(b.id), path(a.id));
    await expect(d.read(a.id)).rejects.toMatchObject({ code: 'document_damaged' });
    await expect(d.read(b.id)).rejects.toMatchObject({ code: 'document_missing' });
  });

  it('removes only the leftovers of interrupted imports at start', async () => {
    const d = await setup();
    const { id } = await d.add(syntheticPng());
    writeFileSync(join(d.dir, '01900000-0000-7000-8000-000000000001.dcmdoc.partial'), 'x');
    writeFileSync(join(d.dir, 'other.partial'), 'x');
    expect(removePartialDocuments(d.dir)).toBe(1);
    expect(d.files().sort()).toEqual([`${id}.dcmdoc`, 'other.partial'].sort());
    expect(removePartialDocuments(join(d.dir, 'absent'))).toBe(0);
  });

  it('needs a category, and a date that is not in the future', () => {
    const issues = (input: DocumentInput) =>
      DocumentInputSchema.safeParse(input).error?.issues.map((i) => i.message);
    expect(issues({})).toEqual(['field_required']);
    expect(issues({ category: 'photo', capturedOn: '2999-01-01' })).toEqual([
      'document_date_future',
    ]);
    expect(DocumentInputSchema.safeParse({ category: 'x' }).success).toBe(false);
  });
});
