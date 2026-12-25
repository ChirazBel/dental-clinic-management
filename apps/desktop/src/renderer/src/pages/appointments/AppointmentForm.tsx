import { clinicDateKey, clinicTimeKey } from '@dcm/i18n';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AppointmentInputSchema,
  minutesOfDay,
  type AppointmentInput,
  type AppointmentView,
  type PractitionerView,
} from '../../../../shared/appointments';
import type { PatientNames, PatientSummary } from '../../../../shared/patients';
import { Button } from '../../components/ui/button';
import { Field, FormAlert, Input } from '../../components/ui/input';
import { call } from '../../lib/bridge';
import { normalizeTime, timeOfMinutes } from '../../lib/calendar';
import { errorMessage } from '../../lib/errors';
import { formatCalendarDate, patientNames } from '../../lib/patient-display';
import { usePreferences } from '../../lib/preferences';
import { fieldMessage, validateWith, type FieldErrors } from '../../lib/validation';
import { cn } from '../../lib/utils';
import { controlClass } from '../patients/PatientForm';
import { OverlapWarning } from './display';

type ChosenPatient = PatientNames & { id: string; fileNumber: string };
type FieldName = keyof AppointmentInput;

/** What the form starts with when it is opened from the calendar or a patient file. */
export interface AppointmentPrefill {
  date?: string;
  time?: string;
  practitionerId?: string | null;
}

const DURATIONS = [10, 15, 20, 30, 45, 60, 90, 120, 180, 240];
const DEFAULT_DURATION = 30;

const FORMAT_HINTS = {
  patientId: 'appointments.choosePatient',
  practitionerId: 'appointments.choosePractitioner',
  time: 'validation.time',
};

