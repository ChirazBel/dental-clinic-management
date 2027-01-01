/**
 * Drafts of clinical forms (T4.9): the only access to `form_draft`. Every function takes the user
 * from the session, so that nobody reads or changes the draft of someone else. Local and not
 * synchronised, so nothing goes through recordChange(), and nothing of it is audited.
 */
import { uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import {
  DraftInputSchema,
  type DraftInput,
  type DraftTarget,
  type DraftView,
} from '../../shared/drafts';
import type { Database } from '../db/schema';
import { patientFileIds } from './patient-files';
import { getPatient, PatientError } from './patients';

type Db = Kysely<Database> | Transaction<Database>;

const isNewRecord = (form: DraftTarget['form']) => form === 'note' || form === 'exam';

/** What the user was typing about a patient, the latest first, one draft for each form. */
export async function listDrafts(db: Db, userId: string, patientId: string): Promise<DraftView[]> {
  await getPatient(db, patientId);
  const rows = await db
    .selectFrom('form_draft')
    .select(['content', 'saved_at'])
    .where('user_id', '=', userId)
    .where('patient_id', 'in', await patientFileIds(db, patientId))
    .orderBy('saved_at', 'desc')
    .execute();
  const drafts = new Map<string, DraftView>();
  for (const row of rows) {
    const { data } = DraftInputSchema.safeParse(JSON.parse(row.content));
    if (!data) continue;
    // A new record goes to the file that is open, whichever of the merged files it was begun in.
    const targetId = isNewRecord(data.form) ? patientId : data.targetId;
    const key = `${data.form} ${targetId}`;
    if (!drafts.has(key)) drafts.set(key, { ...data, targetId, savedAt: row.saved_at });
  }
  return [...drafts.values()];
}

/** The draft that `listDrafts` shows for this form. */
async function shownDraft(db: Db, userId: string, { form, targetId }: DraftTarget) {
  const mine = db
    .selectFrom('form_draft')
    .select('id')
    .where('user_id', '=', userId)
    .where('form', '=', form)
    .orderBy('saved_at', 'desc');
  const found = isNewRecord(form)
    ? mine.where('patient_id', 'in', await patientFileIds(db, targetId))
    : mine.where('target_id', '=', targetId);
  return (await found.executeTakeFirst())?.id;
}

/** The file that the record belongs to. */
async function fileOf(db: Db, { form, targetId }: DraftTarget): Promise<string> {
  if (isNewRecord(form)) return (await getPatient(db, targetId)).id;
  const row =
    form === 'amendment'
      ? await db
          .selectFrom('clinical_note')
          .select('patient_id')
          .where('id', '=', targetId)
          .where('amends_note_id', 'is', null)
          .executeTakeFirst()
      : await db
          .selectFrom('clinical_exam')
          .select('patient_id')
          .where('id', '=', targetId)
          .where('amends_exam_id', 'is', null)
          .executeTakeFirst();
  if (!row) throw new PatientError(form === 'amendment' ? 'note_not_found' : 'exam_not_found');
  return row.patient_id;
}

export async function saveDraft(
  trx: Transaction<Database>,
  userId: string,
  draft: DraftInput,
  now: Date,
): Promise<void> {
  const patientId = await fileOf(trx, draft);
  const values = { content: JSON.stringify(draft), saved_at: now.toISOString() };
  const id = await shownDraft(trx, userId, draft);
  if (id) {
    await trx.updateTable('form_draft').set(values).where('id', '=', id).execute();
  } else {
    await trx
      .insertInto('form_draft')
      .values({
        id: uuidv7(now.getTime()),
        user_id: userId,
        patient_id: patientId,
        form: draft.form,
        target_id: draft.targetId,
        ...values,
      })
      .execute();
  }
}

/** When the form is cancelled, or with the record that it became. */
export async function discardDraft(
  trx: Transaction<Database>,
  userId: string,
  target: DraftTarget,
): Promise<void> {
  const id = await shownDraft(trx, userId, target);
  if (id) await trx.deleteFrom('form_draft').where('id', '=', id).execute();
}
