/**
 * Opening hours and closed days (T3.7): the only writer of `clinic_hours` and `clinic_closure`.
 * Every write goes through recordChange() in the same transaction. Closing a day changes no
 * appointment: the administrator is told how many are booked, and the calendar shows them.
 */
import { clinicDateKey } from '@dcm/i18n';
import { uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import {
  OpeningHoursSchema,
  WEEKDAYS,
  type ClosureData,
  type ClosureView,
  type OpeningHours,
  type OpeningQuery,
  type OpeningView,
  type PlannedClosureView,
} from '../../shared/opening';
import type { Database } from '../db/schema';
import { dayRangeUtc } from './audit-review';
import { ensureClinic } from './clinic';
import { syncedCreate, syncedDelete, syncedUpdate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;

export class OpeningError extends Error {
  constructor(readonly code: 'stale_version' | 'closure_not_found') {
    super(code);
    this.name = 'OpeningError';
  }
}

async function readHours(db: Db): Promise<{ hours: OpeningHours; version: number } | null> {
  const row = await db
    .selectFrom('clinic_hours')
    .innerJoin('clinic', 'clinic.clinic_id', 'clinic_hours.id')
    .selectAll('clinic_hours')
    .where('clinic_hours.deleted_at', 'is', null)
    .executeTakeFirst();
  if (!row) return null;
  const days = Object.fromEntries(WEEKDAYS.map((day) => [day, JSON.parse(row[day]) as unknown]));
  return { hours: OpeningHoursSchema.parse(days), version: row.version };
}

function closures(db: Db) {
  return db
    .selectFrom('clinic_closure')
    .select(['id', 'starts_on as from', 'ends_on as to', 'reason', 'label', 'version'])
    .where('deleted_at', 'is', null)
    .orderBy('starts_on')
    .orderBy('id');
}

/** The hours of the week, and the closures that touch the given days (inclusive). */
export async function getOpening(db: Db, { from, to }: OpeningQuery): Promise<OpeningView> {
  const hours = await readHours(db);
  return {
    hours: hours?.hours ?? null,
    hoursVersion: hours?.version ?? null,
    closures: await closures(db)
      .where('starts_on', '<=', to)
      .where('ends_on', '>=', from)
      .execute(),
  };
}

/** Saves the week. `baseVersion`: the version it is based on, or null for the first time. */
export async function saveOpeningHours(
  ctx: WriteContext,
  baseVersion: number | null,
  hours: OpeningHours,
): Promise<void> {
  const current = await readHours(ctx.trx);
  if ((current?.version ?? null) !== baseVersion) throw new OpeningError('stale_version');
  const id = await ensureClinic(ctx.trx, ctx.now);
  const values = Object.fromEntries(
    WEEKDAYS.map((day) => [day, JSON.stringify(hours[day])]),
  ) as Record<(typeof WEEKDAYS)[number], string>;
  if (!current) {
    const meta = await syncedCreate(ctx, 'clinic_hours', id, values);
    await ctx.trx
      .insertInto('clinic_hours')
      .values({ id, ...values, ...meta })
      .execute();
    return;
  }
  const changes = Object.fromEntries(
    WEEKDAYS.filter((day) => values[day] !== JSON.stringify(current.hours[day])).map((day) => [
      day,
      values[day],
    ]),
  );
  if (Object.keys(changes).length === 0) return;
  const meta = await syncedUpdate(ctx, 'clinic_hours', id, current.version, changes);
  await ctx.trx
    .updateTable('clinic_hours')
    .set({ ...changes, ...meta })
    .where('id', '=', id)
    .execute();
}

/** Closures not over yet. An administrator does not see appointments: only their number. */
export async function listPlannedClosures(db: Db, now: Date): Promise<PlannedClosureView[]> {
  const planned = await closures(db).where('ends_on', '>=', clinicDateKey(now)).execute();
  return Promise.all(planned.map(async (c) => ({ ...c, booked: await countBooked(db, c, now) })));
}

/** Appointments of those days still to come. */
async function countBooked(db: Db, { from, to }: ClosureView, now: Date): Promise<number> {
  const { start, end } = dayRangeUtc(from, to);
  const soonest = now.toISOString();
  const row = await db
    .selectFrom('appointment')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('deleted_at', 'is', null)
    .where('status', 'in', ['scheduled', 'confirmed'])
    .where('starts_at', '>=', start && start > soonest ? start : soonest)
    .where('starts_at', '<', end)
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

/** Adds closures. One that is already there, same days and same reason, is not added twice. */
export async function addClosures(ctx: WriteContext, inputs: ClosureData[]): Promise<void> {
  for (const { from, to, reason, label } of inputs) {
    const same = await closures(ctx.trx)
      .where('starts_on', '=', from)
      .where('ends_on', '=', to)
      .where('reason', '=', reason)
      .where('label', 'is', label)
      .executeTakeFirst();
    if (same) continue;
    const values = { starts_on: from, ends_on: to, reason, label };
    const id = uuidv7(ctx.now.getTime());
    const meta = await syncedCreate(ctx, 'clinic_closure', id, values);
    await ctx.trx
      .insertInto('clinic_closure')
      .values({ id, ...values, ...meta })
      .execute();
  }
}

export async function removeClosure(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
): Promise<void> {
  const current = await closures(ctx.trx).where('id', '=', id).executeTakeFirst();
  if (!current) throw new OpeningError('closure_not_found');
  if (current.version !== baseVersion) throw new OpeningError('stale_version');
  const meta = await syncedDelete(ctx, 'clinic_closure', id, baseVersion);
  await ctx.trx.updateTable('clinic_closure').set(meta).where('id', '=', id).execute();
}
