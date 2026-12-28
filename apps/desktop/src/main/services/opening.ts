/**
 * Opening hours and closed days (T3.7), hours of a period (T3.18): the only writer of
 * `clinic_hours`, `clinic_season` and `clinic_closure`.
 * Every write goes through recordChange() in the same transaction. Closing a day or changing the
 * hours changes no appointment: the administrator is told how many are concerned, and the calendar
 * shows them.
 */
import { clinicDateKey, clinicTimeKey } from '@dcm/i18n';
import { uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import { minutesOfDay } from '../../shared/appointments';
import {
  closedNotice,
  OpeningHoursSchema,
  weekdayOf,
  WEEKDAYS,
  type ClosureData,
  type ClosureView,
  type OpeningHours,
  type OpeningQuery,
  type OpeningView,
  type PlannedClosureView,
  type PlannedSeasonView,
  type SeasonData,
  type SeasonView,
  type Weekday,
} from '../../shared/opening';
import type { Database } from '../db/schema';
import { dayRangeUtc } from './audit-review';
import { ensureClinic } from './clinic';
import { syncedCreate, syncedDelete, syncedUpdate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;

export class OpeningError extends Error {
  constructor(
    readonly code: 'stale_version' | 'closure_not_found' | 'season_not_found' | 'season_overlap',
  ) {
    super(code);
    this.name = 'OpeningError';
  }
}

/** The columns of a week, one per day. */
const toColumns = (hours: OpeningHours) =>
  Object.fromEntries(WEEKDAYS.map((day) => [day, JSON.stringify(hours[day])])) as Record<
    Weekday,
    string
  >;
const fromColumns = (row: Record<Weekday, string>): OpeningHours =>
  OpeningHoursSchema.parse(
    Object.fromEntries(WEEKDAYS.map((day) => [day, JSON.parse(row[day]) as unknown])),
  );

async function readHours(db: Db): Promise<{ hours: OpeningHours; version: number } | null> {
  const row = await db
    .selectFrom('clinic_hours')
    .innerJoin('clinic', 'clinic.clinic_id', 'clinic_hours.id')
    .selectAll('clinic_hours')
    .where('clinic_hours.deleted_at', 'is', null)
    .executeTakeFirst();
  if (!row) return null;
  return { hours: fromColumns(row), version: row.version };
}

function closures(db: Db) {
  return db
    .selectFrom('clinic_closure')
    .select(['id', 'starts_on as from', 'ends_on as to', 'reason', 'label', 'version'])
    .where('deleted_at', 'is', null)
    .orderBy('starts_on')
    .orderBy('id');
}

/** The periods with their own hours that touch the given days (inclusive), in order. */
async function readSeasons(db: Db, from: string, to?: string): Promise<SeasonView[]> {
  let query = db
    .selectFrom('clinic_season')
    .selectAll()
    .where('deleted_at', 'is', null)
    .where('ends_on', '>=', from)
    .orderBy('starts_on')
    .orderBy('id');
  if (to) query = query.where('starts_on', '<=', to);
  return (await query.execute()).map((row) => ({
    id: row.id,
    name: row.name,
    from: row.starts_on,
    to: row.ends_on,
    hours: fromColumns(row),
    version: row.version,
  }));
}

/** The hours of the week, those of a period, and the closures that touch the given days (inclusive). */
export async function getOpening(db: Db, { from, to }: OpeningQuery): Promise<OpeningView> {
  const hours = await readHours(db);
  return {
    hours: hours?.hours ?? null,
    hoursVersion: hours?.version ?? null,
    seasons: await readSeasons(db, from, to),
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
  const values = toColumns(hours);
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
function upcoming(db: Db, from: string, to: string, now: Date) {
  const { start, end } = dayRangeUtc(from, to);
  const soonest = now.toISOString();
  return db
    .selectFrom('appointment')
    .where('deleted_at', 'is', null)
    .where('status', 'in', ['scheduled', 'confirmed'])
    .where('starts_at', '>=', start && start > soonest ? start : soonest)
    .where('starts_at', '<', end);
}

async function countBooked(db: Db, { from, to }: ClosureView, now: Date): Promise<number> {
  const row = await upcoming(db, from, to, now)
    .select((eb) => eb.fn.countAll<number>().as('n'))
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

/** Periods not over yet, with the number of appointments their hours leave outside. */
export async function listPlannedSeasons(db: Db, now: Date): Promise<PlannedSeasonView[]> {
  const planned = await readSeasons(db, clinicDateKey(now));
  return Promise.all(planned.map(async (s) => ({ ...s, outside: await countOutside(db, s, now) })));
}

async function countOutside(db: Db, { from, to, hours }: SeasonView, now: Date): Promise<number> {
  const booked = await upcoming(db, from, to, now).select(['starts_at', 'ends_at']).execute();
  return booked.filter((a) => {
    const start = Date.parse(a.starts_at);
    const minutes = minutesOfDay(clinicTimeKey(start));
    const periods = hours[weekdayOf(clinicDateKey(start))];
    const length = (Date.parse(a.ends_at) - start) / 60_000;
    return closedNotice({ periods, closure: null }, minutes, minutes + length) !== null;
  }).length;
}

/** Two periods on the same day would leave its hours in doubt. */
async function refuseOverlap(ctx: WriteContext, { from, to }: SeasonData, id: string | null) {
  if ((await readSeasons(ctx.trx, from, to)).some((s) => s.id !== id)) {
    throw new OpeningError('season_overlap');
  }
}

const seasonColumns = ({ name, from, to, hours }: SeasonData) => ({
  name,
  starts_on: from,
  ends_on: to,
  ...toColumns(hours),
});

export async function addSeason(ctx: WriteContext, input: SeasonData): Promise<void> {
  await refuseOverlap(ctx, input, null);
  const values = seasonColumns(input);
  const id = uuidv7(ctx.now.getTime());
  const meta = await syncedCreate(ctx, 'clinic_season', id, values);
  await ctx.trx
    .insertInto('clinic_season')
    .values({ id, ...values, ...meta })
    .execute();
}

async function currentSeason(ctx: WriteContext, id: string, baseVersion: number) {
  const current = await ctx.trx
    .selectFrom('clinic_season')
    .selectAll()
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!current) throw new OpeningError('season_not_found');
  if (current.version !== baseVersion) throw new OpeningError('stale_version');
  return current;
}

export async function updateSeason(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
  input: SeasonData,
): Promise<void> {
  const current = await currentSeason(ctx, id, baseVersion);
  await refuseOverlap(ctx, input, id);
  const values = seasonColumns(input);
  const changes = Object.fromEntries(
    Object.entries(values).filter(([key, value]) => current[key as keyof typeof values] !== value),
  ) as Partial<typeof values>;
  if (Object.keys(changes).length === 0) return;
  const meta = await syncedUpdate(ctx, 'clinic_season', id, baseVersion, changes);
  await ctx.trx
    .updateTable('clinic_season')
    .set({ ...changes, ...meta })
    .where('id', '=', id)
    .execute();
}

export async function removeSeason(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
): Promise<void> {
  await currentSeason(ctx, id, baseVersion);
  const meta = await syncedDelete(ctx, 'clinic_season', id, baseVersion);
  await ctx.trx.updateTable('clinic_season').set(meta).where('id', '=', id).execute();
}
