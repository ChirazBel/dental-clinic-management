/**
 * Reminder list (T3.9): the only writer of `reminder_call`. Every write goes through
 * recordChange() in the same transaction. Nothing is sent: a person calls the patients.
 */
import { clinicDateKey } from '@dcm/i18n';
import { addDays, uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import { isEditable, type AppointmentView } from '../../shared/appointments';
import { dayOpening } from '../../shared/opening';
import type { CallOutcome, ReminderList, ReminderView } from '../../shared/reminders';
import type { Database } from '../db/schema';
import { AppointmentError, getAppointment, listAppointments } from './appointments';
import { getOpening } from './opening';
import { syncedCreate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;

/** How far to look for the next working day: longer than any usual holiday. */
const LOOK_AHEAD_DAYS = 31;

const expected = (a: AppointmentView, now: Date) =>
  isEditable(a.status) && Date.parse(a.startsAt) > now.getTime();

/**
 * On a Saturday the patients of Monday are called, not those of a closed Sunday. A closed day with
 * an appointment all the same (an emergency) is not skipped.
 */
async function nextWorkingDay(db: Db, now: Date): Promise<string> {
  const from = addDays(clinicDateKey(now), 1);
  const to = addDays(from, LOOK_AHEAD_DAYS - 1);
  const opening = await getOpening(db, { from, to });
  const booked = new Set(
    (await listAppointments(db, { from, to }))
      .filter((a) => expected(a, now))
      .map((a) => clinicDateKey(Date.parse(a.startsAt))),
  );
  for (let day = from; day <= to; day = addDays(day, 1)) {
    // Null: the hours were never entered.
    if (booked.has(day) || dayOpening(opening, day).periods?.length !== 0) return day;
  }
  return from;
}

/** Appointments of a day that have not begun, by time, with what is needed to call. */
export async function listReminders(db: Db, date: string | null, now: Date): Promise<ReminderList> {
  const day = date ?? (await nextWorkingDay(db, now));
  const appointments = (await listAppointments(db, { from: day, to: day })).filter((a) =>
    expected(a, now),
  );
  if (appointments.length === 0) return { date: day, reminders: [] };
  const patients = await db
    .selectFrom('patient')
    .select(['id', 'phone_secondary', 'guardian_name', 'guardian_phone'])
    .where(
      'id',
      'in',
      appointments.map((a) => a.patient.id),
    )
    .execute();
  const contacts = new Map(patients.map((p) => [p.id, p]));
  const calls = await db
    .selectFrom('reminder_call')
    .select(['appointment_id', 'starts_at', 'outcome', 'created_at'])
    .where(
      'appointment_id',
      'in',
      appointments.map((a) => a.id),
    )
    .where('deleted_at', 'is', null)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  const reminders = appointments.map((appointment): ReminderView => {
    const contact = contacts.get(appointment.patient.id);
    const name = contact?.guardian_name ?? null;
    const phone = contact?.guardian_phone ?? null;
    return {
      appointment,
      phoneSecondary: contact?.phone_secondary ?? null,
      guardian: name || phone ? { name, phone } : null,
      calls: calls
        .filter((c) => c.appointment_id === appointment.id && c.starts_at === appointment.startsAt)
        .map((c) => ({ outcome: c.outcome, at: c.created_at })),
    };
  });
  return { date: day, reminders };
}

/**
 * Records a call that reached nobody. `version`: the appointment as the caller saw it, so that a
 * call about its previous time is not recorded for the new one.
 */
export async function recordCall(
  ctx: WriteContext,
  appointmentId: string,
  version: number,
  outcome: CallOutcome,
): Promise<void> {
  const appointment = await getAppointment(ctx.trx, appointmentId);
  if (appointment.version !== version || appointment.status !== 'scheduled') {
    throw new AppointmentError('appointment_changed');
  }
  if (!expected(appointment, ctx.now)) throw new AppointmentError('appointment_in_past');
  const values = { appointment_id: appointmentId, starts_at: appointment.startsAt, outcome };
  const id = uuidv7(ctx.now.getTime());
  const meta = await syncedCreate(ctx, 'reminder_call', id, values);
  await ctx.trx
    .insertInto('reminder_call')
    .values({ id, ...values, ...meta })
    .execute();
}
