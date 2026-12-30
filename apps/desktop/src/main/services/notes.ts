/**
 * Clinical notes (T4.4): the only writer of `clinical_note`. Append-only: a correction or a
 * withdrawal is a new row that points at the note. Every write goes through recordChange() in the
 * same transaction.
 */
import { uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import type { AmendmentData, NoteData, NoteView } from '../../shared/notes';
import type { Database } from '../db/schema';
import { patientFileIds } from './patient-files';
import { getPatient, PatientError } from './patients';
import { syncedCreate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;

/** The notes of a patient, the latest first, each with its amendments. */
export async function listNotes(db: Db, patientId: string): Promise<NoteView[]> {
  await getPatient(db, patientId);
  const rows = await db
    .selectFrom('clinical_note as n')
    .leftJoin('user_account as u', 'u.id', 'n.created_by')
    .leftJoin('appointment as a', 'a.id', 'n.appointment_id')
    .selectAll('n')
    .select(['u.display_name as author', 'a.starts_at as visit_at'])
    .where('n.patient_id', 'in', await patientFileIds(db, patientId))
    .orderBy('n.last_hlc')
    .execute();
  const notes = new Map<string, NoteView>();
  const entry = (row: (typeof rows)[number]) => ({
    id: row.id,
    body: row.body,
    writtenAt: row.created_at,
    writtenBy: row.author,
  });
  for (const row of rows) {
    if (!row.amends_note_id) {
      notes.set(row.id, {
        ...entry(row),
        visitAt: row.visit_at,
        amendments: [],
        withdrawn: false,
      });
    }
  }
  for (const row of rows) {
    const note = row.amends_note_id && notes.get(row.amends_note_id);
    if (!note || !row.amendment_kind) continue;
    note.amendments.push({ ...entry(row), kind: row.amendment_kind });
    if (row.amendment_kind === 'withdrawal') note.withdrawn = true;
  }
  return [...notes.values()].reverse();
}

async function insert(
  ctx: WriteContext,
  values: Pick<
    Database['clinical_note'],
    'patient_id' | 'appointment_id' | 'body' | 'amends_note_id' | 'amendment_kind'
  >,
): Promise<void> {
  const id = uuidv7(ctx.now.getTime());
  const meta = await syncedCreate(ctx, 'clinical_note', id, { ...values });
  await ctx.trx
    .insertInto('clinical_note')
    .values({ id, ...values, ...meta })
    .execute();
}

export async function addNote(
  ctx: WriteContext,
  patientId: string,
  { body, appointmentId }: NoteData,
): Promise<NoteView[]> {
  await getPatient(ctx.trx, patientId);
  if (appointmentId) {
    const visit = await ctx.trx
      .selectFrom('appointment')
      .select('id')
      .where('id', '=', appointmentId)
      .where('patient_id', 'in', await patientFileIds(ctx.trx, patientId))
      .where('status', 'not in', ['cancelled', 'no_show'])
      .executeTakeFirst();
    if (!visit) throw new PatientError('visit_unavailable');
  }
  await insert(ctx, {
    patient_id: patientId,
    appointment_id: appointmentId,
    body,
    amends_note_id: null,
    amendment_kind: null,
  });
  return listNotes(ctx.trx, patientId);
}

/** Adds to a note, corrects it or withdraws it. The note itself stays as it was written. */
export async function amendNote(
  ctx: WriteContext,
  noteId: string,
  { kind, body }: AmendmentData,
): Promise<NoteView[]> {
  const row = await ctx.trx
    .selectFrom('clinical_note as n')
    .innerJoin('patient as own', 'own.id', 'n.patient_id')
    .select(['n.patient_id as file', 'own.merged_into_id as kept'])
    .where('n.id', '=', noteId)
    .where('n.amends_note_id', 'is', null)
    .executeTakeFirst();
  if (!row) throw new PatientError('note_not_found');
  const patientId = row.kept ?? row.file;
  const note = (await listNotes(ctx.trx, patientId)).find((n) => n.id === noteId);
  if (note?.withdrawn) throw new PatientError('note_withdrawn');
  await insert(ctx, {
    // With the note, so that separating two files keeps them together.
    patient_id: row.file,
    appointment_id: null,
    body,
    amends_note_id: noteId,
    amendment_kind: kind,
  });
  return listNotes(ctx.trx, patientId);
}
