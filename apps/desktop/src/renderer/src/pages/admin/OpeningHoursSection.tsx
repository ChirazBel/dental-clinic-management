/** Opening hours of the week, with one break a day at most (T3.7). */
import { clinicDateKey } from '@dcm/i18n';
import { useCallback, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { OpeningView } from '../../../../shared/opening';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { FormAlert } from '../../components/ui/input';
import { useToast } from '../../components/ui/toast';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { useLoader } from '../../lib/use-loader';
import { CopyFirstDay, useWeekHours, WeekHoursFields } from './WeekHours';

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
  const week = useWeekHours(opening.hours);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    const hours = week.read();
    if (!hours) return;
    setBusy(true);
    try {
      await call(window.dcm.opening.saveHours(opening.hoursVersion, hours));
      onSaved();
    } catch (e) {
      setError(errorMessage(t, e));
    }
    setBusy(false);
  };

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
      <WeekHoursFields hours={week} />
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex flex-wrap justify-end gap-2">
        <CopyFirstDay hours={week} />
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
