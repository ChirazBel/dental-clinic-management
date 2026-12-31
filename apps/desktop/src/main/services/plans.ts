/**
 * Treatment plans (T4.5): the only writer of `treatment_plan` and `treatment_plan_item`. Every
 * write goes through recordChange() in the same transaction and returns the plans of the patient
 * as they are afterwards. Only a draft can be changed: what a patient accepted stays as it was.
 */
import { fdi, millimes, uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import { SURFACES } from '../../shared/chart';
import {
  canBeAccepted,
  estimate,
  nextStatuses,
  type PlanData,
  type PlanItemData,
  type PlanItemView,
  type PlanStatus,
  type PlanView,
} from '../../shared/plans';
import type { Database } from '../db/schema';
import { patientFileIds } from './patient-files';
import { getPatient, PatientError } from './patients';
import { listProcedures } from './procedures';
import { doneItems } from './treatments';
import { syncedCreate, syncedDelete, syncedUpdate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;
type Names = Pick<PlanItemView, 'nameFr' | 'nameAr' | 'nameEn'>;

/** The plans of a patient, the latest first, each with its items. */
export async function listPlans(db: Db, patientId: string): Promise<PlanView[]> {
  await getPatient(db, patientId);
  const plans = await db
    .selectFrom('treatment_plan as p')
    .leftJoin('user_account as c', 'c.id', 'p.created_by')
    .leftJoin('user_account as s', 's.id', 'p.status_by')
    .selectAll('p')
    .select(['c.display_name as author', 's.display_name as decider'])
    .where('p.patient_id', 'in', await patientFileIds(db, patientId))
    .where('p.deleted_at', 'is', null)
    .orderBy('p.created_at', 'desc')
    .orderBy('p.id', 'desc')
    .execute();
  const items = plans.length
    ? await db
        .selectFrom('treatment_plan_item')
        .selectAll()
        .where(
          'plan_id',
          'in',
          plans.map((p) => p.id),
        )
        .where('deleted_at', 'is', null)
        .orderBy('phase')
        .orderBy('position')
        .orderBy('id')
        .execute()
    : [];
  const done = await doneItems(
    db,
    items.map((item) => item.id),
  );
  return plans.map((plan) => ({
    id: plan.id,
    title: plan.title,
    status: plan.status,
    optionGroup: plan.option_group_id,
    items: items
      .filter((item) => item.plan_id === plan.id)
      .map((item) => ({
        id: item.id,
        procedureId: item.procedure_id,
        nameFr: item.name_fr,
        nameAr: item.name_ar,
        nameEn: item.name_en,
        phase: item.phase,
        tooth: item.tooth_fdi === null ? null : fdi(item.tooth_fdi),
        surfaces: SURFACES.filter((s) => item.surfaces?.includes(s)),
        feeMillimes: item.fee_millimes === null ? null : millimes(item.fee_millimes),
        doneOn: done.get(item.id) ?? null,
      })),
    createdAt: plan.created_at,
    createdBy: plan.author,
    statusChanged: plan.status_at ? { at: plan.status_at, by: plan.decider } : null,
    accepted:
      plan.accepted_at && plan.accepted_total_millimes !== null
        ? { at: plan.accepted_at, totalMillimes: millimes(plan.accepted_total_millimes) }
        : null,
    version: plan.version,
  }));
}

/** The plan as the user saw it, with the others of the patient. */
async function currentPlan(ctx: WriteContext, id: string, baseVersion: number) {
  const row = await ctx.trx
    .selectFrom('treatment_plan as p')
    .innerJoin('patient as own', 'own.id', 'p.patient_id')
    .select(['own.id as file', 'own.merged_into_id as kept', 'p.content_revision as revision'])
    .where('p.id', '=', id)
    .where('p.deleted_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw new PatientError('plan_not_found');
  const patientId = row.kept ?? row.file;
  const plans = await listPlans(ctx.trx, patientId);
  const plan = plans.find((p) => p.id === id)!;
  if (plan.version !== baseVersion) throw new PatientError('stale_version');
  return { patientId, plans, plan, revision: row.revision };
}

const editable = (item: PlanItemData, position: number) => ({
  phase: item.phase,
  position,
  tooth_fdi: item.tooth,
  surfaces: SURFACES.filter((s) => item.surfaces.includes(s)).join('') || null,
  fee_millimes: item.feeMillimes,
});

/** Procedures that can be added: those of the clinic, and those of the plan being copied. */
async function availableNames(db: Db, copied: readonly PlanItemView[]) {
  return new Map<string, Names>([
    ...copied.map((item) => [item.procedureId, item] as const),
    ...(await listProcedures(db)).map((p) => [p.id, p] as const),
  ]);
}

async function addItem(
  ctx: WriteContext,
  planId: string,
  item: PlanItemData,
  position: number,
  names: ReadonlyMap<string, Names>,
): Promise<void> {
  const procedure = names.get(item.procedureId);
  if (!procedure) throw new PatientError('procedure_unavailable');
  const values = {
    plan_id: planId,
    procedure_id: item.procedureId,
    name_fr: procedure.nameFr,
    name_ar: procedure.nameAr,
    name_en: procedure.nameEn,
    ...editable(item, position),
  };
  const id = uuidv7(ctx.now.getTime());
  const meta = await syncedCreate(ctx, 'treatment_plan_item', id, values);
  await ctx.trx
    .insertInto('treatment_plan_item')
    .values({ id, ...values, ...meta })
    .execute();
}

/** Writes a plan. `optionOf`: the plan it is another option of, for the same patient. */
export async function createPlan(
  ctx: WriteContext,
  patientId: string,
  input: PlanData,
  optionOf: string | null,
): Promise<PlanView[]> {
  const source = (await listPlans(ctx.trx, patientId)).find((p) => p.id === optionOf);
  if (optionOf && !source) throw new PatientError('plan_not_found');
  if (input.items.some((item) => item.id !== null)) throw new PatientError('stale_version');
  const id = uuidv7(ctx.now.getTime());
  const values = {
    patient_id: patientId,
    title: input.title,
    option_group_id: source?.optionGroup ?? id,
    content_revision: 1,
    status: 'draft' as const,
  };
  const meta = await syncedCreate(ctx, 'treatment_plan', id, values);
  await ctx.trx
    .insertInto('treatment_plan')
    .values({
      id,
      ...values,
      status_at: null,
      status_by: null,
      accepted_at: null,
      accepted_total_millimes: null,
      ...meta,
    })
    .execute();
  const names = await availableNames(ctx.trx, source?.items ?? []);
  for (const [i, item] of input.items.entries()) await addItem(ctx, id, item, i, names);
  return listPlans(ctx.trx, patientId);
}

/** Changes a draft: the items that are not in `input` any more are removed. */
export async function updatePlan(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
  input: PlanData,
): Promise<PlanView[]> {
  const { patientId, plan, revision } = await currentPlan(ctx, id, baseVersion);
  if (plan.status !== 'draft') throw new PatientError('plan_not_draft');
  const rows = await ctx.trx
    .selectFrom('treatment_plan_item')
    .selectAll()
    .where('plan_id', '=', id)
    .where('deleted_at', 'is', null)
    .execute();
  const names = await availableNames(ctx.trx, plan.items);
  for (const [i, item] of input.items.entries()) {
    if (item.id === null) {
      await addItem(ctx, id, item, i, names);
      continue;
    }
    const row = rows.find((r) => r.id === item.id && r.procedure_id === item.procedureId);
    if (!row) throw new PatientError('stale_version');
    const changes = Object.fromEntries(
      Object.entries(editable(item, i)).filter(([k, v]) => row[k as keyof typeof row] !== v),
    );
    if (Object.keys(changes).length === 0) continue;
    const meta = await syncedUpdate(ctx, 'treatment_plan_item', row.id, row.version, changes);
    await ctx.trx
      .updateTable('treatment_plan_item')
      .set({ ...changes, ...meta })
      .where('id', '=', row.id)
      .execute();
  }
  const kept = new Set(input.items.map((item) => item.id));
  for (const row of rows.filter((r) => !kept.has(r.id))) {
    const meta = await syncedDelete(ctx, 'treatment_plan_item', row.id, row.version);
    await ctx.trx.updateTable('treatment_plan_item').set(meta).where('id', '=', row.id).execute();
  }
  const changes = {
    ...(input.title !== plan.title && { title: input.title }),
    content_revision: revision + 1,
  };
  const meta = await syncedUpdate(ctx, 'treatment_plan', id, baseVersion, changes);
  await ctx.trx
    .updateTable('treatment_plan')
    .set({ ...changes, ...meta })
    .where('id', '=', id)
    .execute();
  return listPlans(ctx.trx, patientId);
}

async function changeStatus(ctx: WriteContext, plan: PlanView, status: PlanStatus): Promise<void> {
  const at = ctx.now.toISOString();
  const changes = {
    status,
    status_at: at,
    status_by: ctx.userId,
    ...(status === 'accepted' &&
      !plan.accepted && {
        accepted_at: at,
        accepted_total_millimes: estimate(plan.items).total,
      }),
  };
  const meta = await syncedUpdate(ctx, 'treatment_plan', plan.id, plan.version, changes);
  await ctx.trx
    .updateTable('treatment_plan')
    .set({ ...changes, ...meta })
    .where('id', '=', plan.id)
    .execute();
}

/**
 * Records the decision of the patient, or the end of the treatment. When an option is accepted,
 * the other options still being drafted are declined with it. One option at a time is under way.
 */
export async function setPlanStatus(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
  status: PlanStatus,
): Promise<PlanView[]> {
  const { patientId, plans, plan } = await currentPlan(ctx, id, baseVersion);
  if (!nextStatuses(plan.status).includes(status)) throw new PatientError('status_not_allowed');
  const others = plans.filter((p) => p.id !== id && p.optionGroup === plan.optionGroup);
  if (status === 'accepted' && others.some((p) => p.status === 'accepted')) {
    throw new PatientError('plan_option_accepted');
  }
  if (status === 'accepted' && !plan.accepted) {
    if (!canBeAccepted(plan.items)) throw new PatientError('plan_incomplete');
    for (const other of others.filter((p) => p.status === 'draft')) {
      await changeStatus(ctx, other, 'declined');
    }
  }
  await changeStatus(ctx, plan, status);
  return listPlans(ctx.trx, patientId);
}
