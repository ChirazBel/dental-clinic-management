/** Waiting list (T3.17): who waits for an appointment, or for an earlier one. */
import { clinicDateKey, formatDateKey } from '@dcm/i18n';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import type { PractitionerView } from '../../../../shared/appointments';
import { WEEKDAYS, type Weekday } from '../../../../shared/opening';
import {
  WAITING_PRIORITIES,
  WaitingInputSchema,
  type WaitingInput,
  type WaitingPriority,
  type WaitingView,
} from '../../../../shared/waiting';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { Checkbox, Field, FormAlert, Input } from '../../components/ui/input';
import { useToast } from '../../components/ui/toast';
import { BridgeError, call } from '../../lib/bridge';
import { normalizeTime } from '../../lib/calendar';
import { errorMessage } from '../../lib/errors';
import { patientNames } from '../../lib/patient-display';
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { useLoader } from '../../lib/use-loader';
import { cn } from '../../lib/utils';
import { fieldMessage, validateWith, type FieldErrors } from '../../lib/validation';
import { controlClass } from '../patients/PatientForm';
import { DEFAULT_DURATION, DURATIONS } from './AppointmentForm';
import { PatientPicker, type ChosenPatient } from './PatientPicker';
import { NextAppointment, WaitingPatient, WaitingPreferences, weekdayName } from './waiting';

const LIST = '/appointments/waiting';
const fetchWaiting = () => call(window.dcm.waiting.list());

function LoadingText() {
  const { t } = useTranslation();
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {t('status.loading')}
    </p>
  );
}

