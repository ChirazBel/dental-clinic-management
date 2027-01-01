/**
 * Appointments (T3.5): the only writer of the `appointment` table. Every write goes through
 * recordChange() in the same transaction. Nothing is deleted: an appointment entered by mistake
 * is cancelled with that reason.
 */
import { clinicDateKey, clinicTimeKey } from '@dcm/i18n';
import { uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import {
  isEditable,
  isReleased,
  isStatusPossibleAt,
  MAX_DURATION_MINUTES,
  minutesOfDay,
  STATUS_TRANSITIONS,
  type AppointmentData,
  type AppointmentListQuery,
  type AppointmentSaveResult,
  type AppointmentStatusChange,
  type AppointmentUpdateData,
  type AppointmentView,
  type BookingOptions,
  type PatientVisits,
  type PractitionerView,
} from '../../shared/appointments';
import { closedNotice, dayOpening, type ClosedNotice } from '../../shared/opening';
import { zonedTime } from '../backup/schedule';
import type { Database } from '../db/schema';
import { listAppointmentTypes } from './appointment-types';
import { dayRangeUtc } from './audit-review';
import { getOpening } from './opening';
import { keptFileId, patientFileIds } from './patient-files';
import { getPatient } from './patients';
import { syncedCreate, syncedUpdate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;

export class AppointmentError extends Error {
  constructor(
    readonly code:
      | 'appointment_not_found'
      | 'appointment_changed'
      | 'appointment_in_past'
      | 'appointment_not_editable'
      | 'appointment_type_unavailable'
      | 'practitioner_unavailable'
      | 'status_not_allowed'
      | 'status_too_early',
  ) {
    super(code);
    this.name = 'AppointmentError';
  }
}

const MINUTE_MS = 60_000;

function appointments(db: Db) {
  return (
    db
      .selectFrom('appointment as a')
      .innerJoin('patient as own', 'own.id', 'a.patient_id')
      .innerJoin('patient as p', (join) => join.on('p.id', '=', keptFileId))
      .leftJoin('user_account as u', 'u.id', 'a.practitioner_id')
      // Removed types too: the appointment keeps its type.
      .leftJoin('appointment_type as ty', 'ty.id', 'a.type_id')
      .select([
        'a.id',
        'a.practitioner_id',
        'a.starts_at',
        'a.ends_at',
        'a.status',
        'a.cancel_reason',
        'a.notes',
        'a.version',
        'a.type_id',
        'ty.name as type_name',
        'ty.colour as type_colour',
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
      .where('a.deleted_at', 'is', null)
  );
}

type Row = Awaited<ReturnType<ReturnType<typeof appointments>['execute']>>[number];

function toView(row: Row): AppointmentView {
  return {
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
    practitioner: { id: row.practitioner_id, displayName: row.display_name },
    type: row.type_id ? { id: row.type_id, name: row.type_name, colour: row.type_colour } : null,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    status: row.status,
    cancelReason: row.cancel_reason,
    notes: row.notes,
    version: row.version,
  };
}

export async function getAppointment(db: Db, id: string): Promise<AppointmentView> {
  const row = await appointments(db).where('a.id', '=', id).executeTakeFirst();
  if (!row) throw new AppointmentError('appointment_not_found');
  return toView(row);
}

/** Every appointment starting on the given days (inclusive), cancelled ones included. */
export async function listAppointments(
  db: Db,
  query: AppointmentListQuery,
): Promise<AppointmentView[]> {
  const { start, end } = dayRangeUtc(query.from, query.to);
  const rows = await appointments(db)
    .where('a.starts_at', '>=', start)
    .where('a.starts_at', '<', end)
    .orderBy('a.starts_at')
    .orderBy('a.id')
    .execute();
  return rows.map(toView);
}

/**
 * Every appointment of a patient. One of an earlier day is in the history whatever its status: if
 * nobody recorded what became of it, that shows.
 */
export async function listPatientVisits(
  db: Db,
  patientId: string,
  now: Date,
): Promise<PatientVisits> {
  await getPatient(db, patientId);
  const rows = await appointments(db)
    .where('a.patient_id', 'in', await patientFileIds(db, patientId))
    .orderBy('a.starts_at')
    .orderBy('a.id')
    .execute();
  const today = clinicDateKey(now);
  const visits: PatientVisits = { upcoming: [], history: [] };
  for (const visit of rows.map(toView)) {
    const over = isReleased(visit.status) || visit.status === 'completed';
    const expected = !over && clinicDateKey(Date.parse(visit.startsAt)) >= today;
    visits[expected ? 'upcoming' : 'history'].push(visit);
  }
  visits.history.reverse();
  return visits;
}

/**
 * The visit of a patient on a day, if any, for what is recorded about that day: with the given
 * dentist rather than with another.
 */
export async function visitOfDay(
  db: Db,
  patientId: string,
  day: string,
  practitionerId: string,
): Promise<string | null> {
  const visits = await db
    .selectFrom('appointment')
    .select(['id', 'starts_at', 'practitioner_id'])
    .where('patient_id', 'in', await patientFileIds(db, patientId))
    .where('deleted_at', 'is', null)
    .where('status', 'not in', ['cancelled', 'no_show'])
    .orderBy('starts_at')
    .execute();
  const ofDay = visits.filter((v) => clinicDateKey(Date.parse(v.starts_at)) === day);
  return (ofDay.find((v) => v.practitioner_id === practitionerId) ?? ofDay[0])?.id ?? null;
}

/** Active accounts with the dentist role: only a name and an id leave the accounts tables. */
export async function listPractitioners(db: Db): Promise<PractitionerView[]> {
  const rows = await db
    .selectFrom('user_account as u')
    .innerJoin('user_role as r', 'r.user_id', 'u.id')
    .select(['u.id', 'u.display_name'])
    .where('r.role_code', '=', 'dentist')
    .where('r.deleted_at', 'is', null)
    .where('u.status', '=', 'active')
    .where('u.deleted_at', 'is', null)
    .orderBy('u.display_name')
    .orderBy('u.id')
    .execute();
  return rows.map((row) => ({ id: row.id, displayName: row.display_name }));
}

export async function requirePractitioner(db: Db, id: string): Promise<void> {
  if (!(await listPractitioners(db)).some((p) => p.id === id)) {
    throw new AppointmentError('practitioner_unavailable');
  }
}

async function requireType(db: Db, id: string | null): Promise<void> {
  if (id && !(await listAppointmentTypes(db)).some((type) => type.id === id)) {
    throw new AppointmentError('appointment_type_unavailable');
  }
}

interface Slot {
  /** The appointment being changed, which does not overlap itself. */
  id: string | null;
  patientId: string;
  practitionerId: string;
  startsAt: string;
  endsAt: string;
}

/** Appointments of the same dentist or of the same patient during that time. */
async function findOverlaps(db: Db, slot: Slot): Promise<AppointmentView[]> {
  // No appointment is longer than this, so the index on the start narrows the search.
  const earliest = new Date(
    Date.parse(slot.startsAt) - MAX_DURATION_MINUTES * MINUTE_MS,
  ).toISOString();
  const files = await patientFileIds(db, slot.patientId);
  let query = appointments(db)
    .where('a.starts_at', '>=', earliest)
    .where('a.starts_at', '<', slot.endsAt)
    .where('a.ends_at', '>', slot.startsAt)
    .where('a.status', 'not in', ['cancelled', 'no_show'])
    .where((eb) =>
      eb.or([eb('a.practitioner_id', '=', slot.practitionerId), eb('a.patient_id', 'in', files)]),
    )
    .orderBy('a.starts_at')
    .orderBy('a.id');
  if (slot.id) query = query.where('a.id', '!=', slot.id);
  return (await query.execute()).map(toView);
}

/** Whether the clinic is closed during that time. */
async function findClosed(
  db: Db,
  { startsAt, endsAt }: Pick<Slot, 'startsAt' | 'endsAt'>,
): Promise<ClosedNotice | null> {
  const start = Date.parse(startsAt);
  const day = clinicDateKey(start);
  const from = minutesOfDay(clinicTimeKey(start));
  const opening = dayOpening(await getOpening(db, { from: day, to: day }), day);
  return closedNotice(opening, from, from + (Date.parse(endsAt) - start) / MINUTE_MS);
}

/** What the user must confirm before that time is given; null if nothing. */
export async function needsConfirmation(
  db: Db,
  slot: Slot,
  checkOpening = true,
): Promise<Extract<AppointmentSaveResult, { status: 'confirm' }> | null> {
  const overlaps = await findOverlaps(db, slot);
  const closed = checkOpening ? await findClosed(db, slot) : null;
  return overlaps.length > 0 || closed ? { status: 'confirm', overlaps, closed } : null;
}

export function slotTimes(
  input: Pick<AppointmentUpdateData, 'date' | 'time' | 'durationMinutes'>,
): { starts_at: string; ends_at: string } {
  const [year, month, day] = input.date.split('-').map(Number) as [number, number, number];
  const minutes = minutesOfDay(input.time);
  const start = zonedTime({
    year,
    month,
    day,
    hour: Math.floor(minutes / 60),
    minute: minutes % 60,
  });
  return {
    starts_at: start.toISOString(),
    ends_at: new Date(start.getTime() + input.durationMinutes * MINUTE_MS).toISOString(),
  };
}

/** Earlier today is allowed (a patient who walked in); an earlier day is a typing mistake. */
function refusePastDay(startsAt: string, now: Date): void {
  if (clinicDateKey(Date.parse(startsAt)) < clinicDateKey(now)) {
    throw new AppointmentError('appointment_in_past');
  }
}

export async function createAppointment(
  ctx: WriteContext,
  input: AppointmentData,
  options: BookingOptions,
): Promise<AppointmentSaveResult> {
  await getPatient(ctx.trx, input.patientId);
  await requirePractitioner(ctx.trx, input.practitionerId);
  await requireType(ctx.trx, input.typeId);
  const times = slotTimes(input);
  refusePastDay(times.starts_at, ctx.now);
  if (!options.confirmed) {
    const question = await needsConfirmation(ctx.trx, {
      id: null,
      patientId: input.patientId,
      practitionerId: input.practitionerId,
      startsAt: times.starts_at,
      endsAt: times.ends_at,
    });
    if (question) return question;
  }
  const values = {
    patient_id: input.patientId,
    practitioner_id: input.practitionerId,
    type_id: input.typeId,
    ...times,
    status: 'scheduled' as const,
    cancel_reason: null,
    notes: input.notes,
  };
  const id = uuidv7(ctx.now.getTime());
  const meta = await syncedCreate(ctx, 'appointment', id, values);
  await ctx.trx
    .insertInto('appointment')
    .values({ id, ...values, ...meta })
    .execute();
  return { status: 'saved', appointment: await getAppointment(ctx.trx, id) };
}

async function currentVersion(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
): Promise<AppointmentView> {
  const current = await getAppointment(ctx.trx, id);
  if (current.version !== baseVersion) throw new AppointmentError('appointment_changed');
  return current;
}

/** Moves or edits an appointment that has not started. */
export async function updateAppointment(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
  input: AppointmentUpdateData,
  options: BookingOptions,
): Promise<AppointmentSaveResult> {
  const current = await currentVersion(ctx, id, baseVersion);
  if (!isEditable(current.status)) throw new AppointmentError('appointment_not_editable');
  const times = slotTimes(input);
  const moved = times.starts_at !== current.startsAt;
  const retimed = moved || times.ends_at !== current.endsAt;
  const otherPractitioner = input.practitionerId !== current.practitioner.id;
  if (otherPractitioner) await requirePractitioner(ctx.trx, input.practitionerId);
  const otherType = input.typeId !== (current.type?.id ?? null);
  if (otherType) await requireType(ctx.trx, input.typeId);
  if (moved) refusePastDay(times.starts_at, ctx.now);

  const changes = {
    ...(otherPractitioner && { practitioner_id: input.practitionerId }),
    ...(otherType && { type_id: input.typeId }),
    // Always both: merging one computer's start with another's end could give a nonsense time.
    ...(retimed && times),
    ...(input.notes !== current.notes && { notes: input.notes }),
    // The patient confirmed the previous time, not this one.
    ...(moved && current.status === 'confirmed' && { status: 'scheduled' as const }),
  };
  if (Object.keys(changes).length === 0) return { status: 'saved', appointment: current };
  if (!options.confirmed && (otherPractitioner || retimed)) {
    const question = await needsConfirmation(
      ctx.trx,
      {
        id,
        patientId: current.patient.id,
        practitionerId: input.practitionerId,
        startsAt: times.starts_at,
        endsAt: times.ends_at,
      },
      retimed,
    );
    if (question) return question;
  }
  const meta = await syncedUpdate(ctx, 'appointment', id, baseVersion, changes);
  await ctx.trx
    .updateTable('appointment')
    .set({ ...changes, ...meta })
    .where('id', '=', id)
    .execute();
  return { status: 'saved', appointment: await getAppointment(ctx.trx, id) };
}

export async function setAppointmentStatus(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
  change: AppointmentStatusChange,
  options: BookingOptions,
): Promise<AppointmentSaveResult> {
  const current = await currentVersion(ctx, id, baseVersion);
  if (!STATUS_TRANSITIONS[current.status].includes(change.status)) {
    throw new AppointmentError('status_not_allowed');
  }
  if (!isStatusPossibleAt(change.status, current.startsAt, ctx.now.getTime())) {
    throw new AppointmentError('status_too_early');
  }
  // Its time was free in the meantime and may have been given to someone else.
  if (isReleased(current.status) && !options.confirmed) {
    const question = await needsConfirmation(ctx.trx, {
      id,
      patientId: current.patient.id,
      practitionerId: current.practitioner.id,
      startsAt: current.startsAt,
      endsAt: current.endsAt,
    });
    if (question) return question;
  }
  const reason = change.status === 'cancelled' ? change.reason : null;
  const changes = {
    status: change.status,
    ...(reason !== current.cancelReason && { cancel_reason: reason }),
  };
  const meta = await syncedUpdate(ctx, 'appointment', id, baseVersion, changes);
  await ctx.trx
    .updateTable('appointment')
    .set({ ...changes, ...meta })
    .where('id', '=', id)
    .execute();
  return { status: 'saved', appointment: await getAppointment(ctx.trx, id) };
}
