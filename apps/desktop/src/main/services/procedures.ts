/**
 * Procedures of the clinic (T4.2): the only writer of `procedure_catalogue`. Every write goes
 * through recordChange() in the same transaction and returns the list as it is afterwards. A
 * procedure that is removed is no longer offered; its row stays.
 */
import { millimes, uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import {
  PROCEDURE_CATEGORIES,
  procedureName,
  type ProcedureData,
  type ProcedureView,
} from '../../shared/procedures';
import type { Database } from '../db/schema';
import { syncedCreate, syncedDelete, syncedUpdate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;

export class ProcedureError extends Error {
  constructor(
    readonly code:
      'stale_version' | 'procedure_not_found' | 'procedure_exists' | 'procedure_code_exists',
  ) {
    super(code);
    this.name = 'ProcedureError';
  }
}

const COLUMNS = {
  nameFr: 'name_fr',
  nameAr: 'name_ar',
  nameEn: 'name_en',
  category: 'category',
  code: 'code',
  feeMillimes: 'default_fee_millimes',
  cnamCode: 'cnam_code',
} as const satisfies Record<keyof ProcedureData, string>;
const FIELDS = Object.keys(COLUMNS) as (keyof ProcedureData)[];

const byName = new Intl.Collator('fr', { numeric: true });
/** Ignores case, but not accents. */
const same = (a: string | null, b: string | null) =>
  a !== null && b !== null && a.toLocaleLowerCase('fr') === b.toLocaleLowerCase('fr');

/** The procedures that can be chosen, by category and then by name. */
export async function listProcedures(db: Db): Promise<ProcedureView[]> {
  const rows = await db
    .selectFrom('procedure_catalogue')
    .selectAll()
    .where('deleted_at', 'is', null)
    .orderBy('id')
    .execute();
  return rows
    .map((row) => ({
      id: row.id,
      nameFr: row.name_fr,
      nameAr: row.name_ar,
      nameEn: row.name_en,
      category: row.category,
      code: row.code,
      feeMillimes: row.default_fee_millimes === null ? null : millimes(row.default_fee_millimes),
      cnamCode: row.cnam_code,
      version: row.version,
    }))
    .sort(
      (a, b) =>
        PROCEDURE_CATEGORIES.indexOf(a.category) - PROCEDURE_CATEGORIES.indexOf(b.category) ||
        byName.compare(procedureName(a, 'fr'), procedureName(b, 'fr')),
    );
}

/** Two procedures with the same name or code could not be told apart in a plan. */
function refuseDuplicate(others: ProcedureView[], input: ProcedureData) {
  if (others.some((p) => same(p.nameFr, input.nameFr) || same(p.nameAr, input.nameAr))) {
    throw new ProcedureError('procedure_exists');
  }
  if (others.some((p) => same(p.code, input.code))) {
    throw new ProcedureError('procedure_code_exists');
  }
}

function currentVersion(list: ProcedureView[], id: string, baseVersion: number): ProcedureView {
  const current = list.find((p) => p.id === id);
  if (!current) throw new ProcedureError('procedure_not_found');
  if (current.version !== baseVersion) throw new ProcedureError('stale_version');
  return current;
}

export async function addProcedure(
  ctx: WriteContext,
  input: ProcedureData,
): Promise<ProcedureView[]> {
  refuseDuplicate(await listProcedures(ctx.trx), input);
  const values = {
    name_fr: input.nameFr,
    name_ar: input.nameAr,
    name_en: input.nameEn,
    category: input.category,
    code: input.code,
    default_fee_millimes: input.feeMillimes,
    cnam_code: input.cnamCode,
  };
  const id = uuidv7(ctx.now.getTime());
  const meta = await syncedCreate(ctx, 'procedure_catalogue', id, values);
  await ctx.trx
    .insertInto('procedure_catalogue')
    .values({ id, ...values, ...meta })
    .execute();
  return listProcedures(ctx.trx);
}

export async function updateProcedure(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
  input: ProcedureData,
): Promise<ProcedureView[]> {
  const list = await listProcedures(ctx.trx);
  const current = currentVersion(list, id, baseVersion);
  refuseDuplicate(
    list.filter((p) => p.id !== id),
    input,
  );
  const changes = Object.fromEntries(
    FIELDS.filter((f) => input[f] !== current[f]).map((f) => [COLUMNS[f], input[f]]),
  );
  if (Object.keys(changes).length === 0) return list;
  const meta = await syncedUpdate(ctx, 'procedure_catalogue', id, baseVersion, changes);
  await ctx.trx
    .updateTable('procedure_catalogue')
    .set({ ...changes, ...meta })
    .where('id', '=', id)
    .execute();
  return listProcedures(ctx.trx);
}

export async function removeProcedure(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
): Promise<ProcedureView[]> {
  currentVersion(await listProcedures(ctx.trx), id, baseVersion);
  const meta = await syncedDelete(ctx, 'procedure_catalogue', id, baseVersion);
  await ctx.trx.updateTable('procedure_catalogue').set(meta).where('id', '=', id).execute();
  return listProcedures(ctx.trx);
}