export function AppointmentForm({
  appointment,
  patient: initialPatient,
  prefill = {},
  practitioners,
  onCancel,
  onSaved,
}: {
  /** The appointment being moved or edited; null for a new one. */
  appointment: AppointmentView | null;
  patient: ChosenPatient | null;
  prefill?: AppointmentPrefill;
  practitioners: PractitionerView[];
  onCancel(): void;
  onSaved(appointment: AppointmentView): void;
}) {
  const { t } = useTranslation();
  const [patient, setPatient] = useState(initialPatient);
  const [values, setValues] = useState(() => {
    if (appointment) {
      const start = Date.parse(appointment.startsAt);
      return {
        practitionerId: appointment.practitioner.id,
        date: clinicDateKey(start),
        time: clinicTimeKey(start),
        durationMinutes: (Date.parse(appointment.endsAt) - start) / 60_000,
        notes: appointment.notes ?? '',
      };
    }
    const only = practitioners.length === 1 ? practitioners[0]!.id : '';
    return {
      practitionerId: prefill.practitionerId ?? only,
      date: prefill.date ?? clinicDateKey(Date.now()),
      time: prefill.time ?? '',
      durationMinutes: DEFAULT_DURATION,
      notes: '',
    };
  });
  const [errors, setErrors] = useState<FieldErrors<FieldName | '_form'>>({});
  const [error, setError] = useState<string | null>(null);
  const [overlaps, setOverlaps] = useState<AppointmentView[] | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  // Move to the first field to correct, in the order of the form.
  useEffect(() => {
    if (Object.keys(errors).length > 0) {
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [errors]);

  const set = (change: Partial<typeof values>) => {
    setValues((v) => ({ ...v, ...change }));
    // The answer about overlaps concerned the previous time.
    setOverlaps(null);
  };

  const save = async (confirmedOverlap: boolean) => {
    const fields = { ...values, time: normalizeTime(values.time) };
    setValues(fields);
    const checked = validateWith(
      AppointmentInputSchema,
      { ...fields, patientId: patient?.id ?? '' },
      FORMAT_HINTS,
    );
    setErrors(checked.ok ? {} : checked.errors);
    setError(null);
    if (!checked.ok || !patient) return;
    setBusy(true);
    try {
      const options = { confirmedOverlap };
      const result = await call(
        appointment
          ? window.dcm.appointments.update(appointment.id, appointment.version, fields, options)
          : window.dcm.appointments.create({ ...fields, patientId: patient.id }, options),
      );
      if (result.status === 'saved') {
        onSaved(result.appointment);
        return;
      }
      setOverlaps(result.overlaps);
    } catch (e) {
      setError(errorMessage(t, e));
    }
    setBusy(false);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy) void save(false);
  };

  // A dentist who is no longer offered stays selectable for the appointment they already have.
  const offered = [...practitioners];
  if (appointment && !offered.some((p) => p.id === appointment.practitioner.id)) {
    offered.push({
      id: appointment.practitioner.id,
      displayName: appointment.practitioner.displayName ?? t('appointments.unknownPractitioner'),
    });
  }
  const durations = [...new Set([...DURATIONS, values.durationMinutes])].sort((a, b) => a - b);
  const time = normalizeTime(values.time);
  const end = /^([01]\d|2[0-3]):[0-5]\d$/.test(time)
    ? minutesOfDay(time) + values.durationMinutes
    : null;

  return (
    <form
      ref={form}
      className="flex flex-col gap-6"
      onSubmit={submit}
      noValidate
      aria-label={t(appointment ? 'appointments.edit' : 'appointments.new')}
    >
      <PatientPicker
        patient={patient}
        fixed={appointment !== null}
        error={fieldMessage(t, errors.patientId)}
        onChange={(chosen) => {
          setPatient(chosen);
          setOverlaps(null);
        }}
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
              <option value="" disabled>
                {t('appointments.choosePractitioner')}
              </option>
              {offered.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={t('appointments.fields.date')} error={fieldMessage(t, errors.date)}>
          {(props) => (
            <Input
              {...props}
              type="date"
              dir="ltr"
              value={values.date}
              onChange={(e) => set({ date: e.target.value })}
            />
          )}
        </Field>
        {/* A text field: a time field follows the operating system, which may use AM and PM. */}
        <Field
          label={t('appointments.fields.time')}
          hint={t('appointments.timeHint')}
          error={fieldMessage(t, errors.time)}
        >
          {(props) => (
            <Input
              {...props}
              dir="ltr"
              inputMode="numeric"
              autoComplete="off"
              maxLength={10}
              value={values.time}
              onChange={(e) => set({ time: e.target.value })}
              onBlur={() =>
                values.time && setValues((v) => ({ ...v, time: normalizeTime(v.time) }))
              }
            />
          )}
        </Field>
        <Field
          label={t('appointments.fields.duration')}
          hint={
            end !== null && end < 24 * 60
              ? t('appointments.endsAt', { time: timeOfMinutes(end) })
              : undefined
          }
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
            onChange={(e) => setValues((v) => ({ ...v, notes: e.target.value }))}
          />
        )}
      </Field>
      {appointment?.status === 'confirmed' && (
        <p className="text-sm text-muted-foreground">{t('appointments.moveResetsConfirmation')}</p>
      )}
      {errors._form && <FormAlert>{fieldMessage(t, errors._form)}</FormAlert>}
      {error && <FormAlert>{error}</FormAlert>}
      {overlaps && (
        <OverlapWarning overlaps={overlaps} busy={busy} onConfirm={() => void save(true)} />
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('actions.cancel')}
        </Button>
        {!overlaps && (
          <Button type="submit" disabled={busy}>
            {t(appointment ? 'actions.save' : 'appointments.book')}
          </Button>
        )}
      </div>
    </form>
  );
}

const SEARCH_DELAY_MS = 150;
const MAX_SUGGESTIONS = 8;

/** Finds a patient of the register. Search text stays in this component. */
function PatientPicker({
  patient,
  fixed,
  error,
  onChange,
}: {
  patient: ChosenPatient | null;
  /** The patient of an existing appointment cannot be replaced by another one. */
  fixed: boolean;
  error: string | null;
  onChange(patient: ChosenPatient | null): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const language = preferences.language;
  const [text, setText] = useState('');
  const [results, setResults] = useState<PatientSummary[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const search = useCallback(
    async (query: string, isCurrent: () => boolean) => {
      try {
        const found = await call(window.dcm.patients.search({ text: query }));
        if (!isCurrent()) return;
        setResults(found.patients.slice(0, MAX_SUGGESTIONS));
        setFailure(null);
      } catch (e) {
        if (!isCurrent()) return;
        setResults(null);
        setFailure(errorMessage(t, e));
      }
    },
    [t],
  );
  useEffect(() => {
    if (patient || text.trim() === '') return;
    let current = true;
    const timer = setTimeout(() => void search(text, () => current), SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [patient, text, search]);

  if (patient) {
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm" data-testid="chosen-patient">
        <span className="font-medium">{t('appointments.fields.patient')}</span>
        <span>
          <bdi>{patientNames(patient, language).primary}</bdi>{' '}
          <span className="ltr-isolate text-muted-foreground">{patient.fileNumber}</span>
        </span>
        {!fixed && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setText('');
              setResults(null);
              onChange(null);
            }}
          >
            {t('appointments.changePatient')}
          </Button>
        )}
      </div>
    );
  }
  const shown = text.trim() === '' ? null : results;
  return (
    <div className="flex flex-col gap-2">
      <Field label={t('appointments.fields.patient')} hint={t('patients.searchHint')} error={error}>
        {(props) => (
          <Input
            {...props}
            type="search"
            dir="auto"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            value={text}
            onChange={(e) => setText(e.target.value)}
            // Enter in the search must not submit an unfinished form.
            onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
          />
        )}
      </Field>
      {failure && <FormAlert>{failure}</FormAlert>}
      <p role="status" className="text-sm text-muted-foreground">
        {shown?.length === 0 && t('patients.noMatch')}
      </p>
      {shown && shown.length > 0 && (
        <ul className="divide-y rounded-lg border" data-testid="patient-suggestions">
          {shown.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="flex w-full flex-wrap items-center gap-x-3 px-3 py-2 text-start text-sm outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
                onClick={() => onChange(p)}
              >
                <bdi className="font-medium">{patientNames(p, language).primary}</bdi>
                <span className="ltr-isolate text-muted-foreground">{p.fileNumber}</span>
                {p.birthDate && (
                  <span className="text-muted-foreground">
                    {formatCalendarDate(p.birthDate, language)}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
