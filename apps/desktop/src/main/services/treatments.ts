/**
 * Treatments done (T4.7): the only writer of `procedure_record`. Append-only: a withdrawal is a new
 * row that points at the treatment. Every write goes through recordChange() in the same transaction
 * and returns the treatments of the patient as they are afterwards.
 */
import { clinicDateKey } from '@dcm/i18n';
import { fdi, millimes, uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import { SURFACES } from '../../shared/chart';
import type { TreatmentData, TreatmentView } from '../../shared/treatments';
import type { Database, ProcedureRecordTable, SyncColumns } from '../db/schema';
import { listPractitioners } from './appointments';
import { patientFileIds } from './patient-files';
import { getPatient, PatientError } from './patients';
import { listProcedures } from './procedures';
import { syncedCreate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;

/** The treatments of a patient, the last performed first, withdrawn ones included. */
export async function listTreatments(db: Db, patientId: string): Promise<TreatmentView[]> {
  await getPatient(db, patientId);
  const rows = await db
    .selectFrom('procedure_record as r')
    .leftJoin('user_account as c', 'c.id', 'r.created_by')
    .leftJoin('user_account as d', 'd.id', 'r.performed_by')
    .leftJoin('appointment as a', 'a.id', 'r.appointment_id')
    .leftJoin('treatment_plan_item as i', 'i.id', 'r.plan_item_id')
    .leftJoin('treatment_plan as p', 'p.id', 'i.plan_id')
    .selectAll('r')
    .select([
      'c.display_name as author',
      'd.display_name as performer',
      'a.starts_at as visit_at',
      'p.title as plan_title',
    ])
    .where('r.patient_id', 'in', await patientFileIds(db, patientId))
    .orderBy('r.performed_on', 'desc')
    .orderBy('r.last_hlc', 'desc')
    .execute();
  const withdrawals = new Map(
    // The first withdrawal counts: the rows come with the latest first.
    rows.flatMap((row) => (row.withdraws_record_id ? [[row.withdraws_record_id, row]] : [])),
  );
  return rows.flatMap((row) => {
    if (row.performed_on === null) return [];
    const withdrawal = withdrawals.get(row.id);
    return {
      id: row.id,
      nameFr: row.name_fr,
      nameAr: row.name_ar,
      nameEn: row.name_en,
      tooth: row.tooth_fdi === null ? null : fdi(row.tooth_fdi),
      surfaces: SURFACES.filter((s) => row.surfaces?.includes(s)),
      feeMillimes: row.fee_millimes === null ? null : millimes(row.fee_millimes),
      performedOn: row.performed_on,
      performedBy: row.performer,
      visitAt: row.visit_at,
      planTitle: row.plan_title,
      recordedAt: row.created_at,
      recordedBy: row.author,
      withdrawn: withdrawal
        ? { at: withdrawal.created_at, by: withdrawal.author, reason: withdrawal.reason! }
        : null,
    };
  });
}

/** The day each of these plan items was carried out. Withdrawn treatments do not count. */
export async function doneItems(
  db: Db,
  planItemIds: readonly string[],
): Promise<Map<string, string>> {
  if (planItemIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('procedure_record as r')
    .select(['r.plan_item_id', 'r.performed_on'])
    .where('r.plan_item_id', 'in', planItemIds)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('procedure_record as w')
            .select('w.id')
            .whereRef('w.withdraws_record_id', '=', 'r.id'),
        ),
      ),
    )
    .orderBy('r.last_hlc', 'desc')
    .execute();
  return new Map(rows.map((r) => [r.plan_item_id!, r.performed_on!]));
}

/** What an item of an accepted plan gives to the treatment: its file, and the names it was sold as. */
async function openPlanItem(ctx: WriteContext, patientId: string, id: string, procedureId: string) {
  const item = await ctx.trx
    .selectFrom('treatment_plan_item as i')
    .innerJoin('treatment_plan as p', 'p.id', 'i.plan_id')
    .select(['p.patient_id', 'i.name_fr', 'i.name_ar', 'i.name_en'])
    .where('i.id', '=', id)
    .where('i.procedure_id', '=', procedureId)
    .where('i.deleted_at', 'is', null)
    .where('p.deleted_at', 'is', null)
    .where('p.status', '=', 'accepted')
    .where('p.patient_id', 'in', await patientFileIds(ctx.trx, patientId))
    .executeTakeFirst();
  if (!item || (await doneItems(ctx.trx, [id])).has(id)) {
    throw new PatientError('plan_item_unavailable');
  }
  return item;
}

