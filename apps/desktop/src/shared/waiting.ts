/**
 * Waiting list contract (T3.17): the schemas validate the form in the renderer and every call
 * again in the main process. What suits a patient is decided here.
 */
import { z } from 'zod';
import {
  DURATION_STEP_MINUTES,
  MAX_DURATION_MINUTES,
  minutesOfDay,
  TimeInput,
  type PractitionerView,
} from './appointments';
import { WEEKDAYS, weekdayOf, type Weekday } from './opening';
import { clean, field, type PatientSummary } from './patients';

/** Codes are stored: never rename or reuse one. */
export const WAITING_PRIORITIES = ['normal', 'urgent'] as const;
export type WaitingPriority = (typeof WAITING_PRIORITIES)[number];

/** `booked`: an appointment was given from the list. `removed`: taken off without one. */
export const WAITING_STATUSES = ['waiting', 'booked', 'removed'] as const;
export type WaitingStatus = (typeof WAITING_STATUSES)[number];

/** Empty: any day. Kept in the order of the week, each day once. */
const DaysInput = z
  .array(z.enum(WEEKDAYS))
  .max(WEEKDAYS.length)
  .transform((days) => WEEKDAYS.filter((day) => days.includes(day)));

const editableFields = {
  /** Null: any dentist. */
  practitionerId: z.uuid().nullable(),
  durationMinutes: z
    .number()
    .int()
    .min(DURATION_STEP_MINUTES)
    .max(MAX_DURATION_MINUTES)
    .multipleOf(DURATION_STEP_MINUTES),
  priority: z.enum(WAITING_PRIORITIES),
  days: DaysInput,
  /** The whole appointment must fit between the two. Null: no limit. */
  timeFrom: TimeInput.nullable(),
  timeTo: TimeInput.nullable(),
  notes: field(z.string().max(500), (v) => clean(v).trim()),
};

const fits = (w: { durationMinutes: number; timeFrom: string | null; timeTo: string | null }) =>
  minutesOfDay(w.timeFrom ?? '00:00') + w.durationMinutes <= minutesOfDay(w.timeTo ?? '23:59');
const WINDOW_ISSUE = { path: ['timeTo'], message: 'waiting_window' };

export const WaitingUpdateSchema = z.object(editableFields).strict().refine(fits, WINDOW_ISSUE);
export type WaitingUpdateInput = z.input<typeof WaitingUpdateSchema>;
export type WaitingUpdateData = z.output<typeof WaitingUpdateSchema>;

export const WaitingInputSchema = z
  .object({ patientId: z.uuid(), ...editableFields })
  .strict()
  .refine(fits, WINDOW_ISSUE);
export type WaitingInput = z.input<typeof WaitingInputSchema>;
export type WaitingData = z.output<typeof WaitingInputSchema>;

/** The start of a free time: how long it may last depends on each patient. */
export const FreeSlotSchema = z
  .object({ practitionerId: z.uuid(), date: z.iso.date(), time: TimeInput })
  .strict();
export type FreeSlot = z.infer<typeof FreeSlotSchema>;

export interface WaitingView {
  id: string;
  patient: PatientSummary;
  /** Null: any dentist. `displayName` is null if the account is not on this computer. */
  practitioner: { id: string; displayName: PractitionerView['displayName'] | null } | null;
  durationMinutes: number;
  priority: WaitingPriority;
  days: Weekday[];
  timeFrom: string | null;
  timeTo: string | null;
  notes: string | null;
  /** When the patient was put on the list. */
  since: string;
  /** The patient may already have a later appointment and wait for an earlier one. */
  nextAppointment: { id: string; startsAt: string } | null;
  /** Version the next change is based on. */
  version: number;
}

/** Whether an appointment starting then is within what the patient asked for. */
export function suits(
  w: Pick<WaitingView, 'practitioner' | 'durationMinutes' | 'days' | 'timeFrom' | 'timeTo'>,
  slot: FreeSlot,
): boolean {
  const start = minutesOfDay(slot.time);
  const end = start + w.durationMinutes;
  return (
    (w.practitioner === null || w.practitioner.id === slot.practitionerId) &&
    (w.days.length === 0 || w.days.includes(weekdayOf(slot.date))) &&
    (w.timeFrom === null || minutesOfDay(w.timeFrom) <= start) &&
    end <= (w.timeTo === null ? 24 * 60 - 1 : minutesOfDay(w.timeTo))
  );
}
