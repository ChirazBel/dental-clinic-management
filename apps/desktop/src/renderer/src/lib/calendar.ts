import { clinicDateKey, clinicTimeKey } from '@dcm/i18n';
import { addDays, addMonths, monthWeeks, toAsciiDigits, weekOf } from '@dcm/shared';
import { minutesOfDay, type AppointmentView } from '../../../shared/appointments';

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

/** Hours drawn: a working day, extended so that no appointment is ever left out. */
export function visibleHours(placed: PlacedAppointment[]): { first: number; last: number } {
  return {
    first: Math.min(DEFAULT_HOURS.first, ...placed.map((p) => Math.floor(p.start / 60))),
    last: Math.max(
      DEFAULT_HOURS.last,
      ...placed.map((p) =>
        Math.min(24, Math.ceil(Math.max(p.end, p.start + MIN_DRAWN_MINUTES) / 60)),
      ),
    ),
  };
}

export function groupByDay(appointments: AppointmentView[]): Map<string, AppointmentView[]> {
  const days = new Map<string, AppointmentView[]>();
  for (const a of appointments) {
    const day = clinicDateKey(Date.parse(a.startsAt));
    days.set(day, [...(days.get(day) ?? []), a]);
  }
  return days;
}