/** The visit of the patient on that day, if any: with this dentist rather than with another. */
async function visitOf(ctx: WriteContext, patientId: string, input: TreatmentData) {
  const visits = await ctx.trx
    .selectFrom('appointment')
    .select(['id', 'starts_at', 'practitioner_id'])
    .where('patient_id', 'in', await patientFileIds(ctx.trx, patientId))
    .where('deleted_at', 'is', null)
    .where('status', 'not in', ['cancelled', 'no_show'])
    .orderBy('starts_at')
    .execute();
  const ofDay = visits.filter((v) => clinicDateKey(Date.parse(v.starts_at)) === input.performedOn);
  return (ofDay.find((v) => v.practitioner_id === input.performedBy) ?? ofDay[0])?.id ?? null;
}

async function insert(
  ctx: WriteContext,
  patientId: string,
  values: Partial<Omit<ProcedureRecordTable, 'id' | 'patient_id' | keyof SyncColumns>>,
): Promise<void> {
  const id = uuidv7(ctx.now.getTime());
  const row = {
    patient_id: patientId,
    appointment_id: null,
    plan_item_id: null,
    procedure_id: null,
    name_fr: null,
    name_ar: null,
    name_en: null,
    tooth_fdi: null,
    surfaces: null,
    fee_millimes: null,
    performed_on: null,
    performed_by: null,
    withdraws_record_id: null,
    reason: null,
    ...values,
  };
  const meta = await syncedCreate(ctx, 'procedure_record', id, row);
  await ctx.trx
    .insertInto('procedure_record')
    .values({ id, ...row, ...meta })
    .execute();
}

export async function recordTreatment(
  ctx: WriteContext,
  patientId: string,
  input: TreatmentData,
): Promise<TreatmentView[]> {
  await getPatient(ctx.trx, patientId);
  if (!(await listPractitioners(ctx.trx)).some((p) => p.id === input.performedBy)) {
    throw new PatientError('performer_unavailable');
  }
  const { planItemId, procedureId } = input;
  const item = planItemId ? await openPlanItem(ctx, patientId, planItemId, procedureId) : null;
  const procedure = (await listProcedures(ctx.trx)).find((p) => p.id === procedureId);
  if (!item && !procedure) throw new PatientError('procedure_unavailable');
  // With its plan, so that separating two files keeps them together.
  await insert(ctx, item?.patient_id ?? patientId, {
    appointment_id: await visitOf(ctx, patientId, input),
    plan_item_id: planItemId,
    procedure_id: procedureId,
    name_fr: item ? item.name_fr : procedure!.nameFr,
    name_ar: item ? item.name_ar : procedure!.nameAr,
    name_en: item ? item.name_en : procedure!.nameEn,
    tooth_fdi: input.tooth,
    surfaces: SURFACES.filter((s) => input.surfaces.includes(s)).join('') || null,
    fee_millimes: input.feeMillimes,
    performed_on: input.performedOn,
    performed_by: input.performedBy,
  });
  return listTreatments(ctx.trx, patientId);
}

/** For a treatment recorded by mistake. It stays readable, and its plan item is open again. */
export async function withdrawTreatment(
  ctx: WriteContext,
  id: string,
  reason: string,
): Promise<TreatmentView[]> {
  const row = await ctx.trx
    .selectFrom('procedure_record as r')
    .innerJoin('patient as own', 'own.id', 'r.patient_id')
    .select(['own.id as file', 'own.merged_into_id as kept'])
    .where('r.id', '=', id)
    .where('r.withdraws_record_id', 'is', null)
    .executeTakeFirst();
  if (!row) throw new PatientError('treatment_not_found');
  const patientId = row.kept ?? row.file;
  const treatment = (await listTreatments(ctx.trx, patientId)).find((r) => r.id === id);
  if (treatment?.withdrawn) throw new PatientError('treatment_withdrawn');
  await insert(ctx, row.file, { withdraws_record_id: id, reason });
  return listTreatments(ctx.trx, patientId);
}
