/** Clinical examinations (T4.6). Synthetic data only. */
import { join } from 'node:path';
import Sqlite from 'better-sqlite3-multiple-ciphers';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { describe, expect, it } from 'vitest';
import { AppointmentInputSchema } from '../../shared/appointments';
import { ExamInputSchema, type ExamInput } from '../../shared/exams';
import { keyConnection, openDatabase } from '../db/connection';
import { bundledMigrationProvider } from '../db/migrations';
import { patientData } from '../test-fixtures/synthetic-patients';
import { TEST_KEY, useTempDir, useTestDatabase } from '../test-utils';
import { createUser } from './accounts';
import { createAppointment } from './appointments';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import { correctExam, listExams, recordExam, withdrawExam } from './exams';
import { createPatient, getPatient, mergePatients, separateFile } from './patients';
import type { WriteContext } from './synced-write';

const DAY = '2026-06-22';

describe('clinical examinations', () => {
  const openDb = useTestDatabase();

  async function setup() {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    let now = Date.parse(`${DAY}T06:00:00Z`);
    let userId: string | null = null;
    const write = <T>(fn: (w: WriteContext) => Promise<T>) =>
      db.transaction().execute((trx) => fn({ trx, device, userId, now: new Date((now += 1000)) }));
    const user = (username: string, displayName: string, role: 'dentist' | 'assistant') =>
      write((w) =>
        createUser(w, {
          username,
          displayName,
          password: 'olivier-sable-nuage',
          roles: [role],
          mustChangePassword: false,
        }),
      );
    const dentist = await user('dentiste', 'Dr Test', 'dentist');
    const assistant = await user('assistante', 'Assistante', 'assistant');
    userId = assistant;
    const patient = async (lastName: string) => {
      const result = await write((w) => createPatient(w, patientData({ lastName }), true));
      if (result.status !== 'created') throw new Error('not created');
      return result.patient;
    };
    const file = await patient('Exemple');
    const input = (over: Partial<ExamInput>) =>
      ExamInputSchema.parse({
        ...{ complaint: 'Douleur', extraoral: '', softTissues: '', periodontal: '' },
        ...{ occlusion: '', conclusion: '', hygiene: 'fair' },
        ...{ examinedOn: DAY, examinedBy: dentist },
        ...over,
      });
    return {
      ...{ db, write, patient, file, dentist, assistant },
      record: (over: Partial<ExamInput> = {}, patientId = file.id) =>
        write((w) => recordExam(w, patientId, input(over))),
      correct: (id: string, baseId: string, over: Partial<ExamInput>) =>
        write((w) => correctExam(w, id, baseId, input(over))),
      withdraw: (id: string) => write((w) => withdrawExam(w, id, 'Mauvais dossier')),
    };
  }

  it('say who examined, who wrote it and at which visit, the latest day first', async () => {
    const c = await setup();
    const saved = await c.write((w) =>
      createAppointment(
        w,
        AppointmentInputSchema.parse({
          ...{ patientId: c.file.id, practitionerId: c.dentist, date: DAY, time: '10:00' },
          ...{ durationMinutes: 30, typeId: null, notes: null },
        }),
        { confirmed: true },
      ),
    );
    if (saved.status !== 'saved') throw new Error('not saved');
    await c.record({ softTissues: 'Rien\nà signaler' });
    const exams = await c.record({ examinedOn: '2026-06-01', complaint: 'Contrôle' });
    expect(exams).toMatchObject([
      {
        current: {
          complaint: 'Douleur',
          softTissues: 'Rien\nà signaler',
          extraoral: null,
          hygiene: 'fair',
          examinedOn: DAY,
          examinedBy: { id: c.dentist, displayName: 'Dr Test' },
          recordedBy: 'Assistante',
          visitAt: saved.appointment.startsAt,
        },
        earlier: [],
        withdrawn: null,
      },
      { current: { complaint: 'Contrôle', visitAt: null } },
    ]);
    expect(await listExams(c.db, c.file.id)).toEqual(exams);
    await expect(c.record({ examinedBy: c.assistant })).rejects.toMatchObject({
      code: 'performer_unavailable',
    });
  });

  it('are corrected beside the earlier versions, from the version that was read', async () => {
    const c = await setup();
    const [first] = await c.record();
    const [second] = await c.correct(first!.id, first!.id, { complaint: 'Sensibilité' });
    expect(second).toMatchObject({
      id: first!.id,
      current: { complaint: 'Sensibilité' },
      earlier: [first!.current],
    });
    await expect(c.correct(first!.id, first!.id, {})).rejects.toMatchObject({
      code: 'stale_version',
    });
    // A dentist who has left keeps the examination; nobody new can be made up.
    await c.db
      .updateTable('user_account')
      .set({ status: 'disabled' })
      .where('id', '=', c.dentist)
      .execute();
    const [third] = await c.correct(first!.id, second!.current.id, { hygiene: 'good' });
    expect(third!.earlier).toHaveLength(2);
    await expect(
      c.correct(first!.id, third!.current.id, { examinedBy: c.assistant }),
    ).rejects.toMatchObject({ code: 'performer_unavailable' });
    // A correction is not an examination of its own.
    await expect(c.correct(third!.current.id, third!.current.id, {})).rejects.toMatchObject({
      code: 'exam_not_found',
    });
  });

  it('are withdrawn for good, with a reason, and stay readable', async () => {
    const c = await setup();
    const [first] = await c.record();
    const [withdrawn] = await c.withdraw(first!.id);
    expect(withdrawn).toMatchObject({
      current: first!.current,
      withdrawn: { by: 'Assistante', reason: 'Mauvais dossier' },
    });
    const code = { code: 'exam_withdrawn' };
    await expect(c.withdraw(first!.id)).rejects.toMatchObject(code);
    await expect(c.correct(first!.id, first!.id, {})).rejects.toMatchObject(code);
  });

  it('are append-only in the database itself, with something in each row', async () => {
    const c = await setup();
    const [exam] = await c.record();
    const table = 'clinical_exam' as const;
    await expect(c.db.updateTable(table).set({ complaint: 'Autre' }).execute()).rejects.toThrow(
      'append_only',
    );
    await expect(c.db.deleteFrom(table).execute()).rejects.toThrow('append_only');
    const row = await c.db.selectFrom(table).selectAll().executeTakeFirstOrThrow();
    for (const change of [
      { examined_on: null },
      { examined_on: '2026-02-30' },
      { examined_by: null },
      { complaint: null, hygiene: null },
      { complaint: '' },
      { reason: 'Sans retrait' },
      { amends_exam_id: exam!.id },
      { amendment_kind: 'correction' as const },
      { amends_exam_id: exam!.id, amendment_kind: 'withdrawal' as const, reason: 'Avec texte' },
    ]) {
      await expect(
        c.db
          .insertInto(table)
          .values({ ...row, id: 'x', ...change })
          .execute(),
        JSON.stringify(change),
      ).rejects.toThrow('CHECK');
    }
  });

  it('queue only new records, and write no text to the audit log', async () => {
    const c = await setup();
    const [first] = await c.record({ complaint: 'Texte confidentiel' });
    await c.correct(first!.id, first!.id, { conclusion: 'Conclusion confidentielle' });
    await c.withdraw(first!.id);
    const events = await c.db
      .selectFrom('sync_outbox')
      .select('operation')
      .where('entity_type', '=', 'clinical_exam')
      .execute();
    expect(events.map((e) => e.operation)).toEqual(['create', 'create', 'create']);
    const audit = JSON.stringify(
      await c.db
        .selectFrom('audit_log')
        .selectAll()
        .where('entity_type', '=', 'clinical_exam')
        .execute(),
    );
    expect(audit).toContain('complaint');
    for (const value of ['confidentiel', 'Mauvais dossier']) expect(audit).not.toContain(value);
    expect((await verifyAuditChain(c.db)).valid).toBe(true);
  });

  it('of merged files are read together, and go back with their own file', async () => {
    const c = await setup();
    const [first] = await c.record();
    const kept = await c.patient('Exemple');
    await c.record({ complaint: 'Du dossier gardé' }, kept.id);
    await c.write((w) => mergePatients(w, kept, c.file));
    expect(await listExams(c.db, kept.id)).toHaveLength(2);
    await expect(c.record()).rejects.toMatchObject({ code: 'patient_merged' });
    // Corrected from the kept file, it still goes with its examination.
    expect(await c.correct(first!.id, first!.id, { complaint: 'Corrigé' })).toHaveLength(2);
    const [duplicate] = (await getPatient(c.db, kept.id)).mergedFiles;
    await c.write((w) => separateFile(w, duplicate!.id, duplicate!.version));
    const complaints = async (id: string) =>
      (await listExams(c.db, id)).map((e) => e.current.complaint);
    expect(await complaints(kept.id)).toEqual(['Du dossier gardé']);
    expect(await complaints(c.file.id)).toEqual(['Corrigé']);
  });
});

describe('migration 0019', () => {
  const tempDir = useTempDir();

  it('adds no examination to the patients of an existing database', async () => {
    const file = join(tempDir(), 'clinic.db');
    const raw = new Sqlite(file);
    keyConnection(raw, TEST_KEY);
    const old = new Kysely({ dialect: new SqliteDialect({ database: raw }) });
    const { error } = await new Migrator({
      db: old,
      provider: bundledMigrationProvider,
    }).migrateTo('0018_procedure_record');
    expect(error).toBeUndefined();
    const id = '01900000-0000-7000-8000-0000000000b1';
    raw.exec(`insert into patient (id, file_number, last_name, first_name, version, created_at,
      updated_at, origin_device_id, last_hlc)
      values ('${id}', 'A-00001', 'Exemple', 'Zoé', 4, '2026-12-20', '2026-12-20', 'd', 'h')`);
    await old.destroy();
    const { db, close } = await openDatabase({ file, keyHex: TEST_KEY });
    try {
      expect(await getPatient(db, id)).toMatchObject({ fileNumber: 'A-00001', version: 4 });
      expect(await listExams(db, id)).toEqual([]);
    } finally {
      await close();
    }
  });
});
