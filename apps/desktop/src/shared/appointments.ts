/**
 * Appointment contract (T3.5): the schemas validate the form in the renderer and every call
 * again in the main process; views are what the renderer receives.
 */
import { clinicDateKey } from '@dcm/i18n';
import { daysBetween } from '@dcm/shared';
import { z } from 'zod';
import type { TypeColour } from './appointment-types';
import type { ClosedNotice } from './opening';
import { clean, field, type PatientSummary } from './patients';

export const APPOINTMENT_STATUSES = [
  'scheduled',
  'confirmed',
  'arrived',
  'in_chair',
  'completed',
  'cancelled',
  'no_show',
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

/** Codes, never free text: a reason typed by hand could hold medical information. */
export const CANCEL_REASONS = ['patient', 'clinic', 'entered_in_error'] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

/** The appointment no longer takes up the dentist's time. */
export const isReleased = (status: AppointmentStatus) =>
  status === 'cancelled' || status === 'no_show';

/** Only an appointment that has not started can be moved or edited. */
export const isEditable = (status: AppointmentStatus) =>
  status === 'scheduled' || status === 'confirmed';

/** The usual next step comes first; the others correct a mistake or end the appointment. */
export const STATUS_TRANSITIONS: Record<AppointmentStatus, readonly AppointmentStatus[]> = {
  scheduled: ['confirmed', 'arrived', 'no_show', 'cancelled'],
  confirmed: ['arrived', 'scheduled', 'no_show', 'cancelled'],
  arrived: ['in_chair', 'completed', 'confirmed', 'cancelled'],
  in_chair: ['completed', 'arrived'],
  completed: ['in_chair'],
  cancelled: ['scheduled'],
  no_show: ['arrived', 'scheduled'],
};

/** Nobody arrives before the day of the appointment, or misses one that has not begun. */
export function isStatusPossibleAt(
  status: AppointmentStatus,
  startsAt: string,
  now: number,
): boolean {
  const start = Date.parse(startsAt);
  if (status === 'no_show') return start <= now;
  if (status === 'arrived' || status === 'in_chair' || status === 'completed') {
    return clinicDateKey(start) <= clinicDateKey(now);
  }
  return true;
}

export const DURATION_STEP_MINUTES = 5;
export const MAX_DURATION_MINUTES = 480;

/** A time of day in the clinic, `HH:MM` on 24 hours. */
export const TimeInput = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const minutesOfDay = (time: string) =>
  Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export const DurationInput = z
  .number()
  .int()
  .min(DURATION_STEP_MINUTES)
  .max(MAX_DURATION_MINUTES)
  .multipleOf(DURATION_STEP_MINUTES);

const editableFields = {
  practitionerId: z.uuid(),
  /** Day and time in the clinic (Africa/Tunis); the main process converts them to an instant. */
  date: z.iso.date(),
  time: TimeInput,
  durationMinutes: DurationInput,
  /** Null: no type. Never absent, so that a caller cannot drop the type by leaving it out. */
  typeId: z.uuid().nullable(),
  notes: field(z.string().max(500), (v) => clean(v).trim()),
};

/** An appointment ends on the day it starts. */
const endsSameDay = (a: { time: string; durationMinutes: number }) =>
  minutesOfDay(a.time) + a.durationMinutes < 24 * 60;
const END_ISSUE = { path: ['durationMinutes'], message: 'appointment_past_midnight' };

export const AppointmentUpdateSchema = z
  .object(editableFields)
  .strict()
  .refine(endsSameDay, END_ISSUE);
export type AppointmentUpdateInput = z.input<typeof AppointmentUpdateSchema>;
export type AppointmentUpdateData = z.output<typeof AppointmentUpdateSchema>;

export const AppointmentInputSchema = z
  .object({ patientId: z.uuid(), ...editableFields })
  .strict()
  .refine(endsSameDay, END_ISSUE);
export type AppointmentInput = z.input<typeof AppointmentInputSchema>;
export type AppointmentData = z.output<typeof AppointmentInputSchema>;

export const AppointmentStatusChangeSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('cancelled'), reason: z.enum(CANCEL_REASONS) }).strict(),
  z
    .object({
      status: z.enum(['scheduled', 'confirmed', 'arrived', 'in_chair', 'completed', 'no_show']),
    })
    .strict(),
]);
export type AppointmentStatusChange = z.infer<typeof AppointmentStatusChangeSchema>;

/** The user was shown what is unusual about that time and confirmed. */
export const BookingOptionsSchema = z.object({ confirmed: z.boolean() }).strict();
export type BookingOptions = z.infer<typeof BookingOptionsSchema>;

/** Six weeks: the longest month view. */
export const MAX_CALENDAR_DAYS = 42;
export const AppointmentListQuerySchema = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .strict()
  .refine((q) => q.from <= q.to && daysBetween(q.from, q.to) < MAX_CALENDAR_DAYS, {
    path: ['to'],
    message: 'date_range',
  });
export type AppointmentListQuery = z.infer<typeof AppointmentListQuerySchema>;

export interface PractitionerView {
  id: string;
  displayName: string;
}

export interface AppointmentView {
  id: string;
  patient: PatientSummary;
  /** `displayName` is null if the account is not on this computer. */
  practitioner: { id: string; displayName: string | null };
  /** Also a type the clinic has removed since. `name` is null if it is not on this computer. */
  type: { id: string; name: string | null; colour: TypeColour | null } | null;
  startsAt: string;
  endsAt: string;
  status: AppointmentStatus;
  cancelReason: CancelReason | null;
  notes: string | null;
  /** Version the next change is based on. */
  version: number;
}

/** The appointments of one patient (T3.8). */
export interface PatientVisits {
  /** Expected today or later, or in progress: the next one first. */
  upcoming: AppointmentView[];
  /** All the others, cancelled and missed ones included: the latest first. */
  history: AppointmentView[];
}

export type AppointmentSaveResult =
  | { status: 'saved'; appointment: AppointmentView }
  /**
   * Nothing was saved: the user decides whether to book over these appointments, or while the
   * clinic is closed. At least one of the two applies.
   */
  | { status: 'confirm'; overlaps: AppointmentView[]; closed: ClosedNotice | null };
