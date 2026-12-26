/** Opening hours of the week, with one break a day at most (T3.7). */
import { clinicDateKey, formatDateKey } from '@dcm/i18n';
import { weekOf } from '@dcm/shared';
import { useCallback, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DayHoursSchema,
  WEEKDAYS,
  type OpeningHours,
  type OpeningView,
  type Weekday,
} from '../../../../shared/opening';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { Checkbox, FormAlert, Input } from '../../components/ui/input';
import { useToast } from '../../components/ui/toast';
import { call } from '../../lib/bridge';
import { normalizeTime } from '../../lib/calendar';
import { errorMessage } from '../../lib/errors';
import { usePreferences } from '../../lib/preferences';
import { useLoader } from '../../lib/use-loader';

export function OpeningHoursSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const fetchHours = useCallback(() => {
    const today = clinicDateKey(Date.now());
    return call(window.dcm.opening.get({ from: today, to: today }));
  }, []);
  const [loaded, reload] = useLoader(fetchHours);
  const [cancelled, setCancelled] = useState(0);
  return (
    <Card data-testid="opening-hours">
      <CardHeader>
        <CardTitle>{t('opening.hoursTitle')}</CardTitle>
        <CardDescription>{t('opening.hoursDescription')}</CardDescription>
      </CardHeader>
      <CardContent>
        {loaded.kind === 'loading' && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('status.loading')}
          </p>
        )}
        {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
        {loaded.kind === 'ready' && (
          <HoursForm
            key={`${cancelled}/${loaded.data.hoursVersion}`}
            opening={loaded.data}
            onCancel={() => {
              // Also shows what someone else saved meanwhile.
              setCancelled(cancelled + 1);
              reload();
            }}
            onSaved={() => {
              toast.success(t('opening.hoursSaved'));
              reload();
            }}
          />
        )}
      </CardContent>
    </Card>
  );
}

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

function HoursForm({
  opening,
  onCancel,
  onSaved,
}: {
  opening: OpeningView;
  onCancel(): void;
  onSaved(): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const [week, setWeek] = useState(
    () =>
      Object.fromEntries(WEEKDAYS.map((day) => [day, toFields(opening.hours, day)])) as Record<
        Weekday,
        DayFields
      >,
  );
  const [wrong, setWrong] = useState<Weekday[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const change = (day: Weekday, part: Partial<DayFields>) => {
    setWeek((w) => ({ ...w, [day]: { ...w[day], ...part } }));
    setWrong((days) => days.filter((d) => d !== day));
  };

  const source = WEEKDAYS.find((day) => week[day].open);
  const copy = () => {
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

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    const days = WEEKDAYS.map((day) => [day, toPeriods(week[day])] as const);
    const invalid = days.filter(([, periods]) => !periods).map(([day]) => day);
    setWrong(invalid);
    if (invalid.length > 0) return;
    setBusy(true);
    try {
      const hours = Object.fromEntries(days) as OpeningHours;
      await call(window.dcm.opening.saveHours(opening.hoursVersion, hours));
      onSaved();
    } catch (e) {
      setError(errorMessage(t, e));
    }
    setBusy(false);
  };

  const dayName = (index: number) =>
    formatDateKey(ANY_WEEK[index]!, preferences.language, { weekday: 'long' });
  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      aria-label={t('opening.hoursTitle')}
      onSubmit={(e) => void submit(e)}
    >
      {!opening.hours && (
        <p role="note" className="rounded-lg bg-muted p-3 text-sm">
          {t('opening.notSet')}
        </p>
      )}
      <ul className="divide-y rounded-lg border">
        {WEEKDAYS.map((day, index) => {
          const { open, times } = week[day];
          const errorId = `hours-${day}-error`;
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
                        onBlur={(e) =>
                          e.target.value &&
                          setWeek((w) => ({
                            ...w,
                            [day]: {
                              ...w[day],
                              times: w[day].times.with(
                                i,
                                normalizeTime(w[day].times[i]!),
                              ) as DayFields['times'],
                            },
                          }))
                        }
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
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={!source} onClick={copy}>
          {t('opening.copyFirst')}
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          {t('actions.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('opening.saveHours')}
        </Button>
      </div>
    </form>
  );
}
