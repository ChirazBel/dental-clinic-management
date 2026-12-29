/**
 * Waiting list (T3.17): the only writer of `waiting_list_entry`. Every write goes through
 * recordChange() in the same transaction. Nothing is deleted: a patient leaves the list booked
 * or removed. A free time is only ever proposed; the patient is called before anything is booked.
 */
import { uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import type {
  AppointmentSaveResult,
  AppointmentUpdateData,
  BookingOptions,
} from '../../shared/appointments';
import type { Weekday } from '../../shared/opening';
import {
  suits,
  type FreeSlot,
  type WaitingData,
  type WaitingUpdateData,
  type WaitingView,
} from '../../shared/waiting';
import type { Database } from '../db/schema';
import {
  createAppointment,
  listPractitioners,
  needsConfirmation,
  requirePractitioner,
  slotTimes,
} from './appointments';
import { keptFileId, patientFileIds } from './patient-files';
import { getPatient } from './patients';
import { syncedCreate, syncedUpdate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;

export class WaitingError extends Error {
  constructor(
    readonly code:
      'waiting_entry_not_found' | 'waiting_entry_closed' | 'already_waiting' | 'stale_version',
  ) {
    super(code);
    this.name = 'WaitingError';
  }
}

function entries(db: Db) {
  return db
    .selectFrom('waiting_list_entry as w')
    .innerJoin('patient as own', 'own.id', 'w.patient_id')
    .innerJoin('patient as p', (join) => join.on('p.id', '=', keptFileId))
    .leftJoin('user_account as u', 'u.id', 'w.practitioner_id')
    .select([
      'w.id',
      'w.practitioner_id',
      'w.duration_minutes',
      'w.priority',
      'w.days',
      'w.time_from',
      'w.time_to',
      'w.notes',
      'w.status',
      'w.created_at',
      'w.version',
      'p.id as patient_id',
      'p.file_number',
      'p.last_name',
      'p.first_name',
      'p.last_name_ar',
      'p.first_name_ar',
      'p.birth_date',
      'p.phone_primary',
      'u.display_name',
    ])
    .where('w.deleted_at', 'is', null);
}

type Row = Awaited<ReturnType<ReturnType<typeof entries>['execute']>>[number];

/** The first appointment still to come of each of these patients. */
async function nextAppointments(db: Db, patientIds: string[], now: Date) {
  const next = new Map<string, NonNullable<WaitingView['nextAppointment']>>();
  if (patientIds.length === 0) return next;
  const rows = await db
    .selectFrom('appointment as a')
    .innerJoin('patient as own', 'own.id', 'a.patient_id')
    .select(['a.id', 'a.starts_at', keptFileId.as('patient_id')])
    .where(keptFileId, 'in', patientIds)
    .where('a.starts_at', '>=', now.toISOString())
    .where('a.status', 'in', ['scheduled', 'confirmed'])
    .where('a.deleted_at', 'is', null)
    .orderBy('a.starts_at', 'desc')
    .execute();
  // Latest first: the soonest is written last.
  for (const row of rows) next.set(row.patient_id, { id: row.id, startsAt: row.starts_at });
  return next;
}

async function toViews(db: Db, rows: Row[], now: Date): Promise<WaitingView[]> {
  const next = await nextAppointments(
    db,
    rows.map((row) => row.patient_id),
    now,
  );
  return rows.map((row) => ({
    id: row.id,
    patient: {
      id: row.patient_id,
      fileNumber: row.file_number,
      lastName: row.last_name,
      firstName: row.first_name,
      lastNameAr: row.last_name_ar,
      firstNameAr: row.first_name_ar,
      birthDate: row.birth_date,
      phonePrimary: row.phone_primary,
    },
    practitioner: row.practitioner_id
      ? { id: row.practitioner_id, displayName: row.display_name }
      : null,
    durationMinutes: row.duration_minutes,
    priority: row.priority,
    days: JSON.parse(row.days) as Weekday[],
    timeFrom: row.time_from,
    timeTo: row.time_to,
    notes: row.notes,
    since: row.created_at,
    nextAppointment: next.get(row.patient_id) ?? null,
    version: row.version,
  }));
}

/** Patients waiting: urgent first, then whoever has waited longest. */
export async function listWaiting(db: Db, now: Date): Promise<WaitingView[]> {
  const rows = await entries(db)
    .where('w.status', '=', 'waiting')
    .orderBy((eb) => eb.case().when('w.priority', '=', 'urgent').then(0).else(1).end())
    .orderBy('w.created_at')
    .orderBy('w.id')
    .execute();
  return toViews(db, rows, now);
}

/** The entry of a patient who is still waiting. */
async function getWaiting(db: Db, id: string, now: Date): Promise<WaitingView> {
  const row = await entries(db).where('w.id', '=', id).executeTakeFirst();
  if (!row) throw new WaitingError('waiting_entry_not_found');
  if (row.status !== 'waiting') throw new WaitingError('waiting_entry_closed');
  return (await toViews(db, [row], now))[0]!;
}

/**
 * Who could be offered that time, in the order of the list: only patients it suits and whose
 * whole appointment fits: before the dentist's next one and within the opening hours.
 */
export async function matchWaiting(db: Db, slot: FreeSlot, now: Date): Promise<WaitingView[]> {
  if (!(await listPractitioners(db)).some((p) => p.id === slot.practitionerId)) return [];
  const candidates = (await listWaiting(db, now)).filter((w) => suits(w, slot));
  const matches: WaitingView[] = [];
  for (const entry of candidates) {
    const { starts_at, ends_at } = slotTimes({ ...slot, durationMinutes: entry.durationMinutes });
    if (starts_at < now.toISOString()) return [];
    const question = await needsConfirmation(db, {
      id: null,
      patientId: entry.patient.id,
      practitionerId: slot.practitionerId,
      startsAt: starts_at,
      endsAt: ends_at,
    });
    if (!question) matches.push(entry);
  }
  return matches;
}

function columns(input: WaitingUpdateData) {
  return {
    practitioner_id: input.practitionerId,
    duration_minutes: input.durationMinutes,
    priority: input.priority,
    days: JSON.stringify(input.days),
    time_from: input.timeFrom,
    time_to: input.timeTo,
    notes: input.notes,
  };
}

export async function addWaiting(ctx: WriteContext, input: WaitingData): Promise<WaitingView> {
  await getPatient(ctx.trx, input.patientId);
  if (input.practitionerId) await requirePractitioner(ctx.trx, input.practitionerId);
  const already = await entries(ctx.trx)
    .where('w.patient_id', 'in', await patientFileIds(ctx.trx, input.patientId))
    .where('w.status', '=', 'waiting')
    .executeTakeFirst();
  if (already) throw new WaitingError('already_waiting');
  const values = {
    patient_id: input.patientId,
    ...columns(input),
    status: 'waiting' as const,
    appointment_id: null,
  };
  const id = uuidv7(ctx.now.getTime());
  const meta = await syncedCreate(ctx, 'waiting_list_entry', id, values);
  await ctx.trx
    .insertInto('waiting_list_entry')
    .values({ id, ...values, ...meta })
    .execute();
  return getWaiting(ctx.trx, id, ctx.now);
}

async function change(
  ctx: WriteContext,
  { id, version }: Pick<WaitingView, 'id' | 'version'>,
  changes: Partial<ReturnType<typeof columns>> & {
    status?: 'booked' | 'removed';
    appointment_id?: string;
  },
): Promise<void> {
  const meta = await syncedUpdate(ctx, 'waiting_list_entry', id, version, changes);
  await ctx.trx
    .updateTable('waiting_list_entry')
    .set({ ...changes, ...meta })
    .where('id', '=', id)
    .execute();
}

async function currentVersion(ctx: WriteContext, id: string, baseVersion: number) {
  const current = await getWaiting(ctx.trx, id, ctx.now);
  if (current.version !== baseVersion) throw new WaitingError('stale_version');
  return current;
}

export async function updateWaiting(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
  input: WaitingUpdateData,
): Promise<WaitingView> {
  const current = await currentVersion(ctx, id, baseVersion);
  if (input.practitionerId && input.practitionerId !== current.practitioner?.id) {
    await requirePractitioner(ctx.trx, input.practitionerId);
  }
  const before = columns({ ...current, practitionerId: current.practitioner?.id ?? null });
  const after = columns(input);
  const keys = (Object.keys(after) as (keyof typeof after)[]).filter((k) => after[k] !== before[k]);
  if (keys.length === 0) return current;
  // Always together: one computer's start merged with another's end could leave no time at all.
  const window = ['time_from', 'time_to', 'duration_minutes'] as const;
  const changed = new Set([...keys, ...(window.some((k) => keys.includes(k)) ? window : [])]);
  await change(ctx, current, Object.fromEntries([...changed].map((key) => [key, after[key]])));
  return getWaiting(ctx.trx, id, ctx.now);
}

export async function removeWaiting(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
): Promise<void> {
  await change(ctx, await currentVersion(ctx, id, baseVersion), { status: 'removed' });
}

/**
 * Books an appointment for a patient of the list, who leaves it in the same transaction: the
 * same entry cannot be booked twice. The checks are those of any appointment.
 */
export async function bookWaiting(
  ctx: WriteContext,
  id: string,
  input: AppointmentUpdateData,
  options: BookingOptions,
): Promise<AppointmentSaveResult> {
  const entry = await getWaiting(ctx.trx, id, ctx.now);
  const result = await createAppointment(ctx, { ...input, patientId: entry.patient.id }, options);
  if (result.status === 'saved') {
    await change(ctx, entry, { status: 'booked', appointment_id: result.appointment.id });
  }
  return result;
}
