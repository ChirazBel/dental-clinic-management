/**
 * Dental chart (T4.1, T4.3): the only writer of `tooth_condition`. Clinical data: a finding is never
 * changed or deleted, only ended, so the chart of any past day can be shown. Every write goes
 * through recordChange() in the same transaction.
 */
import { fdi, uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import {
  excludeEachOther,
  SURFACES,
  type FindingData,
  type FindingEndReason,
  type FindingView,
} from '../../shared/chart';
import type { Database } from '../db/schema';
import { patientFileIds } from './patient-files';
import { getPatient, PatientError } from './patients';
import { syncedCreate, syncedUpdate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;

/** Every finding on the teeth of a patient, ended ones included, in the order they were recorded. */
export async function getChart(db: Db, patientId: string): Promise<FindingView[]> {
  await getPatient(db, patientId);
  const rows = await db
    .selectFrom('tooth_condition as f')
    .leftJoin('user_account as c', 'c.id', 'f.created_by')
    .leftJoin('user_account as e', 'e.id', 'f.updated_by')
    .selectAll('f')
    .select(['c.display_name as author', 'e.display_name as editor'])
    .where('f.patient_id', 'in', await patientFileIds(db, patientId))
    .where('f.deleted_at', 'is', null)
    .orderBy('f.created_at')
    .orderBy('f.id')
    .execute();
  return rows.map((row) => ({
    id: row.id,
    tooth: fdi(row.tooth_fdi),
    condition: row.condition_code,
    surfaces: SURFACES.filter((s) => row.surfaces?.includes(s)),
    recordedAt: row.created_at,
    recordedBy: row.author,
    ended:
      row.ended_at && row.end_reason
        ? { at: row.ended_at, by: row.editor, reason: row.end_reason }
        : null,
    version: row.version,
  }));
}

async function endRow(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
  reason: FindingEndReason | 'replaced',
  replacedById: string | null,
): Promise<void> {
  const changes = {
    ended_at: ctx.now.toISOString(),
    end_reason: reason,
    ...(replacedById && { replaced_by_id: replacedById }),
  };
  const meta = await syncedUpdate(ctx, 'tooth_condition', id, baseVersion, changes);
  await ctx.trx
    .updateTable('tooth_condition')
    .set({ ...changes, ...meta })
    .where('id', '=', id)
    .execute();
}

/**
 * Records a finding and ends those it replaces, together. Refused if one of them changed since the
 * user saw it, or if a current finding that the new one contradicts is left open.
 */
export async function recordFinding(
  ctx: WriteContext,
  patientId: string,
  input: FindingData,
): Promise<FindingView[]> {
  const current = (await getChart(ctx.trx, patientId)).filter(
    (f) => !f.ended && f.tooth === input.tooth,
  );
  const replaced = new Set(input.replaces.map((r) => r.id));
  for (const { id, version } of input.replaces) {
    if (current.find((f) => f.id === id)?.version !== version) {
      throw new PatientError('stale_version');
    }
  }
  if (current.some((f) => !replaced.has(f.id) && excludeEachOther(f, input))) {
    throw new PatientError('finding_contradicts');
  }
  const surfaces = SURFACES.filter((s) => input.surfaces.includes(s)).join('');
  const values = {
    patient_id: patientId,
    tooth_fdi: input.tooth,
    surfaces: surfaces || null,
    condition_code: input.condition,
  };
  const id = uuidv7(ctx.now.getTime());
  const meta = await syncedCreate(ctx, 'tooth_condition', id, values);
  await ctx.trx
    .insertInto('tooth_condition')
    .values({ id, ...values, ended_at: null, end_reason: null, replaced_by_id: null, ...meta })
    .execute();
  for (const old of input.replaces) await endRow(ctx, old.id, old.version, 'replaced', id);
  return getChart(ctx.trx, patientId);
}

/** Ends a finding without a new one: recorded by mistake, or no longer there. It stays readable. */
export async function endFinding(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
  reason: FindingEndReason,
): Promise<FindingView[]> {
  const row = await ctx.trx
    .selectFrom('tooth_condition as f')
    .innerJoin('patient as own', 'own.id', 'f.patient_id')
    .select(['f.version', 'f.ended_at', 'own.id as file', 'own.merged_into_id as kept'])
    .where('f.id', '=', id)
    .where('f.deleted_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw new PatientError('finding_not_found');
  if (row.version !== baseVersion || row.ended_at) throw new PatientError('stale_version');
  await endRow(ctx, id, baseVersion, reason, null);
  return getChart(ctx.trx, row.kept ?? row.file);
}
