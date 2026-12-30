/** Clinical notes (T4.4). Synthetic data only. */
import { join } from 'node:path';
import Sqlite from 'better-sqlite3-multiple-ciphers';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { describe, expect, it } from 'vitest';
import { AppointmentInputSchema } from '../../shared/appointments';
import type { AmendmentKind } from '../../shared/notes';
import type { PatientView } from '../../shared/patients';
import { keyConnection, openDatabase } from '../db/connection';
import { bundledMigrationProvider } from '../db/migrations';
import { patientData } from '../test-fixtures/synthetic-patients';
import { TEST_KEY, useTempDir, useTestDatabase } from '../test-utils';
import { createUser } from './accounts';
import { createAppointment, setAppointmentStatus } from './appointments';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import { addNote, amendNote, listNotes } from './notes';
import { createPatient, getPatient, mergePatients, separateFile } from './patients';
import type { WriteContext } from './synced-write';

describe('clinical notes', () => {
  const openDb = useTestDatabase();

  async function setup() {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    let now = Date.parse('2026-12-21T09:00:00Z');
    const users: string[] = [];
    const write = <T>(fn: (w: WriteContext) => Promise<T>, user = 0) =>
      db
        .transaction()
        .execute((trx) =>
          fn({ trx, device, userId: users[user] ?? null, now: new Date((now += 1000)) }),
        );
    for (const displayName of ['Dr Un', 'Dr Deux']) {
      const id = await write((w) =>
        createUser(w, {
          username: displayName.toLowerCase().replace(' ', '.'),
          displayName,
          password: 'olivier-sable-nuage',
          roles: ['dentist'],
          mustChangePassword: false,
        }),
      );
      users.push(id);
    }
    const patient = async (lastName: string) => {
      const result = await write((w) => createPatient(w, patientData({ lastName }), true));
      if (result.status !== 'created') throw new Error('not created');
      return result.patient;
    };
    const file = await patient('Exemple');
    const add = (body: string, appointmentId: string | null = null, patientId = file.id) =>
      write((w) => addNote(w, patientId, { body, appointmentId }));
    const amend = (noteId: string, kind: AmendmentKind, body: string, user = 0) =>
      write((w) => amendNote(w, noteId, { kind, body }), user);
    const book = async (patientId: string, time: string) => {
      const input = AppointmentInputSchema.parse({
        patientId,
        practitionerId: users[0],
        date: '2026-12-21',
        time,
        durationMinutes: 30,
        typeId: null,
        notes: null,
      });
      const saved = await write((w) => createAppointment(w, input, { confirmed: true }));
      if (saved.status !== 'saved') throw new Error('not saved');
      return saved.appointment;
    };
    return { db, write, patient, file, add, amend, book };
  }

  it('keeps notes with their author, the latest first', async () => {
    const c = await setup();
    await c.add('Première note');
    const notes = await c.add('Deuxième\nnote');
    expect(notes.map((n) => n.body)).toEqual(['Deuxième\nnote', 'Première note']);
    expect(notes[0]).toMatchObject({
      writtenBy: 'Dr Un',
      visitAt: null,
      amendments: [],
      withdrawn: false,
    });
    expect(await listNotes(c.db, c.file.id)).toEqual(notes);
  });

  it('puts corrections beside the note, under the name of who wrote them', async () => {
    const c = await setup();
    const [note] = await c.add('Dent 16');
    await c.amend(note!.id, 'correction', 'Dent 26', 1);
    const [amended] = await c.amend(note!.id, 'addition', 'Contrôle dans 6 mois');
    expect(amended).toMatchObject({
      body: 'Dent 16',
      writtenBy: 'Dr Un',
      amendments: [
        { kind: 'correction', body: 'Dent 26', writtenBy: 'Dr Deux' },
        { kind: 'addition', body: 'Contrôle dans 6 mois', writtenBy: 'Dr Un' },
      ],
      withdrawn: false,
    });
    // An amendment cannot be amended: it is the note that is corrected again.
    await expect(c.amend(amended!.amendments[0]!.id, 'addition', 'Non')).rejects.toMatchObject({
      code: 'note_not_found',
    });
  });

  it('withdraws a note for good, and keeps its text', async () => {
    const c = await setup();
    const [note] = await c.add('Autre patient');
    const [withdrawn] = await c.amend(note!.id, 'withdrawal', 'Mauvais dossier');
    expect(withdrawn).toMatchObject({
      body: 'Autre patient',
      withdrawn: true,
      amendments: [{ kind: 'withdrawal', body: 'Mauvais dossier' }],
    });
    await expect(c.amend(note!.id, 'addition', 'Non')).rejects.toMatchObject({
      code: 'note_withdrawn',
    });
  });

  it('is about a visit of this patient that took place', async () => {
    const c = await setup();
    const visit = await c.book(c.file.id, '11:00');
    const [note] = await c.add('Soin', visit.id);
    expect(note!.visitAt).toBe(visit.startsAt);

    const other = await c.patient('Autre');
    const cancelled = await c.book(c.file.id, '12:00');
    await c.write((w) =>
      setAppointmentStatus(
        w,
        cancelled.id,
        cancelled.version,
        { status: 'cancelled', reason: 'patient' },
        { confirmed: false },
      ),
    );
    for (const id of [(await c.book(other.id, '13:00')).id, cancelled.id, other.id]) {
      await expect(c.add('Non', id)).rejects.toMatchObject({ code: 'visit_unavailable' });
    }
    expect(await listNotes(c.db, c.file.id)).toHaveLength(1);
  });

  it('is append-only in the database itself', async () => {
    const c = await setup();
    const [note] = await c.add('Texte');
    await expect(
      c.db.updateTable('clinical_note').set({ body: 'Autre' }).execute(),
    ).rejects.toThrow('append_only');
    await expect(c.db.deleteFrom('clinical_note').execute()).rejects.toThrow('append_only');
    const row = await c.db.selectFrom('clinical_note').selectAll().executeTakeFirstOrThrow();
    for (const change of [
      { amends_note_id: note!.id },
      { amendment_kind: 'addition' as const },
      { body: '' },
    ]) {
      await expect(
        c.db
          .insertInto('clinical_note')
          .values({ ...row, id: 'x', ...change })
          .execute(),
      ).rejects.toThrow('CHECK');
    }
  });

  it('queues only new records, and never writes the text to the audit log', async () => {
    const c = await setup();
    const [note] = await c.add('Texte confidentiel');
    await c.amend(note!.id, 'correction', 'Autre texte confidentiel');
    const events = await c.db
      .selectFrom('sync_outbox')
      .select('operation')
      .where('entity_type', '=', 'clinical_note')
      .execute();
    expect(events.map((e) => e.operation)).toEqual(['create', 'create']);
    const audit = await c.db
      .selectFrom('audit_log')
      .selectAll()
      .where('entity_type', '=', 'clinical_note')
      .execute();
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).toContain('body');
    expect(JSON.stringify(audit)).not.toContain('confidentiel');
    expect((await verifyAuditChain(c.db)).valid).toBe(true);
  });

  it('reads the notes of merged files together, and gives each file its own back', async () => {
    const c = await setup();
    const [first] = await c.add('Dossier A');
    const kept: PatientView = await c.patient('Exemple');
    await c.add('Dossier B', null, kept.id);
    await c.write((w) => mergePatients(w, kept, c.file));
    const bodies = async (id: string) => (await listNotes(c.db, id)).map((n) => n.body);
    expect(await bodies(kept.id)).toEqual(['Dossier B', 'Dossier A']);
    await expect(bodies(c.file.id)).rejects.toMatchObject({ code: 'patient_merged' });
    await expect(c.add('Non')).rejects.toMatchObject({ code: 'patient_merged' });
    // Corrected from the kept file, it still goes with its note.
    expect(await c.amend(first!.id, 'correction', 'Corrigé')).toHaveLength(2);
    const [duplicate] = (await getPatient(c.db, kept.id)).mergedFiles;
    await c.write((w) => separateFile(w, duplicate!.id, duplicate!.version));
    expect(await bodies(kept.id)).toEqual(['Dossier B']);
    expect(await listNotes(c.db, c.file.id)).toMatchObject([
      { body: 'Dossier A', amendments: [{ body: 'Corrigé' }] },
    ]);
  });
});

describe('migration 0015', () => {
  const tempDir = useTempDir();

  it('adds no note to the patients of an existing database', async () => {
    const file = join(tempDir(), 'clinic.db');
    const raw = new Sqlite(file);
    keyConnection(raw, TEST_KEY);
    const old = new Kysely({ dialect: new SqliteDialect({ database: raw }) });
    const { error } = await new Migrator({
      db: old,
      provider: bundledMigrationProvider,
    }).migrateTo('0014_tooth_condition');
    expect(error).toBeUndefined();
    const id = '01900000-0000-7000-8000-0000000000b1';
    raw.exec(`insert into patient (id, file_number, last_name, first_name, version, created_at,
      updated_at, origin_device_id, last_hlc)
      values ('${id}', 'A-00001', 'Exemple', 'Zoé', 4, '2026-12-20', '2026-12-20', 'd', 'h')`);
    await old.destroy();

    const { db, close } = await openDatabase({ file, keyHex: TEST_KEY });
    try {
      expect(await getPatient(db, id)).toMatchObject({ fileNumber: 'A-00001', version: 4 });
      expect(await listNotes(db, id)).toEqual([]);
    } finally {
      await close();
    }
  });
});