export function WaitingListPage({ canBook }: { canBook: boolean }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const toast = useToast();
  const [loaded, reload] = useLoader(fetchWaiting);
  const [error, setError] = useState<string | null>(null);
  const write = can('appointment.write');
  const remove = async (entry: WaitingView) => {
    setError(null);
    try {
      await call(window.dcm.waiting.remove(entry.id, entry.version));
      toast.success(t('waiting.removed'));
    } catch (e) {
      setError(errorMessage(t, e));
    }
    reload();
  };
  return (
    <Card data-testid="waiting-list">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('waiting.title')}</CardTitle>
          <CardDescription>{t('waiting.description')}</CardDescription>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" asChild>
            <Link to="/appointments">{t('appointments.backToCalendar')}</Link>
          </Button>
          {write && (
            <Button size="sm" asChild>
              <Link to={`${LIST}/new`}>{t('waiting.add')}</Link>
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error && <FormAlert>{error}</FormAlert>}
        {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
        {loaded.kind === 'loading' && <LoadingText />}
        {loaded.kind === 'ready' && (
          <p role="status" className="text-sm text-muted-foreground">
            {loaded.data.length === 0
              ? t('waiting.empty')
              : t('waiting.count', { count: loaded.data.length })}
          </p>
        )}
        {loaded.kind === 'ready' && loaded.data.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {loaded.data.map((entry) => (
              <WaitingRow
                key={entry.id}
                entry={entry}
                write={write}
                canBook={canBook}
                onRemove={() => remove(entry)}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function WaitingRow({
  entry: w,
  write,
  canBook,
  onRemove,
}: {
  entry: WaitingView;
  write: boolean;
  canBook: boolean;
  onRemove(): Promise<void>;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const language = preferences.language;
  const name = patientNames(w.patient, language).primary;
  const since = clinicDateKey(Date.parse(w.since));
  const next = w.nextAppointment;
  return (
    <li className="flex flex-wrap items-center gap-3 p-3 text-sm">
      <div className="min-w-0 flex-1 break-words">
        <WaitingPatient entry={w} />
        <span className="block">
          <WaitingPreferences entry={w} />
        </span>
        {w.notes && <bdi className="block whitespace-pre-wrap">{w.notes}</bdi>}
        <span className="block text-xs text-muted-foreground">
          {t('waiting.since', { date: formatDateKey(since, language, { dateStyle: 'medium' }) })}
        </span>
        {next && (
          <Link
            to={`/appointments/${next.id}`}
            className="rounded text-xs text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <NextAppointment entry={w} />
          </Link>
        )}
      </div>
      {write && !removing && (
        <div className="flex flex-wrap gap-2">
          {canBook && (
            <Button size="sm" asChild>
              <Link
                to="/appointments/new"
                state={{ patientId: w.patient.id, backTo: LIST }}
                aria-label={t('waiting.bookNamed', { name })}
              >
                {t('waiting.book')}
              </Link>
            </Button>
          )}
          <Button size="sm" variant="outline" asChild>
            <Link to={`${LIST}/${w.id}/edit`} aria-label={t('waiting.editNamed', { name })}>
              {t('actions.edit')}
            </Link>
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-label={t('waiting.removeNamed', { name })}
            onClick={() => setRemoving(true)}
          >
            {t('waiting.remove')}
          </Button>
        </div>
      )}
      {removing && (
        <div
          role="group"
          aria-label={t('waiting.removeNamed', { name })}
          className="flex flex-wrap items-center gap-2"
        >
          <span>{t('waiting.confirmRemove')}</span>
          <Button size="sm" variant="outline" onClick={() => setRemoving(false)}>
            {t('actions.cancel')}
          </Button>
          <Button
            size="sm"
            autoFocus
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onRemove().finally(() => {
                setBusy(false);
                setRemoving(false);
              });
            }}
          >
            {t('waiting.remove')}
          </Button>
        </div>
      )}
    </li>
  );
}

/** Router state used to open the form from a patient file. */
interface WaitingNewState {
  patientId?: string;
  backTo?: string;
}

export function WaitingNew({ practitioners }: { practitioners: PractitionerView[] }) {
  const { t } = useTranslation();
  const { patientId, backTo } = (useLocation().state ?? {}) as WaitingNewState;
  const navigate = useNavigate();
  const fetchData = useCallback(async () => {
    if (!patientId) return { patient: null, entry: null };
    const list = await fetchWaiting();
    // Already waiting: what was asked for is shown and can be changed.
    const entry = list.find((w) => w.patient.id === patientId) ?? null;
    return { patient: entry?.patient ?? (await call(window.dcm.patients.get(patientId))), entry };
  }, [patientId]);
  const [loaded] = useLoader(fetchData);
  if (loaded.kind === 'loading') return <LoadingText />;
  if (loaded.kind === 'error') return <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>;
  return (
    <WaitingForm
      {...loaded.data}
      practitioners={practitioners}
      onCancel={() => void navigate(backTo ?? LIST, { replace: true })}
    />
  );
}

export function WaitingEdit({ practitioners }: { practitioners: PractitionerView[] }) {
  const { t } = useTranslation();
  const { id } = useParams();
  const navigate = useNavigate();
  const fetchEntry = useCallback(async () => {
    const entry = (await fetchWaiting()).find((w) => w.id === id);
    if (!entry) throw new BridgeError('waiting_entry_closed');
    return entry;
  }, [id]);
  const [loaded] = useLoader(fetchEntry);
  if (loaded.kind === 'loading') return <LoadingText />;
  if (loaded.kind === 'error') {
    return (
      <div className="flex flex-col items-start gap-4">
        <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>
        <Button size="sm" variant="outline" asChild>
          <Link to={LIST}>{t('waiting.title')}</Link>
        </Button>
      </div>
    );
  }
  return (
    <WaitingForm
      entry={loaded.data}
      patient={loaded.data.patient}
      practitioners={practitioners}
      onCancel={() => void navigate(LIST, { replace: true })}
    />
  );
}

const FORMAT_HINTS = {
  patientId: 'appointments.choosePatient',
  timeFrom: 'validation.time',
  timeTo: 'validation.time',
};

function WaitingForm({
  entry,
  patient: initialPatient,
  practitioners,
  onCancel,
}: {
  /** The entry being changed; null to add a patient. */
  entry: WaitingView | null;
  patient: ChosenPatient | null;
  practitioners: PractitionerView[];
  onCancel(): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const navigate = useNavigate();
  const toast = useToast();
  const [patient, setPatient] = useState(initialPatient);
  const [values, setValues] = useState(() => ({
    practitionerId: entry?.practitioner?.id ?? '',
    durationMinutes: entry?.durationMinutes ?? DEFAULT_DURATION,
    priority: entry?.priority ?? ('normal' as WaitingPriority),
    days: entry?.days ?? ([] as Weekday[]),
    timeFrom: entry?.timeFrom ?? '',
    timeTo: entry?.timeTo ?? '',
    notes: entry?.notes ?? '',
  }));
  const [errors, setErrors] = useState<FieldErrors<keyof WaitingInput | '_form'>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const set = (part: Partial<typeof values>) => setValues((v) => ({ ...v, ...part }));

  // Move to the first field to correct, in the order of the form.
  useEffect(() => {
    if (Object.keys(errors).length > 0) {
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [errors]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const input = {
      ...values,
      practitionerId: values.practitionerId || null,
      timeFrom: normalizeTime(values.timeFrom) || null,
      timeTo: normalizeTime(values.timeTo) || null,
    };
    const checked = validateWith(
      WaitingInputSchema,
      { ...input, patientId: patient?.id ?? '' },
      FORMAT_HINTS,
    );
    setErrors(checked.ok ? {} : checked.errors);
    setError(null);
    if (!checked.ok || !patient) return;
    setBusy(true);
    try {
      await call(
        entry
          ? window.dcm.waiting.update(entry.id, entry.version, input)
          : window.dcm.waiting.add({ ...input, patientId: patient.id }),
      );
      toast.success(t('waiting.saved'));
      void navigate(LIST, { replace: true });
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };

  // A dentist who is no longer offered stays selectable for the entry that names them.
  const offered = [...practitioners];
  if (entry?.practitioner && !offered.some((p) => p.id === entry.practitioner!.id)) {
    offered.push({
      id: entry.practitioner.id,
      displayName: entry.practitioner.displayName ?? t('appointments.unknownPractitioner'),
    });
  }
  const durations = [...new Set([...DURATIONS, values.durationMinutes])].sort((a, b) => a - b);
  const title = t(entry ? 'waiting.edit' : 'waiting.add');
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          ref={form}
          className="flex flex-col gap-6"
          noValidate
          aria-label={title}
          onSubmit={(e) => void submit(e)}
        >
          <PatientPicker
            patient={patient}
            fixed={entry !== null}
            error={fieldMessage(t, errors.patientId)}
            onChange={setPatient}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t('appointments.fields.practitioner')}
              error={fieldMessage(t, errors.practitionerId)}
            >
              {(props) => (
                <select
                  {...props}
                  className={cn(controlClass, 'h-9')}
                  value={values.practitionerId}
                  onChange={(e) => set({ practitionerId: e.target.value })}
                >
                  <option value="">{t('waiting.anyPractitioner')}</option>
                  {offered.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field
              label={t('appointments.fields.duration')}
              error={fieldMessage(t, errors.durationMinutes)}
            >
              {(props) => (
                <select
                  {...props}
                  className={cn(controlClass, 'h-9')}
                  value={values.durationMinutes}
                  onChange={(e) => set({ durationMinutes: Number(e.target.value) })}
                >
                  {durations.map((n) => (
                    <option key={n} value={n}>
                      {t('appointments.minutes', { count: n })}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">{t('waiting.fields.days')}</legend>
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              {WEEKDAYS.map((day) => (
                <Checkbox
                  key={day}
                  label={weekdayName(day, preferences.language)}
                  checked={values.days.includes(day)}
                  onChange={(e) =>
                    set({
                      days: WEEKDAYS.filter((d) =>
                        d === day ? e.target.checked : values.days.includes(d),
                      ),
                    })
                  }
                />
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{t('waiting.daysHint')}</p>
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            {(['timeFrom', 'timeTo'] as const).map((name) => (
              <Field
                key={name}
                label={t(`waiting.fields.${name}`)}
                hint={t('waiting.timeHint')}
                error={fieldMessage(t, errors[name])}
              >
                {(props) => (
                  <Input
                    {...props}
                    dir="ltr"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={10}
                    value={values[name]}
                    onChange={(e) => set({ [name]: e.target.value })}
                    onBlur={() => values[name] && set({ [name]: normalizeTime(values[name]) })}
                  />
                )}
              </Field>
            ))}
            <Field
              label={t('waiting.fields.priority')}
              hint={t('waiting.priorityHint')}
              error={fieldMessage(t, errors.priority)}
            >
              {(props) => (
                <select
                  {...props}
                  className={cn(controlClass, 'h-9')}
                  value={values.priority}
                  onChange={(e) => set({ priority: e.target.value as WaitingPriority })}
                >
                  {WAITING_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {t(`waiting.priorities.${p}`)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
          <Field
            label={t('appointments.fields.notes')}
            hint={t('appointments.notesHint')}
            error={fieldMessage(t, errors.notes)}
          >
            {(props) => (
              <textarea
                {...props}
                className={cn(controlClass, 'min-h-20 py-2')}
                dir="auto"
                value={values.notes}
                onChange={(e) => set({ notes: e.target.value })}
              />
            )}
          </Field>
          {errors._form && <FormAlert>{fieldMessage(t, errors._form)}</FormAlert>}
          {error && <FormAlert>{error}</FormAlert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onCancel}>
              {t('actions.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {t('actions.save')}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
