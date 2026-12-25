/**
 * Calendar arithmetic on date keys (YYYY-MM-DD), without any time zone: a date key is a day in
 * the clinic, not an instant. Callers pass valid keys (see `isDateKey`).
 */

const DAY_MS = 86_400_000;
const toKey = (utc: number) => new Date(utc).toISOString().slice(0, 10);
const toUtc = (key: string) => Date.parse(`${key}T00:00:00Z`);

export function isDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const utc = toUtc(value);
  return !Number.isNaN(utc) && toKey(utc) === value;
}

export function addDays(key: string, days: number): string {
  return toKey(toUtc(key) + days * DAY_MS);
}

/** Whole days from `from` to `to` (negative if `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
}

/** The same day `months` later, or the last day of that month if it is shorter. */
export function addMonths(key: string, months: number): string {
  const [year, month, day] = key.split('-').map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return toKey(Date.UTC(year, month - 1 + months, Math.min(day, lastDay)));
}

/** The seven days of the week containing `key`, from Monday. */
export function weekOf(key: string): string[] {
  const sinceMonday = (new Date(toUtc(key)).getUTCDay() + 6) % 7;
  const monday = addDays(key, -sinceMonday);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** The complete weeks (from Monday) that cover the month containing `key`. */
export function monthWeeks(key: string): string[][] {
  const month = key.slice(0, 7);
  const weeks: string[][] = [];
  let week = weekOf(`${month}-01`);
  do {
    weeks.push(week);
    week = weekOf(addDays(week[0]!, 7));
  } while (week[0]!.slice(0, 7) === month);
  return weeks;
}
