/**
 * Public holidays in Tunisia, as a proposal the clinic checks: it may work on some of them. The
 * religious ones follow the lunar calendar and are only confirmed a few days before, so their
 * dates are estimates (calendar of Umm al-Qura), marked as such.
 */
import { addDays } from './dates';

/** Codes are stored: never rename or reuse one. */
export const HOLIDAYS = [
  'new_year',
  'independence',
  'martyrs',
  'labour',
  'republic',
  'women',
  'evacuation',
  'revolution',
  'eid_fitr',
  'eid_adha',
  'hijri_new_year',
  'mouled',
] as const;
export type Holiday = (typeof HOLIDAYS)[number];

export interface HolidayDates {
  holiday: Holiday;
  /** First and last day, as date keys. */
  from: string;
  to: string;
  estimated: boolean;
}

const FIXED: readonly (readonly [Holiday, string])[] = [
  ['new_year', '01-01'],
  ['independence', '03-20'],
  ['martyrs', '04-09'],
  ['labour', '05-01'],
  ['republic', '07-25'],
  ['women', '08-13'],
  ['evacuation', '10-15'],
  ['revolution', '12-17'],
];

/** Month and day of the lunar year, and number of days. */
const LUNAR: Readonly<Record<string, readonly [Holiday, number]>> = {
  '10-1': ['eid_fitr', 3],
  '12-10': ['eid_adha', 2],
  '1-1': ['hijri_new_year', 1],
  '3-12': ['mouled', 1],
};

const lunar = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', {
  timeZone: 'UTC',
  month: 'numeric',
  day: 'numeric',
});

/** The holidays that begin in a year, in order. A lunar one can fall twice in the same year. */
export function tunisianHolidays(year: number): HolidayDates[] {
  const found: HolidayDates[] = FIXED.map(([holiday, day]) => {
    const date = `${year}-${day}`;
    return { holiday, from: date, to: date, estimated: false };
  });
  for (let date = `${year}-01-01`; date.startsWith(`${year}-`); date = addDays(date, 1)) {
    const parts = lunar.formatToParts(Date.parse(`${date}T12:00:00Z`));
    const part = (type: string) => parts.find((p) => p.type === type)?.value;
    const match = LUNAR[`${part('month')}-${part('day')}`];
    if (match) {
      const [holiday, days] = match;
      found.push({ holiday, from: date, to: addDays(date, days - 1), estimated: true });
    }
  }
  return found.sort((a, b) => a.from.localeCompare(b.from));
}
