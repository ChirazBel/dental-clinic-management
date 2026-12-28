/** The appointments of a patient, past and to come, on their file (T3.8). */
import { clinicDateKey, formatDateKey } from '@dcm/i18n';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { AppointmentView } from '../../../../shared/appointments';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { FormAlert } from '../../components/ui/input';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { usePreferences } from '../../lib/preferences';
import { useLoader } from '../../lib/use-loader';
import { StatusBadge, timeRange, TypeName } from '../appointments/display';

/** Shown before the user asks for the older ones. */
const RECENT = 10;

export function VisitsCard({ patientId }: { patientId: string }) {
  const { t } = useTranslation();
  const fetchVisits = useCallback(
    () => call(window.dcm.appointments.ofPatient(patientId)),
    [patientId],
  );
  const [loaded] = useLoader(fetchVisits);
  const [all, setAll] = useState(false);
  const visits = loaded.kind === 'ready' ? loaded.data : null;
  const shown = visits && (all ? visits.history : visits.history.slice(0, RECENT));
  return (
    <Card data-testid="visits">
      <CardHeader>
        <CardTitle>{t('visits.title')}</CardTitle>
        {visits && visits.history.length > 0 && (
          <CardDescription>
            <Summary history={visits.history} />
          </CardDescription>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {loaded.kind === 'loading' && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('status.loading')}
          </p>
        )}
        {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
        {visits && shown && visits.upcoming.length + shown.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('visits.empty')}</p>
        )}
        {visits && <VisitList title={t('visits.upcoming')} visits={visits.upcoming} />}
        {shown && <VisitList title={t('visits.history')} visits={shown} />}
        {visits && shown && shown.length < visits.history.length && (
          <div>
            <Button size="sm" variant="outline" onClick={() => setAll(true)}>
              {t('visits.showOlder', { count: visits.history.length - shown.length })}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function useLongDate() {
  const { preferences } = usePreferences();
  return (a: AppointmentView) =>
    formatDateKey(clinicDateKey(Date.parse(a.startsAt)), preferences.language, {
      weekday: 'short',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
}

/** What reception and the dentist look for first: the last visit, and missed appointments. */
function Summary({ history }: { history: AppointmentView[] }) {
  const { t } = useTranslation();
  const longDate = useLongDate();
  const last = history.find((a) => a.status === 'completed');
  const missed = history.filter((a) => a.status === 'no_show').length;
  return (
    <>
      {last ? t('visits.last', { date: longDate(last) }) : t('visits.noneCompleted')}
      {missed > 0 && ` ${t('visits.missed', { count: missed })}`}
    </>
  );
}

function VisitList({ title, visits }: { title: string; visits: AppointmentView[] }) {
  const { t } = useTranslation();
  const longDate = useLongDate();
  if (visits.length === 0) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      <ul className="divide-y rounded-lg border">
        {visits.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 p-3 text-sm">
            <Link
              to={`/appointments/${a.id}`}
              className="min-w-52 font-medium underline-offset-4 hover:underline"
            >
              {longDate(a)} <span className="ltr-isolate">{timeRange(a)}</span>
            </Link>
            <span className="flex min-w-0 flex-1 flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
              <bdi>{a.practitioner.displayName ?? t('appointments.unknownPractitioner')}</bdi>
              {a.type && <TypeName type={a.type} />}
              {a.cancelReason && <span>{t(`appointments.cancelReasons.${a.cancelReason}`)}</span>}
            </span>
            <StatusBadge status={a.status} />
          </li>
        ))}
      </ul>
    </section>
  );
}
