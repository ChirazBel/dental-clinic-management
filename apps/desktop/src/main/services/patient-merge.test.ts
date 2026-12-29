/** Merging two files of the same patient, and separating them (T3.10). Synthetic data only. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3-multiple-ciphers';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { describe, expect, it } from 'vitest';
import { AppointmentInputSchema } from '../../shared/appointments';
import { DocumentInputSchema } from '../../shared/documents';
import { AllergyInputSchema, MedicalProfileInputSchema } from '../../shared/medical';
import { MergeInputSchema, type PatientView } from '../../shared/patients';
import { WaitingInputSchema } from '../../shared/waiting';
import { keyConnection, openDatabase } from '../db/connection';
import { bundledMigrationProvider } from '../db/migrations';
import { patientData } from '../test-fixtures/synthetic-patients';
import { syntheticPng } from '../test-fixtures/synthetic-documents';
import { TEST_KEY, useTempDir, useTestDatabase } from '../test-utils';
import { createUser } from './accounts';
import {
  createAppointment,
  getAppointment,
  listAppointments,
  listPatientVisits,
} from './appointments';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import { addDocument, listDocuments } from './documents';
import {
  addAllergy,
  endAllergy,
  getMedicalRecord,
  medicalHistoryVersions,
  saveMedicalProfile,
} from './medical';
import { searchPatients } from './patient-search';
import {
  createPatient,
  duplicatesOf,
  getPatient,
  mergePatients,
  separateFile,
  updatePatient,
} from './patients';
import { listReminders } from './reminders';
import type { WriteContext } from './synced-write';
import { addWaiting, listWaiting } from './waiting';

const MONDAY = '2026-12-21';

describe('merging duplicate files', () => {
  const openDb = useTestDatabase();
  const tempDir = useTempDir();

  async function clinic() {
    const { db, raw } = await openDb();
    const device = await DeviceContext.load(db);
    let now = Date.parse(`${MONDAY}T09:00:00Z`);
    let userId: string | null = null;
    const tick = () => new Date((now += 1000));
    const write = <T>(fn: (w: WriteContext) => Promise<T>) =>
      db.transaction().execute((trx) => fn({ trx, device, userId, now: tick() }));
    const dentist = await write((w) =>
      createUser(w, {
        username: 'dentiste',
        displayName: 'Dr Test',
        password: 'olivier-sable-nuage',
        roles: ['dentist'],
        mustChangePassword: false,
      }),
    );
    userId = dentist;
    const patient = async (input: Record<string, unknown>) => {
      const result = await write((w) => createPatient(w, patientData(input), true));
      if (result.status !== 'created') throw new Error('not created');
      return result.patient;
    };
    const merge = (kept: PatientView, duplicate: PatientView) =>
      write((w) => mergePatients(w, kept, duplicate));
    const separate = async (kept: PatientView, index = 0) => {
      const file = (await getPatient(db, kept.id)).mergedFiles[index]!;
      return write((w) => separateFile(w, file.id, file.version));
    };
    const book = async (patientId: string, date: string, time: string, confirmed = false) =>
      write((w) =>
        createAppointment(
          w,
          AppointmentInputSchema.parse({
            patientId,
            practitionerId: dentist,
            date,
            time,
            durationMinutes: 30,
            typeId: null,
            notes: null,
          }),
          { confirmed },
        ),
      );
    const answer = async (patientId: string, answers: Record<string, unknown>) => {
      const { profile } = await getMedicalRecord(db, patientId);
      const input = MedicalProfileInputSchema.parse({
        conditions: {},
        conditionDetails: '',
        medications: '',
        pregnancy: '',
        smoking: '',
        otherNotes: '',
        noKnownAllergies: false,
        ...answers,
      });
      return write((w) => saveMedicalProfile(w, patientId, profile?.id ?? null, input));
    };
    const allergy = (patientId: string, substance: string) =>
      write((w) =>
        addAllergy(
          w,
          patientId,
          AllergyInputSchema.parse({ substance, reaction: null, severity: 'severe' }),
        ),
      );
    const find = async (text: string) =>
      (await searchPatients(db, { text })).patients.map((p) => p.id);
    const kept = await patient({
      lastName: 'Exemple',
      firstName: 'Inès',
      phonePrimary: '00000001',
    });
    const other = await patient({
      lastName: 'Exemple',
      firstName: 'Ines',
      lastNameAr: 'مثال',
      firstNameAr: 'إيناس',
      phonePrimary: '00000002',
    });
    return {
      ...{ db, raw, device, write, tick, dentist, patient, merge, separate },
      ...{ book, answer, allergy, find, kept, other },
    };
  }

  it('hides the duplicate, which is still found under the file that is kept', async () => {
    const c = await clinic();
    expect((await duplicatesOf(c.db, c.kept.id)).map((d) => d.id)).toEqual([c.other.id]);
    expect(await c.find('مثال')).toEqual([c.other.id]);

    const merged = await c.merge(c.kept, c.other);
    // The administrative details of the file that is kept are its own.
    expect(merged).toMatchObject({ ...c.kept, mergedFiles: [{ id: c.other.id }] });
    expect(merged.mergedFiles[0]).toMatchObject({
      phonePrimary: '00000002',
      lastNameAr: 'مثال',
      mergedBy: 'Dr Test',
    });
    for (const text of ['', 'exemple', 'مثال', '00000002', c.other.fileNumber]) {
      expect(await c.find(text), text).toEqual([c.kept.id]);
    }
    expect(await duplicatesOf(c.db, c.kept.id)).toEqual([]);

    // Editing the file does not lose the names and numbers of the duplicate.
    await c.write((w) =>
      updatePatient(w, c.kept.id, 1, patientData({ ...pick(c.kept), city: 'Sousse' })),
    );
    expect(await c.find('مثال')).toEqual([c.kept.id]);
  });

  it('reads the records of both files together without changing any of them', async () => {
    const c = await clinic();
    const dir = join(tempDir(), 'documents');
    const image = join(tempDir(), 'image.png');
    writeFileSync(image, syntheticPng(8, 8));
    const addImage = (patientId: string) =>
      addDocument(
        { db: c.db, device: c.device, dir, userId: c.dentist, now: c.tick() },
        patientId,
        image,
        DocumentInputSchema.parse({ category: 'photo', title: '', capturedOn: '' }),
      );
    await c.book(c.kept.id, '2026-12-22', '09:00');
    const booked = await c.book(c.other.id, '2026-12-22', '10:00');
    if (booked.status !== 'saved') throw new Error('not booked');
    await c.write((w) =>
      addWaiting(
        w,
        WaitingInputSchema.parse({
          ...{ patientId: c.other.id, practitionerId: null, durationMinutes: 30 },
          ...{ priority: 'normal', days: [], timeFrom: null, timeTo: null, notes: null },
        }),
      ),
    );
    await addImage(c.other.id);
    await c.allergy(c.other.id, 'Latex');
    const tables = ['appointment', 'waiting_list_entry', 'document', 'allergy'] as const;
    const rows = () =>
      Promise.all(tables.map((table) => c.db.selectFrom(table).selectAll().execute()));
    const before = await rows();

    await c.merge(c.kept, c.other);
    expect(await rows()).toEqual(before);
    const visits = await listPatientVisits(c.db, c.kept.id, c.tick());
    expect(visits.upcoming.map((a) => a.patient.id)).toEqual([c.kept.id, c.kept.id]);
    const day = { from: '2026-12-22', to: '2026-12-22' };
    expect((await listAppointments(c.db, day)).map((a) => a.patient.fileNumber)).toEqual([
      c.kept.fileNumber,
      c.kept.fileNumber,
    ]);
    expect((await getAppointment(c.db, booked.appointment.id)).patient.id).toBe(c.kept.id);
    const { reminders } = await listReminders(c.db, '2026-12-22', c.tick());
    expect(reminders.map((r) => r.appointment.patient.phonePrimary)).toEqual([
      '00000001',
      '00000001',
    ]);
    const [waiting] = await listWaiting(c.db, c.tick());
    expect(waiting).toMatchObject({
      patient: { id: c.kept.id },
      nextAppointment: { startsAt: '2026-12-22T08:00:00.000Z' },
    });
    expect(await listDocuments(c.db, c.kept.id)).toMatchObject([{ patientId: c.kept.id }]);
    expect(await getMedicalRecord(c.db, c.kept.id)).toMatchObject({
      allergyStatus: 'recorded',
      allergies: [{ substance: 'Latex' }],
    });

    // The checks on one patient cover both files.
    expect(await c.book(c.kept.id, '2026-12-22', '10:15')).toMatchObject({ status: 'confirm' });
    await expect(addImage(c.kept.id)).rejects.toMatchObject({ code: 'document_exists' });
    await expect(c.allergy(c.kept.id, 'latex')).rejects.toMatchObject({ code: 'allergy_exists' });
    await expect(c.answer(c.kept.id, { noKnownAllergies: true })).rejects.toMatchObject({
      code: 'allergies_recorded',
    });
    await expect(
      c.write((w) =>
        addWaiting(
          w,
          WaitingInputSchema.parse({
            ...{ patientId: c.kept.id, practitionerId: null, durationMinutes: 30 },
            ...{ priority: 'normal', days: [], timeFrom: null, timeTo: null, notes: null },
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: 'already_waiting' });

    // An allergy of the merged file is ended from the file that is kept.
    const [allergy] = (await getMedicalRecord(c.db, c.kept.id)).allergies;
    const ended = await c.write((w) => endAllergy(w, allergy!.id, allergy!.version, 'ruled_out'));
    expect(ended).toMatchObject({
      allergyStatus: 'not_recorded',
      allergies: [{ id: allergy!.id }],
    });
  });

  it('shows the medical answers of both files until the questionnaire is saved again', async () => {
    const c = await clinic();
    const third = await c.patient({ lastName: 'Exemple', firstName: 'I.' });
    await c.answer(c.other.id, { conditions: { diabetes: 'yes' }, medications: 'Invente A' });
    await c.answer(c.kept.id, { conditions: { diabetes: 'no' } });
    await c.answer(third.id, { medications: 'Invente C', noKnownAllergies: true });
    const read = () => getMedicalRecord(c.db, c.kept.id);
    expect(await read()).toMatchObject({ toReview: [] });

    await c.merge(c.kept, c.other);
    // The latest answer is not allowed to hide the other one.
    expect(await read()).toMatchObject({
      profile: { conditions: { diabetes: 'no' } },
      toReview: [{ conditions: { diabetes: 'yes' }, medications: 'Invente A' }],
    });
    expect(await medicalHistoryVersions(c.db, c.kept.id)).toHaveLength(2);
    await c.answer(c.kept.id, { conditions: { diabetes: 'yes' } });
    expect(await read()).toMatchObject({ toReview: [] });

    // Only what was not reviewed yet comes back with another merge.
    await c.merge(await getPatient(c.db, c.kept.id), third);
    expect(await read()).toMatchObject({
      profile: { conditions: { diabetes: 'yes' } },
      toReview: [{ medications: 'Invente C' }],
    });
  });

  it('keeps the answers of a merged file that are later than those of the kept one', async () => {
    const c = await clinic();
    await c.answer(c.kept.id, { medications: 'Invente A' });
    await c.answer(c.other.id, { medications: 'Invente B' });
    await c.merge(c.kept, c.other);
    expect(await getMedicalRecord(c.db, c.kept.id)).toMatchObject({
      profile: { medications: 'Invente B' },
      toReview: [{ medications: 'Invente A' }],
    });
  });

  it('gives a separated file back everything, and leaves the rest with the kept one', async () => {
    const c = await clinic();
    await c.book(c.other.id, '2026-12-22', '10:00');
    await c.answer(c.other.id, { medications: 'Invente B' });
    await c.merge(c.kept, c.other);
    await c.book(c.kept.id, '2026-12-23', '10:00');
    await c.answer(c.kept.id, { medications: 'Invente A' });

    expect(await c.separate(c.kept)).toMatchObject({ id: c.kept.id, mergedFiles: [] });
    const days = async (id: string) =>
      (await listPatientVisits(c.db, id, c.tick())).upcoming.map((a) => a.startsAt.slice(0, 10));
    expect(await days(c.other.id)).toEqual(['2026-12-22']);
    expect(await days(c.kept.id)).toEqual(['2026-12-23']);
    for (const [id, medications] of [
      [c.other.id, 'Invente B'],
      [c.kept.id, 'Invente A'],
    ] as const) {
      expect(await getMedicalRecord(c.db, id)).toMatchObject({
        profile: { medications },
        toReview: [],
      });
    }
    expect(await c.find('مثال')).toEqual([c.other.id]);
    expect(await c.find(c.kept.fileNumber)).toEqual([c.kept.id]);
    // It can be merged again.
    const other = await getPatient(c.db, c.other.id);
    expect(other).toMatchObject({ version: 3, phonePrimary: '00000002' });
    await c.merge(await getPatient(c.db, c.kept.id), other);
  });

  it('refuses to use a merged file on its own', async () => {
    const c = await clinic();
    await c.merge(c.kept, c.other);
    const refused = { code: 'patient_merged' };
    const { id } = c.other;
    await expect(getPatient(c.db, id)).rejects.toMatchObject(refused);
    await expect(getMedicalRecord(c.db, id)).rejects.toMatchObject(refused);
    await expect(listDocuments(c.db, id)).rejects.toMatchObject(refused);
    await expect(listPatientVisits(c.db, id, c.tick())).rejects.toMatchObject(refused);
    await expect(c.book(id, '2026-12-22', '09:00')).rejects.toMatchObject(refused);
    await expect(c.allergy(id, 'Latex')).rejects.toMatchObject(refused);
    await expect(
      c.write((w) => updatePatient(w, id, 2, patientData(pick(c.other)))),
    ).rejects.toMatchObject(refused);
    // Its number stays taken.
    await expect(
      c.patient({ lastName: 'Autre', firstName: 'X', fileNumber: c.other.fileNumber }),
    ).rejects.toMatchObject({ code: 'file_number_taken' });
  });

  it('refuses a merge of files that changed, a chain and a loop', async () => {
    const c = await clinic();
    const third = await c.patient({ lastName: 'Autre', firstName: 'Y' });
    await expect(c.merge(c.kept, { ...c.other, version: 2 })).rejects.toMatchObject({
      code: 'stale_version',
    });
    await expect(c.merge({ ...c.kept, version: 2 }, c.other)).rejects.toMatchObject({
      code: 'stale_version',
    });
    const file = { id: c.kept.id, version: 1 };
    expect(MergeInputSchema.safeParse({ kept: file, duplicate: file }).success).toBe(false);
    await expect(c.merge(c.kept, c.kept)).rejects.toThrow();

    const merged = await c.merge(c.kept, c.other);
    await expect(c.merge(third, merged)).rejects.toMatchObject({
      code: 'patient_has_merged_files',
    });
    await expect(c.merge(c.other, c.kept)).rejects.toMatchObject({ code: 'patient_merged' });
    await expect(c.merge(third, c.other)).rejects.toMatchObject({ code: 'patient_merged' });
    await expect(c.write((w) => separateFile(w, c.kept.id, 1))).rejects.toMatchObject({
      code: 'patient_not_merged',
    });
    await expect(c.write((w) => separateFile(w, c.other.id, 1))).rejects.toMatchObject({
      code: 'stale_version',
    });
    expect(() =>
      c.raw.prepare('update patient set merged_into_id = id where id = ?').run(third.id),
    ).toThrow(/CHECK/);
  });

  it('records who merged and separated what, without any value', async () => {
    const c = await clinic();
    await c.merge(c.kept, c.other);
    await c.separate(c.kept);
    const events = await c.db
      .selectFrom('sync_outbox')
      .select(['entity_id', 'operation', 'payload'])
      .where('entity_type', '=', 'patient')
      .where('operation', '=', 'update')
      .orderBy('hlc')
      .execute();
    expect(events.map((e) => [e.entity_id, JSON.parse(e.payload) as unknown])).toEqual([
      [c.other.id, { changes: { merged_into_id: c.kept.id } }],
      [c.other.id, { changes: { merged_into_id: null } }],
    ]);
    const audit = await c.db
      .selectFrom('audit_log')
      .selectAll()
      .where('action', '=', 'patient.update')
      .execute();
    expect(audit).toHaveLength(2);
    for (const entry of audit) {
      expect(entry).toMatchObject({ user_id: c.dentist, entity_id: c.other.id });
      expect(entry.details).toContain('merged_into_id');
      expect(entry.details).not.toMatch(/Exemple|00000002/);
    }
    expect((await verifyAuditChain(c.db)).valid).toBe(true);
  });
});

describe('migration 0013', () => {
  const tempDir = useTempDir();

  it('keeps the patients of an existing database, none of them merged', async () => {
    const file = join(tempDir(), 'clinic.db');
    const raw = new Sqlite(file);
    keyConnection(raw, TEST_KEY);
    const old = new Kysely({ dialect: new SqliteDialect({ database: raw }) });
    const { error } = await new Migrator({
      db: old,
      provider: bundledMigrationProvider,
    }).migrateTo('0012_reminder_calls');
    expect(error).toBeUndefined();
    const id = '01900000-0000-7000-8000-0000000000b1';
    raw.exec(`insert into patient (id, file_number, last_name, first_name, version, created_at,
      updated_at, origin_device_id, last_hlc)
      values ('${id}', 'A-00001', 'Exemple', 'Zoé', 4, '2026-12-20', '2026-12-20', 'd', 'h')`);
    await old.destroy();

    const { db, close } = await openDatabase({ file, keyHex: TEST_KEY });
    try {
      expect(await getPatient(db, id)).toMatchObject({
        fileNumber: 'A-00001',
        version: 4,
        mergedFiles: [],
      });
      expect((await searchPatients(db, { text: '' })).patients).toHaveLength(1);
    } finally {
      await close();
    }
  });
});

/** The form fields of a patient. */
function pick(p: PatientView): Record<string, unknown> {
  return { fileNumber: p.fileNumber, lastName: p.lastName, firstName: p.firstName };
}
