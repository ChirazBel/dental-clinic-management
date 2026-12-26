/**
 * Opening hours and closed days (T3.7): the schemas validate the forms in the renderer and every
 * call again in the main process. What is open on a day is decided here, for the calendar and for
 * the check made before an appointment is saved.
 */
import { daysBetween, HOLIDAYS, weekOf } from '@dcm/shared';
import { z } from 'zod';
import { minutesOfDay, TimeInput } from './appointments';
import { field } from './patients';

/** Columns of `clinic_hours`, from Monday. */
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const weekdayOf = (date: string): Weekday => WEEKDAYS[weekOf(date).indexOf(date)]!;

const PeriodSchema = z
  .object({ from: TimeInput, to: TimeInput })
  .strict()
  .refine((p) => p.from < p.to, { path: ['to'], message: 'hours_order' });
export type Period = z.infer<typeof PeriodSchema>;

/** Two periods: one break in the day. */
export const MAX_PERIODS = 2;
/** Empty: closed that day. */
export const DayHoursSchema = z
  .array(PeriodSchema)
  .max(MAX_PERIODS)
  .refine((day) => day.every((p, i) => i === 0 || day[i - 1]!.to < p.from), {
    message: 'hours_order',
  });

export const OpeningHoursSchema = z
  .object({
    mon: DayHoursSchema,
    tue: DayHoursSchema,
    wed: DayHoursSchema,
    thu: DayHoursSchema,
    fri: DayHoursSchema,
    sat: DayHoursSchema,
    sun: DayHoursSchema,
  } satisfies Record<Weekday, unknown>)
  .strict();
export type OpeningHours = z.infer<typeof OpeningHoursSchema>;

/** Codes are stored: never rename or reuse one. */
export const CLOSURE_REASONS = [...HOLIDAYS, 'leave', 'training', 'other'] as const;
export type ClosureReason = (typeof CLOSURE_REASONS)[number];

export const MAX_CLOSURE_DAYS = 366;
export const ClosureInputSchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    reason: z.enum(CLOSURE_REASONS),
    label: field(z.string().max(80)),
  })
  .strict()
  .refine((c) => c.from <= c.to && daysBetween(c.from, c.to) < MAX_CLOSURE_DAYS, {
    path: ['to'],
    message: 'closure_range',
  });
export type ClosureInput = z.input<typeof ClosureInputSchema>;
export type ClosureData = z.output<typeof ClosureInputSchema>;

/** Several at once: the public holidays of a year. */
export const ClosureListSchema = z.array(ClosureInputSchema).min(1).max(50);

export const OpeningQuerySchema = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .strict()
  .refine((q) => q.from <= q.to, { path: ['to'], message: 'date_range' });
export type OpeningQuery = z.infer<typeof OpeningQuerySchema>;

export interface ClosureView {
  id: string;
  from: string;
  to: string;
  reason: ClosureReason;
  label: string | null;
  version: number;
}

/** For the administrator: how many appointments are booked on those days, and nothing else. */
export interface PlannedClosureView extends ClosureView {
  booked: number;
}

export interface OpeningView {
  /** Null until an administrator enters them: nothing is then considered closed. */
  hours: OpeningHours | null;
  /** Version the next change of the hours is based on. */
  hoursVersion: number | null;
  /** Closures that touch the days asked for, in order. */
  closures: ClosureView[];
}

export interface DayOpening {
  /** Null: not known. Empty: closed all day. */
  periods: Period[] | null;
  closure: ClosureView | null;
}

export function dayOpening(
  opening: Pick<OpeningView, 'hours' | 'closures'>,
  date: string,
): DayOpening {
  const closure = opening.closures.find((c) => c.from <= date && date <= c.to) ?? null;
  return { closure, periods: closure ? [] : (opening.hours?.[weekdayOf(date)] ?? null) };
}

/** Why the clinic is closed at the time of an appointment. */
export type ClosedNotice =
  | { kind: 'closure'; closure: ClosureView }
  | { kind: 'closed_day' }
  | { kind: 'outside_hours'; periods: Period[] };

/** `start` and `end` in minutes after midnight, clinic time. Null: open, or not known. */
export function closedNotice(
  { periods, closure }: DayOpening,
  start: number,
  end: number,
): ClosedNotice | null {
  if (closure) return { kind: 'closure', closure };
  if (!periods) return null;
  if (periods.length === 0) return { kind: 'closed_day' };
  const open = periods.some((p) => minutesOfDay(p.from) <= start && end <= minutesOfDay(p.to));
  return open ? null : { kind: 'outside_hours', periods };
}
