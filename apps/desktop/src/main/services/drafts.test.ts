/** Drafts of clinical forms (T4.9). Synthetic data only. */
import { describe, expect, it } from 'vitest';
import { DraftInputSchema, type DraftInput } from '../../shared/drafts';
import { ExamInputSchema } from '../../shared/exams';
import { patientData } from '../test-fixtures/synthetic-patients';
import { useTestDatabase } from '../test-utils';
import { createUser } from './accounts';
import { DeviceContext } from './device';
import { discardDraft, listDrafts, saveDraft } from './drafts';
import { recordExam } from './exams';
import { addNote } from './notes';
import { createPatient, getPatient, mergePatients, separateFile } from './patients';
import type { WriteContext } from './synced-write';

const MISSING = '01900000-0000-7000-8000-0000000000ff';
const EXAM = {
  ...{ complaint: 'Douleur ', extraoral: '', softTissues: '', periodontal: '', occlusion: '' },
  ...{ conclusion: '', hygiene: '' as const, examinedOn: '2026-06-22', examinedBy: '' },
};

describe('drafts', () => {
  const openDb = useTestDatabase();

  async function setup() {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    let now = Date.parse('2026-06-22T06:00:00Z');
    const write = <T>(fn: (w: WriteContext) => Promise<T>) =>
      db
        .transaction()
        .execute((trx) => fn({ trx, device, userId: null, now: new Date((now += 1000)) }));
    const user = (username: string) =>
      write((w) =>
        createUser(w, {
          username,
          displayName: username,
          password: 'olivier-sable-nuage',
          roles: ['dentist'],
          mustChangePassword: false,
        }),
      );
    const patient = async () => {
      const result = await write((w) =>
        createPatient(w, patientData({ lastName: 'Exemple' }), true),
      );
      if (result.status !== 'created') throw new Error('not created');
      return result.patient;
    };
    const author = await user('auteur');
    return {
      ...{ db, write, patient, author },
      other: await user('autre'),
      file: await patient(),
      save: (draft: DraftInput, userId = author) =>
        write((w) => saveDraft(w.trx, userId, draft, w.now)),
      discard: (form: DraftInput['form'], targetId: string, userId = author) =>
        write((w) => discardDraft(w.trx, userId, { form, targetId })),
      list: (patientId: string, userId = author) => listDrafts(db, userId, patientId),
    };
  }
  const note = (targetId: string, body: string): DraftInput => ({
    ...{ form: 'note', targetId, body, appointmentId: null },
  });

  it('come back as typed, one for each form, and only to their author', async () => {
    const c = await setup();
    await c.save(note(c.file.id, 'Dent'));
    await c.save(note(c.file.id, 'Dent 16\n '));
    await c.save({ form: 'exam', targetId: c.file.id, ...EXAM });
    await c.save(note(c.file.id, 'Autre auteur'), c.other);
    expect(await c.list(c.file.id)).toEqual([
      { form: 'exam', targetId: c.file.id, ...EXAM, savedAt: expect.any(String) },
      { ...note(c.file.id, 'Dent 16\n '), savedAt: expect.any(String) },
    ]);
    expect(await c.list(c.file.id, c.other)).toMatchObject([{ body: 'Autre auteur' }]);
    // Nor can one user erase the draft of another.
    await c.discard('note', c.file.id, c.other);
    await c.discard('exam', c.file.id, c.other);
    expect(await c.list(c.file.id)).toHaveLength(2);
    expect(await c.list(c.file.id, c.other)).toEqual([]);
    await c.discard('note', c.file.id);
    expect(await c.list(c.file.id)).toMatchObject([{ form: 'exam' }]);
  });

  it('of an amendment or a correction belong to an existing record', async () => {
    const c = await setup();
    const [written] = await c.write((w) =>
      addNote(w, c.file.id, { body: 'Note', appointmentId: null }),
    );
    const [exam] = await c.write((w) =>
      recordExam(w, c.file.id, ExamInputSchema.parse({ ...EXAM, examinedBy: c.author })),
    );
    const amendment = { form: 'amendment', body: 'Dent 26', kind: 'correction' } as const;
    await c.save({ ...amendment, targetId: written!.id });
    const correction = { form: 'correction', baseId: exam!.id, ...EXAM } as const;
    await c.save({ ...correction, targetId: exam!.id });
    expect(await c.list(c.file.id)).toMatchObject([
      { form: 'correction', targetId: exam!.id, baseId: exam!.id },
      { form: 'amendment', targetId: written!.id, kind: 'correction' },
    ]);
    for (const [draft, code] of [
      [{ ...amendment, targetId: MISSING }, 'note_not_found'],
      [{ ...correction, targetId: MISSING }, 'exam_not_found'],
      [note(MISSING, 'x'), 'patient_not_found'],
    ] as const) {
      await expect(c.save(draft)).rejects.toMatchObject({ code });
    }
  });

  it('leave no trace in the audit log, in what is synchronised, or once erased', async () => {
    const c = await setup();
    const count = async () =>
      (await c.db.selectFrom('sync_outbox').select('event_id').execute()).length +
      (await c.db.selectFrom('audit_log').select('id').execute()).length;
    const before = await count();
    await c.save(note(c.file.id, 'Confidentiel'));
    await c.discard('note', c.file.id);
    expect(await count()).toBe(before);
    expect(await c.db.selectFrom('form_draft').selectAll().execute()).toEqual([]);
  });

  it('of merged files are offered one after the other, and go back with their file', async () => {
    const c = await setup();
    const kept = await c.patient();
    await c.save(note(kept.id, 'Gardé'));
    await c.save(note(c.file.id, 'Doublon'));
    await c.write((w) => mergePatients(w, kept, c.file));
    const bodies = async (id: string) =>
      (await c.list(id)).map((d) => d.form === 'note' && [d.targetId === id, d.body]);
    expect(await bodies(kept.id)).toEqual([[true, 'Doublon']]);
    await c.save(note(kept.id, 'Doublon, suite'));
    const [duplicate] = (await getPatient(c.db, kept.id)).mergedFiles;
    await c.write((w) => separateFile(w, duplicate!.id, duplicate!.version));
    expect(await bodies(c.file.id)).toEqual([[true, 'Doublon, suite']]);
    expect(await bodies(kept.id)).toEqual([[true, 'Gardé']]);
  });

  it('accept unfinished input, within limits', () => {
    const valid = (draft: unknown) => DraftInputSchema.safeParse(draft).success;
    expect(valid({ form: 'exam', targetId: MISSING, ...EXAM, examinedOn: '' })).toBe(true);
    for (const draft of [
      note(MISSING, 'x'.repeat(10_001)),
      { ...note(MISSING, 'x'), userId: MISSING },
      { ...note(MISSING, 'x'), form: 'other' },
      { form: 'exam', targetId: MISSING, ...EXAM, complaint: 'x'.repeat(4001) },
      { form: 'correction', targetId: MISSING, ...EXAM },
    ]) {
      expect(valid(draft)).toBe(false);
    }
  });
});
