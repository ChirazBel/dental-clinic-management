/** What a patient of the waiting list asked for, and who could be offered a free time (T3.17). */
import { clinicDateKey, clinicTimeKey, formatDateKey, type Language } from '@dcm/i18n';
import { weekOf } from '@dcm/shared';
import { useCallback, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { WEEKDAYS, type Weekday } from '../../../../shared/opening';
import type { FreeSlot, WaitingView } from '../../../../shared/waiting';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { FormAlert } from '../../components/ui/input';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { patientNames } from '../../lib/patient-display';
import { usePreferences } from '../../lib/preferences';
import { useLoader } from '../../lib/use-loader';

/** Any week will do. */
const A_WEEK = weekOf('2026-01-05');
export const weekdayName = (day: Weekday, language: Language) =>
  formatDateKey(A_WEEK[WEEKDAYS.indexOf(day)]!, language, { weekday: 'long' });

export function WaitingPreferences({ entry: w }: { entry: WaitingView }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const { timeFrom: from, timeTo: to } = w;
  const parts: ReactNode[] = [
    t('appointments.minutes', { count: w.durationMinutes }),
    w.practitioner ? (
      <bdi>{w.practitioner.displayName ?? t('appointments.unknownPractitioner')}</bdi>
    ) : (
      t('waiting.anyPractitioner')
    ),
    w.days.length > 0
      ? new Intl.ListFormat(preferences.language, { type: 'disjunction' }).format(
          w.days.map((day) => weekdayName(day, preferences.language)),
        )
      : t('waiting.anyDay'),
    from && to
      ? t('waiting.between', { from, to })
      : from
        ? t('waiting.after', { from })
        : to
          ? t('waiting.before', { to })
          : t('waiting.anyTime'),
  ];
  return (
    <>
      {parts.map((part, index) => (
        <span key={index}>
          {index > 0 && ' · '}
          {part}
        </span>
      ))}
    </>
  );
}

/** The appointment the patient already has: to cancel if they are given an earlier one. */
export function NextAppointment({ entry }: { entry: WaitingView }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  if (!entry.nextAppointment) return null;
  const start = Date.parse(entry.nextAppointment.startsAt);
  return t('waiting.next', {
    date: formatDateKey(clinicDateKey(start), preferences.language, { dateStyle: 'medium' }),
    time: clinicTimeKey(start),
  });
}

/** Name, file number, urgency and phone: enough to call the patient. */
export function WaitingPatient({ entry: w }: { entry: WaitingView }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <bdi className="font-medium">{patientNames(w.patient, preferences.language).primary}</bdi>
      <span className="ltr-isolate text-muted-foreground">{w.patient.fileNumber}</span>
      {w.priority === 'urgent' && <Badge tone="warning">{t('waiting.priorities.urgent')}</Badge>}
      {w.patient.phonePrimary && <span className="ltr-isolate">{w.patient.phonePrimary}</span>}
    </span>
  );
}

interface MatchesProps {
  slot: FreeSlot;
  /** Shows nothing when nobody suits, or while looking. */
  quiet?: boolean;
  onChoose(entry: WaitingView): void;
}

/** Patients of the waiting list who could be offered a free time. Nothing is booked here. */
export function WaitingMatches(props: MatchesProps) {
  const { practitionerId, date, time } = props.slot;
  // Keyed: the patients of another time are never shown under this one.
  return <Matches key={`${practitionerId}/${date}/${time}`} {...props} />;
}

function Matches({ slot, quiet = false, onChoose }: MatchesProps) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const { practitionerId, date, time } = slot;
  const fetchMatches = useCallback(
    () => call(window.dcm.waiting.match({ practitionerId, date, time })),
    [practitionerId, date, time],
  );
  const [loaded] = useLoader(fetchMatches);
  if (loaded.kind === 'loading') return null;
  if (loaded.kind === 'error') return <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>;
  const matches = loaded.data;
  if (matches.length === 0) {
    return quiet ? null : <p className="text-sm text-muted-foreground">{t('waiting.noMatch')}</p>;
  }
  return (
    <section
      aria-label={t('waiting.matches')}
      className="flex flex-col gap-3 rounded-lg border p-4"
      data-testid="waiting-matches"
    >
      <h3 className="text-sm font-semibold">{t('waiting.matches')}</h3>
      <p className="text-sm text-muted-foreground">{t('waiting.matchesHint')}</p>
      <ul className="max-h-80 divide-y overflow-y-auto rounded-lg border">
        {matches.map((w) => (
          <li key={w.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
            <div className="min-w-0 flex-1">
              <WaitingPatient entry={w} />
              <span className="block text-xs text-muted-foreground">
                <WaitingPreferences entry={w} />
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={t('waiting.chooseNamed', {
                name: patientNames(w.patient, preferences.language).primary,
              })}
              onClick={() => onChoose(w)}
            >
              {t('waiting.choose')}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
