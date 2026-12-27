/** Hours of a period, such as Ramadan or summer (T3.18). */
import { clinicDateKey } from '@dcm/i18n';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  SeasonInputSchema,
  type OpeningHours,
  type PlannedSeasonView,
} from '../../../../shared/opening';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { Field, FormAlert, Input } from '../../components/ui/input';
import { useToast } from '../../components/ui/toast';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { formatCalendarDate } from '../../lib/patient-display';
import { usePreferences } from '../../lib/preferences';
import { useLoader } from '../../lib/use-loader';
import { fieldMessage, validateWith, type FieldErrors } from '../../lib/validation';
import { CopyFirstDay, useWeekHours, WeekHoursFields } from './WeekHours';

const fetchSeasons = () => call(window.dcm.opening.seasons());

interface Editing {
  /** The period being changed; null for a new one. */
  season: PlannedSeasonView | null;
  /** Where the form starts from: the usual hours for a new period. */
  hours: OpeningHours | null;
}

export function SeasonsSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const [loaded, reload] = useLoader(fetchSeasons);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seasons = loaded.kind === 'ready' ? loaded.data : null;
  const add = async () => {
    setError(null);
    try {
      // Read now: the usual hours may have just been changed on this page.
      const today = clinicDateKey(Date.now());
      const { hours } = await call(window.dcm.opening.get({ from: today, to: today }));
      setEditing({ season: null, hours });
    } catch (e) {
      setError(errorMessage(t, e));
    }
  };
  const remove = async (season: PlannedSeasonView) => {
    setError(null);
    try {
      await call(window.dcm.opening.removeSeason(season.id, season.version));
      toast.success(t('opening.seasons.removed'));
    } catch (e) {
      setError(errorMessage(t, e));
    }
    reload();
  };
  return (
    <Card data-testid="seasons">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('opening.seasons.title')}</CardTitle>
          <CardDescription>{t('opening.seasons.description')}</CardDescription>
        </div>
        {!editing && seasons && (
          <Button size="sm" onClick={() => void add()}>
            {t('opening.seasons.add')}
          </Button>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {editing && (
          <SeasonForm
            key={editing.season?.id ?? 'new'}
            {...editing}
            onCancel={() => {
              setEditing(null);
              // After a refused change, show the periods as they are now.
              reload();
            }}
            onSaved={() => {
              toast.success(t('opening.seasons.saved'));
              setEditing(null);
              reload();
            }}
          />
        )}
        {error && <FormAlert>{error}</FormAlert>}
        {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
        {loaded.kind === 'loading' && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('status.loading')}
          </p>
        )}
        {seasons?.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('opening.seasons.empty')}</p>
        )}
        {seasons && seasons.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {seasons.map((season) => (
              <SeasonRow
                key={season.id}
                season={season}
                locked={editing !== null}
                onEdit={() => {
                  setError(null);
                  setEditing({ season, hours: season.hours });
                }}
                onRemove={() => remove(season)}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function SeasonRow({
  season: s,
  locked,
  onEdit,
  onRemove,
}: {
  season: PlannedSeasonView;
  /** The form is open. */
  locked: boolean;
  onEdit(): void;
  onRemove(): Promise<void>;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const [busy, setBusy] = useState(false);
  const date = (key: string) => formatCalendarDate(key, preferences.language);
  const dates = t('opening.fromTo', { from: date(s.from), to: date(s.to) });
  return (
    <li className="flex flex-wrap items-center gap-3 p-3 text-sm">
      <div className="min-w-0 flex-1 break-words">
        <bdi className="font-medium">{s.name}</bdi>
        <span className="block text-xs text-muted-foreground">{dates}</span>
        {s.outside > 0 && (
          <span className="mt-1 block text-xs font-medium">
            {t('opening.seasons.outside', { count: s.outside })}
          </span>
        )}
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || locked}
        aria-label={t('opening.seasons.editNamed', { name: s.name })}
        onClick={onEdit}
      >
        {t('opening.seasons.edit')}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || locked}
        aria-label={t('opening.seasons.removeNamed', { name: s.name, dates })}
        onClick={() => {
          setBusy(true);
          void onRemove().finally(() => setBusy(false));
        }}
      >
        {t('opening.seasons.remove')}
      </Button>
    </li>
  );
}

function SeasonForm({
  season,
  hours: initial,
  onCancel,
  onSaved,
}: Editing & { onCancel(): void; onSaved(): void }) {
  const { t } = useTranslation();
  const week = useWeekHours(initial);
  const [values, setValues] = useState({
    name: season?.name ?? '',
    from: season?.from ?? '',
    to: season?.to ?? '',
  });
  const [errors, setErrors] = useState<FieldErrors<keyof typeof values | 'hours' | '_form'>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (part: Partial<typeof values>) => setValues((v) => ({ ...v, ...part }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    const hours = week.read();
    // Everything that is wrong is shown at once: a closed week stands in for impossible hours.
    const closed = { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };
    const checked = validateWith(SeasonInputSchema, { ...values, hours: hours ?? closed });
    setErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok || !hours) return;
    setBusy(true);
    try {
      await call(
        season
          ? window.dcm.opening.updateSeason(season.id, season.version, checked.data)
          : window.dcm.opening.addSeason(checked.data),
      );
      onSaved();
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };
  const dateField = (name: 'from' | 'to', message: string | null | undefined) => (
    <Field label={t(`opening.fields.${name}`)} error={message}>
      {(props) => (
        <Input
          {...props}
          type="date"
          dir="ltr"
          value={values[name]}
          onChange={(e) => set({ [name]: e.target.value })}
        />
      )}
    </Field>
  );
  return (
    <form
      className="flex flex-col gap-4 rounded-lg border bg-muted/40 p-4"
      noValidate
      aria-label={
        season ? t('opening.seasons.editNamed', { name: season.name }) : t('opening.seasons.add')
      }
      onSubmit={(e) => void submit(e)}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field
          label={t('opening.seasons.name')}
          hint={t('opening.seasons.nameHint')}
          error={fieldMessage(t, errors.name)}
        >
          {(props) => (
            <Input
              {...props}
              dir="auto"
              autoComplete="off"
              autoFocus
              value={values.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          )}
        </Field>
        {dateField('from', fieldMessage(t, errors.from))}
        {dateField('to', errors.from ? null : fieldMessage(t, errors.to))}
      </div>
      <p className="text-xs text-muted-foreground">{t('opening.seasons.datesHint')}</p>
      <WeekHoursFields hours={week} />
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex flex-wrap justify-end gap-2">
        <CopyFirstDay hours={week} />
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('actions.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('actions.save')}
        </Button>
      </div>
    </form>
  );
}
