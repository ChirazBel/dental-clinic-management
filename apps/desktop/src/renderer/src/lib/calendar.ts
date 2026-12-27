import { clinicDateKey, clinicTimeKey } from '@dcm/i18n';
import { addDays, addMonths, monthWeeks, toAsciiDigits, weekOf } from '@dcm/shared';
import {
  DURATION_STEP_MINUTES,
  MAX_DURATION_MINUTES,
  minutesOfDay,
  type AppointmentView,
} from '../../../shared/appointments';
import type { DayOpening } from '../../../shared/opening';

export const CALENDAR_VIEWS = ['day', 'week', 'month'] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];

/** The days a view shows, in order. */
export function visibleDays(view: CalendarView, date: string): string[] {
  if (view === 'day') return [date];
  return view === 'week' ? weekOf(date) : monthWeeks(date).flat();
}

/** The date to show after "previous" (-1) or "next" (1). */
export function stepDate(view: CalendarView, date: string, step: -1 | 1): string {
  if (view === 'month') return addMonths(date, step);
  return addDays(date, view === 'week' ? 7 * step : step);
}

/**
 * A time as people type it (9:30, 9h30, 930, ٩:٣٠) as HH:MM. Anything else is returned as it is,
 * for the validation to refuse.
 */
export function normalizeTime(text: string): string {
  const compact = toAsciiDigits(text).replace(/\s/g, '');
  const match =
    /^(\d{1,2})[:h.](\d{2})$/i.exec(compact) ??
    /^(\d{1,2})(\d{2})$/.exec(compact) ??
    /^(\d{1,2})h?$/i.exec(compact);
  if (!match) return compact;
  return `${match[1]!.padStart(2, '0')}:${match[2] ?? '00'}`;
}

/** `HH:MM` of a number of minutes after midnight. */
export function timeOfMinutes(minutes: number): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

export interface PlacedAppointment {
  appointment: AppointmentView;
  /** Minutes after midnight, clinic time. */
  start: number;
  end: number;
  /** Position among the appointments shown side by side. */
  lane: number;
  lanes: number;
}

/** Shorter appointments are drawn this long, so that their text can be read. */
export const MIN_DRAWN_MINUTES = 20;

/**
 * Places the appointments of one column: those that overlap are shown side by side and share the
 * width. `appointments` must be in order of start.
 */
export function placeAppointments(appointments: AppointmentView[]): PlacedAppointment[] {
  const placed: PlacedAppointment[] = [];
  let group: PlacedAppointment[] = [];
  let laneEnds: number[] = [];
  const closeGroup = () => {
    for (const p of group) p.lanes = laneEnds.length;
    placed.push(...group);
    group = [];
    laneEnds = [];
  };
  for (const appointment of appointments) {
    const start = minutesOfDay(clinicTimeKey(Date.parse(appointment.startsAt)));
    const duration = (Date.parse(appointment.endsAt) - Date.parse(appointment.startsAt)) / 60_000;
    const end = start + duration;
    if (laneEnds.every((laneEnd) => laneEnd <= start)) closeGroup();
    let lane = laneEnds.findIndex((laneEnd) => laneEnd <= start);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = Math.max(end, start + MIN_DRAWN_MINUTES);
    group.push({ appointment, start, end, lane, lanes: 1 });
  }
  closeGroup();
  return placed;
}

const DEFAULT_HOURS = { first: 8, last: 18 };

/**
 * Hours drawn: a working day, extended so that no opening hour and no appointment is ever left
 * out.
 */
export function visibleHours(
  placed: PlacedAppointment[],
  days: DayOpening[] = [],
): { first: number; last: number } {
  const open = days
    .flatMap((d) => d.periods ?? [])
    .map((p) => ({ start: minutesOfDay(p.from), end: minutesOfDay(p.to) }));
  return {
    first: Math.min(
      DEFAULT_HOURS.first,
      ...[...placed, ...open].map((p) => Math.floor(p.start / 60)),
    ),
    last: Math.max(
      DEFAULT_HOURS.last,
      ...open.map((p) => Math.ceil(p.end / 60)),
      ...placed.map((p) =>
        Math.min(24, Math.ceil(Math.max(p.end, p.start + MIN_DRAWN_MINUTES) / 60)),
      ),
    ),
  };
}

/** The closed parts of a day between two times, in minutes. None if the hours are not known. */
export function closedSpans(
  { periods }: DayOpening,
  from: number,
  to: number,
): { start: number; end: number }[] {
  if (!periods) return [];
  const spans: { start: number; end: number }[] = [];
  let start = from;
  for (const p of periods) {
    if (minutesOfDay(p.from) > start) spans.push({ start, end: minutesOfDay(p.from) });
    start = Math.max(start, minutesOfDay(p.to));
  }
  if (start < to) spans.push({ start, end: to });
  return spans;
}

export function groupByDay(appointments: AppointmentView[]): Map<string, AppointmentView[]> {
  const days = new Map<string, AppointmentView[]>();
  for (const a of appointments) {
    const day = clinicDateKey(Date.parse(a.startsAt));
    days.set(day, [...(days.get(day) ?? []), a]);
  }
  return days;
}

/** Dragging moves and resizes by steps of a quarter of an hour. */
export const DRAG_STEP_MINUTES = 15;
/** An appointment ends on the day it starts. */
const LAST_MINUTE = 24 * 60 - 1;

export interface DaySpan {
  /** Minutes after midnight, clinic time. */
  start: number;
  end: number;
}

/** To the nearest quarter of an hour, but back to `original` when dragged less than half of one. */
function snap(original: number, delta: number): number {
  if (Math.abs(delta) < DRAG_STEP_MINUTES / 2) return original;
  return Math.round((original + delta) / DRAG_STEP_MINUTES) * DRAG_STEP_MINUTES;
}

/** The time of an appointment dragged by `delta` minutes, within the hours drawn. */
export function movedSpan({ start, end }: DaySpan, delta: number, hours: DaySpan): DaySpan {
  const duration = end - start;
  const latest = Math.min(hours.end, LAST_MINUTE) - duration;
  const moved = Math.max(hours.start, Math.min(snap(start, delta), latest));
  return { start: moved, end: moved + duration };
}

/**
 * The time of an appointment whose end was dragged by `delta` minutes. The duration is what is
 * rounded: it must be a multiple of five minutes, whatever the start is.
 */
export function resizedSpan({ start, end }: DaySpan, delta: number): DaySpan {
  const longest = Math.min(MAX_DURATION_MINUTES, LAST_MINUTE - start);
  const limit = Math.floor(longest / DURATION_STEP_MINUTES) * DURATION_STEP_MINUTES;
  const duration = Math.min(Math.max(snap(end - start, delta), DRAG_STEP_MINUTES), limit);
  return { start, end: start + duration };
}
