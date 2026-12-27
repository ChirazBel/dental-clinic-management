import { clinicDateKey, clinicTimeKey } from '@dcm/i18n';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AppointmentInputSchema,
  minutesOfDay,
  type AppointmentInput,
  type AppointmentView,
  type PractitionerView,
} from '../../../../shared/appointments';
import type { AppointmentTypeView } from '../../../../shared/appointment-types';
import { FreeSlotSchema, type WaitingView } from '../../../../shared/waiting';
import { Button } from '../../components/ui/button';
import { Checkbox, Field, FormAlert, Input } from '../../components/ui/input';
import { call } from '../../lib/bridge';
import { normalizeTime, timeOfMinutes } from '../../lib/calendar';
import { errorMessage } from '../../lib/errors';
import { fieldMessage, validateWith, type FieldErrors } from '../../lib/validation';
import { cn } from '../../lib/utils';
import { controlClass } from '../patients/PatientForm';
import { BookingWarning, typeLabel, type BookingQuestion } from './display';
import { PatientPicker, type ChosenPatient } from './PatientPicker';
import { NextAppointment, WaitingMatches, WaitingPreferences } from './waiting';

type FieldName = keyof AppointmentInput;

/** What the form starts with when it is opened from the calendar or a patient file. */
export interface AppointmentPrefill {
  date?: string;
  time?: string;
  practitionerId?: string | null;
}

const DURATIONS = [10, 15, 20, 30, 45, 60, 90, 120, 180, 240];
/** The usual durations, and the one already chosen. */
export const durationChoices = (current: number) =>
  [...new Set([...DURATIONS, current])].sort((a, b) => a - b);
export const DEFAULT_DURATION = 30;

const FORMAT_HINTS = {
  patientId: 'appointments.choosePatient',
  practitionerId: 'appointments.choosePractitioner',
  time: 'validation.time',
};

export function AppointmentForm({
  appointment,
  patient: initialPatient,
  prefill = {},
  waitingList = [],
  practitioners,
  types,
  onCancel,
  onSaved,
}: {
  /** The appointment being moved or edited; null for a new one. */
  appointment: AppointmentView | null;
  patient: ChosenPatient | null;
  prefill?: AppointmentPrefill;
  /** To take the patient off the list when the appointment is booked. */
  waitingList?: WaitingView[];
  practitioners: PractitionerView[];
  types: AppointmentTypeView[];
  onCancel(): void;
  onSaved(appointment: AppointmentView): void;
}) {
  const { t } = useTranslation();
  const [patient, setPatient] = useState(initialPatient);
  const [leavesList, setLeavesList] = useState(true);
  const waiting = appointment ? undefined : waitingList.find((w) => w.patient.id === patient?.id);
  const [values, setValues] = useState(() => {
    if (appointment) {
      const start = Date.parse(appointment.startsAt);
      return {
        practitionerId: appointment.practitioner.id,
        date: clinicDateKey(start),
        time: clinicTimeKey(start),
        typeId: appointment.type?.id ?? null,
        durationMinutes: (Date.parse(appointment.endsAt) - start) / 60_000,
        notes: appointment.notes ?? '',
      };
    }
    const only = practitioners.length === 1 ? practitioners[0]!.id : '';
    const asked = practitioners.find((p) => p.id === waiting?.practitioner?.id)?.id;
    return {
      practitionerId: prefill.practitionerId ?? asked ?? only,
      date: prefill.date ?? clinicDateKey(Date.now()),
      time: prefill.time ?? '',
      typeId: null as string | null,
      durationMinutes: waiting?.durationMinutes ?? DEFAULT_DURATION,
      notes: '',
    };
  });
  const [errors, setErrors] = useState<FieldErrors<FieldName | '_form'>>({});
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState<BookingQuestion | null>(null);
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
    // The question concerned the previous time.
    setQuestion(null);
  };

  const save = async (confirmed: boolean) => {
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
      const options = { confirmed };
      const result = await call(
        appointment
          ? window.dcm.appointments.update(appointment.id, appointment.version, fields, options)
          : waiting && leavesList
            ? window.dcm.waiting.book(waiting.id, fields, options)
            : window.dcm.appointments.create({ ...fields, patientId: patient.id }, options),
      );
      if (result.status === 'saved') {
        onSaved(result.appointment);
        return;
      }
      setQuestion(result);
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
  // Nor is a type that the clinic has removed.
  const kinds: { id: string; name: string }[] = [...types];
  if (appointment?.type && !kinds.some((k) => k.id === appointment.type?.id)) {
    kinds.push({ id: appointment.type.id, name: typeLabel(appointment.type, t) });
  }
  const freeSlot = FreeSlotSchema.safeParse({
    practitionerId: values.practitionerId,
    date: values.date,
    time: normalizeTime(values.time),
  });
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
          setLeavesList(true);
          setQuestion(null);
        }}
      />
      {waiting && (
        <div className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-4 text-sm">
          <p>
            <span className="font-medium">{t('waiting.onList')}</span>{' '}
            <WaitingPreferences entry={waiting} />
          </p>
          {waiting.nextAppointment && (
            <p className="font-medium">
              <NextAppointment entry={waiting} /> {t('waiting.cancelOther')}
            </p>
          )}
          <Checkbox
            label={t('waiting.takeOff')}
            checked={leavesList}
            onChange={(e) => setLeavesList(e.target.checked)}
          />
        </div>
      )}
      {!appointment && !patient && freeSlot.success && (
        <WaitingMatches
          slot={freeSlot.data}
          quiet
          onChoose={(entry) => {
            setPatient(entry.patient);
            setLeavesList(true);
            set({ durationMinutes: entry.durationMinutes });
          }}
        />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {kinds.length > 0 && (
          <Field
            label={t('appointments.fields.type')}
            hint={t('appointments.typeHint')}
            error={fieldMessage(t, errors.typeId)}
          >
            {(props) => (
              <select
                {...props}
                className={cn(controlClass, 'h-9')}
                value={values.typeId ?? ''}
                onChange={(e) => {
                  const typeId = e.target.value || null;
                  const usual = types.find((type) => type.id === typeId)?.durationMinutes;
                  set({ typeId, ...(usual && { durationMinutes: usual }) });
                }}
              >
                <option value="">{t('appointments.noType')}</option>
                {kinds.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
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
              {durationChoices(values.durationMinutes).map((n) => (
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
      {question && (
        <BookingWarning question={question} busy={busy} onConfirm={() => void save(true)} />
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('actions.cancel')}
        </Button>
        {!question && (
          <Button type="submit" disabled={busy}>
            {t(appointment ? 'actions.save' : 'appointments.book')}
          </Button>
        )}
      </div>
    </form>
  );
}
