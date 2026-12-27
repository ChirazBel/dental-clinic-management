/** The hours of a week, one break a day at most: used for the usual hours and for a period. */
import { formatDateKey } from '@dcm/i18n';
import { weekOf } from '@dcm/shared';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DayHoursSchema,
  WEEKDAYS,
  type OpeningHours,
  type Weekday,
} from '../../../../shared/opening';
import { Button } from '../../components/ui/button';
import { Checkbox, Input } from '../../components/ui/input';
import { normalizeTime } from '../../lib/calendar';
import { usePreferences } from '../../lib/preferences';

/** What is typed: opening, start and end of the break, closing. */
interface DayFields {
  open: boolean;
  times: [string, string, string, string];
}
/** Days from Monday: only their names are used. */
const ANY_WEEK = weekOf('2026-01-05');
const TIMES = ['opens', 'breakStarts', 'breakEnds', 'closes'] as const;

function toFields(hours: OpeningHours | null, day: Weekday): DayFields {
  const [first, second] = hours?.[day] ?? [];
  return {
    // Only the starting point of an empty form: nothing is saved before the times are typed.
    open: hours ? first !== undefined : day !== 'sun',
    times: [
      first?.from ?? '',
      second ? first!.to : '',
      second?.from ?? '',
      (second ?? first)?.to ?? '',
    ],
  };
}

/** The periods of a day, or null if what was typed is incomplete or impossible. */
function toPeriods({ open, times }: DayFields) {
  if (!open) return [];
  const [opens, breakStarts, breakEnds, closes] = times.map(normalizeTime) as DayFields['times'];
  const periods =
    breakStarts || breakEnds
      ? [
          { from: opens, to: breakStarts },
          { from: breakEnds, to: closes },
        ]
      : [{ from: opens, to: closes }];
  const checked = DayHoursSchema.safeParse(periods);
  return checked.success ? checked.data : null;
}

/** What is typed in the week, starting from the given hours. */
export function useWeekHours(initial: OpeningHours | null) {
  const [week, setWeek] = useState(
    () =>
      Object.fromEntries(WEEKDAYS.map((day) => [day, toFields(initial, day)])) as Record<
        Weekday,
        DayFields
      >,
  );
  const [wrong, setWrong] = useState<Weekday[]>([]);

  const change = (day: Weekday, part: Partial<DayFields>) => {
    setWeek((w) => ({ ...w, [day]: { ...w[day], ...part } }));
    setWrong((days) => days.filter((d) => d !== day));
  };
  /** Rewrites a time as it will be saved: "8h30" becomes "08:30". */
  const tidy = (day: Weekday, index: number) =>
    setWeek((w) => {
      const typed = w[day].times[index]!;
      if (!typed) return w;
      const times = w[day].times.with(index, normalizeTime(typed)) as DayFields['times'];
      return { ...w, [day]: { ...w[day], times } };
    });

  const source = WEEKDAYS.find((day) => week[day].open);
  const copyFirst = () => {
    if (!source) return;
    const { times } = week[source];
    setWeek(
      (w) =>
        Object.fromEntries(
          WEEKDAYS.map((day) => [day, w[day].open ? { open: true, times } : w[day]]),
        ) as typeof w,
    );
    setWrong([]);
  };

  /** The hours typed, or null after pointing at the days that are incomplete or impossible. */
  const read = (): OpeningHours | null => {
    const days = WEEKDAYS.map((day) => [day, toPeriods(week[day])] as const);
    const invalid = days.filter(([, periods]) => !periods).map(([day]) => day);
    setWrong(invalid);
    return invalid.length > 0 ? null : (Object.fromEntries(days) as OpeningHours);
  };
  return { week, wrong, change, tidy, copyFirst, canCopy: source !== undefined, read };
}
type WeekHours = ReturnType<typeof useWeekHours>;

export function CopyFirstDay({ hours: { copyFirst, canCopy } }: { hours: WeekHours }) {
  const { t } = useTranslation();
  return (
    <Button type="button" variant="outline" disabled={!canCopy} onClick={copyFirst}>
      {t('opening.copyFirst')}
    </Button>
  );
}

export function WeekHoursFields({ hours: { week, wrong, change, tidy } }: { hours: WeekHours }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const id = useId();
  const dayName = (index: number) =>
    formatDateKey(ANY_WEEK[index]!, preferences.language, { weekday: 'long' });
  return (
    <div className="flex flex-col gap-4">
      <ul className="divide-y rounded-lg border">
        {WEEKDAYS.map((day, index) => {
          const { open, times } = week[day];
          const errorId = `${id}-${day}-error`;
          const isWrong = wrong.includes(day);
          return (
            <li key={day}>
              <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3">
                <legend className="sr-only">{dayName(index)}</legend>
                <Checkbox
                  className="w-32"
                  label={dayName(index)}
                  checked={open}
                  onChange={(e) => change(day, { open: e.target.checked })}
                />
                {!open && (
                  <span className="py-2 text-sm text-muted-foreground">{t('opening.closed')}</span>
                )}
                {open &&
                  TIMES.map((name, i) => (
                    <label key={name} className="flex items-center gap-2 text-xs">
                      {t(`opening.times.${name}`)}
                      <Input
                        dir="ltr"
                        className="w-20"
                        inputMode="numeric"
                        autoComplete="off"
                        maxLength={10}
                        value={times[i]}
                        aria-invalid={isWrong}
                        aria-describedby={isWrong ? errorId : undefined}
                        onChange={(e) =>
                          change(day, {
                            times: times.with(i, e.target.value) as DayFields['times'],
                          })
                        }
                        onBlur={() => tidy(day, i)}
                      />
                    </label>
                  ))}
                {isWrong && (
                  <p id={errorId} role="alert" className="w-full text-xs text-destructive">
                    {t('validation.hoursOrder')}
                  </p>
                )}
              </fieldset>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted-foreground">{t('opening.hoursHint')}</p>
    </div>
  );
}
