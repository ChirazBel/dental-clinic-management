/**
 * Clinical examinations (T4.6): the only writer of `clinical_exam`. Append-only: a correction or a
 * withdrawal is a new row that points at the first version. Every write goes through
 * recordChange() in the same transaction and returns the examinations of the patient.
 */
import { uuidv7 } from '@dcm/shared';
import type { Kysely, Selectable, Transaction } from 'kysely';
import type { ExamData, ExamVersion, ExamView } from '../../shared/exams';
import type { ClinicalExamTable, Database, SyncColumns } from '../db/schema';
import { listPractitioners, visitOfDay } from './appointments';
import { patientFileIds } from './patient-files';
import { getPatient, PatientError } from './patients';
import { syncedCreate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;

/** The examinations of a patient, the latest first, withdrawn ones included. */
export async function listExams(db: Db, patientId: string): Promise<ExamView[]> {
  await getPatient(db, patientId);
  const rows = await db
    .selectFrom('clinical_exam as e')
    .leftJoin('user_account as c', 'c.id', 'e.created_by')
    .leftJoin('user_account as d', 'd.id', 'e.examined_by')
    .leftJoin('appointment as a', 'a.id', 'e.appointment_id')
    .selectAll('e')
    .select(['c.display_name as author', 'd.display_name as examiner', 'a.starts_at as visit_at'])
    .where('e.patient_id', 'in', await patientFileIds(db, patientId))
    .orderBy('e.last_hlc')
    .execute();
  const version = (row: (typeof rows)[number]): ExamVersion => ({
    id: row.id,
    complaint: row.complaint,
    extraoral: row.extraoral,
    softTissues: row.soft_tissues,
    periodontal: row.periodontal,
    occlusion: row.occlusion,
    conclusion: row.conclusion,
    hygiene: row.hygiene,
    examinedOn: row.examined_on!,
    examinedBy: { id: row.examined_by!, displayName: row.examiner },
    visitAt: row.visit_at,
    recordedAt: row.created_at,
    recordedBy: row.author,
  });
  const exams = rows
    .filter((row) => row.amends_exam_id === null)
    .map((first): ExamView => {
      const amendments = rows.filter((row) => row.amends_exam_id === first.id);
      const versions = [
        first,
        ...amendments.filter((row) => row.amendment_kind === 'correction'),
      ].map(version);
      const withdrawal = amendments.find((row) => row.amendment_kind === 'withdrawal');
      return {
        id: first.id,
        current: versions.at(-1)!,
        earlier: versions.slice(0, -1),
        withdrawn: withdrawal
          ? { at: withdrawal.created_at, by: withdrawal.author, reason: withdrawal.reason! }
          : null,
      };
    });
  // By day; within a day, the last recorded first.
  return exams.reverse().sort((a, b) => b.current.examinedOn.localeCompare(a.current.examinedOn));
}

type Values = Omit<Selectable<ClinicalExamTable>, 'id' | 'patient_id' | keyof SyncColumns>;

async function insert(
  ctx: WriteContext,
  patientId: string,
  values: Partial<Values>,
): Promise<void> {
  const id = uuidv7(ctx.now.getTime());
  const row = {
    patient_id: patientId,
    appointment_id: null,
    examined_on: null,
    examined_by: null,
    complaint: null,
    extraoral: null,
    soft_tissues: null,
    periodontal: null,
    occlusion: null,
    conclusion: null,
    hygiene: null,
    amends_exam_id: null,
    amendment_kind: null,
    reason: null,
    ...values,
  };
  const meta = await syncedCreate(ctx, 'clinical_exam', id, row);
  await ctx.trx
    .insertInto('clinical_exam')
    .values({ id, ...row, ...meta })
    .execute();
}

async function content(ctx: WriteContext, patientId: string, exam: ExamData) {
  return {
    appointment_id: await visitOfDay(ctx.trx, patientId, exam.examinedOn, exam.examinedBy),
    examined_on: exam.examinedOn,
    examined_by: exam.examinedBy,
    complaint: exam.complaint,
    extraoral: exam.extraoral,
    soft_tissues: exam.softTissues,
    periodontal: exam.periodontal,
    occlusion: exam.occlusion,
    conclusion: exam.conclusion,
    hygiene: exam.hygiene,
  };
}

async function requireDentist(ctx: WriteContext, id: string): Promise<void> {
  if (!(await listPractitioners(ctx.trx)).some((p) => p.id === id)) {
    throw new PatientError('performer_unavailable');
  }
}

export async function recordExam(
  ctx: WriteContext,
  patientId: string,
  input: ExamData,
): Promise<ExamView[]> {
  await getPatient(ctx.trx, patientId);
  await requireDentist(ctx, input.examinedBy);
  await insert(ctx, patientId, await content(ctx, patientId, input));
  return listExams(ctx.trx, patientId);
}

/** The examination, and the file it was recorded in: what is added to it goes there too. */
async function openExam(ctx: WriteContext, id: string) {
  const row = await ctx.trx
    .selectFrom('clinical_exam as e')
    .innerJoin('patient as own', 'own.id', 'e.patient_id')
    .select(['own.id as file', 'own.merged_into_id as kept'])
    .where('e.id', '=', id)
    .where('e.amends_exam_id', 'is', null)
    .executeTakeFirst();
  if (!row) throw new PatientError('exam_not_found');
  const patientId = row.kept ?? row.file;
  const exam = (await listExams(ctx.trx, patientId)).find((e) => e.id === id)!;
  if (exam.withdrawn) throw new PatientError('exam_withdrawn');
  return { exam, patientId, file: row.file };
}

/** `baseId`: the version that the user corrected. The earlier versions stay readable. */
export async function correctExam(
  ctx: WriteContext,
  id: string,
  baseId: string,
  input: ExamData,
): Promise<ExamView[]> {
  const { exam, patientId, file } = await openExam(ctx, id);
  if (exam.current.id !== baseId) throw new PatientError('stale_version');
  // The dentist of the examination may have left since.
  if (input.examinedBy !== exam.current.examinedBy.id) await requireDentist(ctx, input.examinedBy);
  await insert(ctx, file, {
    ...(await content(ctx, patientId, input)),
    amends_exam_id: id,
    amendment_kind: 'correction',
  });
  return listExams(ctx.trx, patientId);
}

/** For an examination recorded in the wrong file or twice. Final; it stays readable. */
export async function withdrawExam(
  ctx: WriteContext,
  id: string,
  reason: string,
): Promise<ExamView[]> {
  const { patientId, file } = await openExam(ctx, id);
  await insert(ctx, file, { amends_exam_id: id, amendment_kind: 'withdrawal', reason });
  return listExams(ctx.trx, patientId);
}
