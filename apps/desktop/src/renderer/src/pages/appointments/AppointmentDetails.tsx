import { clinicDateKey, clinicTimeKey, formatDateKey } from '@dcm/i18n';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import {
  CANCEL_REASONS,
  isEditable,
  isStatusPossibleAt,
  STATUS_TRANSITIONS,
  type AppointmentStatusChange,
  type AppointmentView,
  type CancelReason,
} from '../../../../shared/appointments';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Field, FormAlert } from '../../components/ui/input';
import { useToast } from '../../components/ui/toast';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { useNow } from '../../lib/use-now';
import { cn } from '../../lib/utils';
import { controlClass } from '../patients/PatientForm';
import {
  BookingWarning,
  type BookingQuestion,
  patientName,
  StatusBadge,
  timeRange,
  TypeName,
} from './display';
import { REMINDERS_PATH, type FromReminders } from './RemindersPage';
import { WaitingMatches } from './waiting';

export function AppointmentDetails({
  appointment: a,
  onChanged,
  onOutdated,
}: {
  appointment: AppointmentView;
  onChanged(appointment: AppointmentView): void;
  /** A change was refused: show the appointment as it is now. */
  onOutdated(): void;
}) {
  const { t } = useTranslation();
  const { can } = useSession();
  const { preferences } = usePreferences();
  const toast = useToast();
  const navigate = useNavigate();
  const { state } = useLocation();
  const fromReminders = (state as FromReminders | null)?.fromReminders === true;
  const now = useNow();
  const [cancelling, setCancelling] = useState(false);
  const [pending, setPending] = useState<{
    change: AppointmentStatusChange;
    question: BookingQuestion;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const language = preferences.language;
  const write = can('appointment.write');

  const apply = async (change: AppointmentStatusChange, confirmed = false) => {
    setBusy(true);
    setError(null);
    try {
      const result = await call(
        window.dcm.appointments.setStatus(a.id, a.version, change, { confirmed }),
      );
      if (result.status === 'confirm') {
        setPending({ change, question: result });
      } else {
        setPending(null);
        setCancelling(false);
        toast.success(
          t('appointments.statusSaved', { status: t(`appointments.status.${change.status}`) }),
        );
        onChanged(result.appointment);
      }
    } catch (e) {
      setPending(null);
      setCancelling(false);
      setError(errorMessage(t, e));
      onOutdated();
    }
    setBusy(false);
  };

  const start = Date.parse(a.startsAt);
  const slot = {
    practitionerId: a.practitioner.id,
    date: clinicDateKey(start),
    time: clinicTimeKey(start),
  };
  const next = STATUS_TRANSITIONS[a.status].filter((s) => isStatusPossibleAt(s, a.startsAt, now));
  const rows: [string, React.ReactNode][] = [
    [
      'patient',
      <>
        <Link
          to={`/patients/${a.patient.id}`}
          className="rounded text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <bdi>{patientName(a, language)}</bdi>
        </Link>{' '}
        <span className="ltr-isolate text-muted-foreground">{a.patient.fileNumber}</span>
      </>,
    ],
    [
      'phone',
      a.patient.phonePrimary && <span className="ltr-isolate">{a.patient.phonePrimary}</span>,
    ],
    [
      'practitioner',
      <bdi>{a.practitioner.displayName ?? t('appointments.unknownPractitioner')}</bdi>,
    ],
    ['type', a.type && <TypeName type={a.type} />],
    ['cancelReason', a.cancelReason && t(`appointments.cancelReasons.${a.cancelReason}`)],
    ['notes', a.notes && <bdi className="whitespace-pre-wrap">{a.notes}</bdi>],
  ];
  return (
    <Card data-testid="appointment">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col items-start gap-2">
          <CardTitle className="text-xl">
            {formatDateKey(clinicDateKey(Date.parse(a.startsAt)), language, {
              weekday: 'long',
              day: 'numeric',
              month: 'long',
              year: 'numeric',
            })}{' '}
            <span className="ltr-isolate">{timeRange(a)}</span>
          </CardTitle>
          <StatusBadge status={a.status} />
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" asChild>
            {fromReminders ? (
              <Link to={REMINDERS_PATH}>{t('reminders.back')}</Link>
            ) : (
              <Link to="/appointments">{t('appointments.backToCalendar')}</Link>
            )}
          </Button>
          {write && isEditable(a.status) && (
            <Button size="sm" asChild>
              <Link to={`/appointments/${a.id}/edit`} state={state}>
                {t('appointments.move')}
              </Link>
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          {rows
            .filter(([, value]) => value)
            .map(([name, value]) => (
              <div key={name} className="min-w-0">
                <dt className="text-xs text-muted-foreground">
                  {t(`appointments.fields.${name}`)}
                </dt>
                <dd className="text-sm break-words">{value}</dd>
              </div>
            ))}
        </dl>
        {error && <FormAlert>{error}</FormAlert>}
        {pending && (
          <BookingWarning
            question={pending.question}
            busy={busy}
            onConfirm={() => void apply(pending.change, true)}
          />
        )}
        {write && !pending && !cancelling && (
          <div
            role="group"
            aria-label={t('appointments.changeStatus')}
            className="flex flex-wrap gap-2"
          >
            {next.map((status, index) => (
              <Button
                key={status}
                size="sm"
                variant={index === 0 && status !== 'cancelled' ? 'default' : 'outline'}
                disabled={busy}
                onClick={() =>
                  status === 'cancelled' ? setCancelling(true) : void apply({ status })
                }
              >
                {t(`appointments.actions.${status}`)}
              </Button>
            ))}
          </div>
        )}
        {cancelling && (
          <CancelForm
            busy={busy}
            onBack={() => setCancelling(false)}
            onConfirm={(reason) => void apply({ status: 'cancelled', reason })}
          />
        )}
        {write && a.status === 'cancelled' && start > now && (
          <WaitingMatches
            slot={slot}
            onChoose={({ patient }) =>
              void navigate('/appointments/new', {
                state: { ...slot, patientId: patient.id, backTo: `/appointments/${a.id}` },
              })
            }
          />
        )}
      </CardContent>
    </Card>
  );
}

function CancelForm({
  busy,
  onBack,
  onConfirm,
}: {
  busy: boolean;
  onBack(): void;
  onConfirm(reason: CancelReason): void;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState<CancelReason | ''>('');
  const [missing, setMissing] = useState(false);
  const container = useRef<HTMLFormElement>(null);
  useEffect(() => container.current?.querySelector('select')?.focus(), []);
  return (
    <form
      ref={container}
      noValidate
      aria-label={t('appointments.actions.cancelled')}
      className="flex flex-col gap-4 rounded-lg border p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason) onConfirm(reason);
        else setMissing(true);
      }}
    >
      <Field
        label={t('appointments.fields.cancelReason')}
        hint={t('appointments.cancelHint')}
        error={missing && !reason ? t('validation.required') : null}
      >
        {(props) => (
          <select
            {...props}
            className={cn(controlClass, 'h-9')}
            value={reason}
            onChange={(e) => setReason(e.target.value as CancelReason)}
          >
            <option value="" disabled>
              {t('medical.choose')}
            </option>
            {CANCEL_REASONS.map((r) => (
              <option key={r} value={r}>
                {t(`appointments.cancelReasons.${r}`)}
              </option>
            ))}
          </select>
        )}
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onBack}>
          {t('actions.back')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('appointments.actions.cancelled')}
        </Button>
      </div>
    </form>
  );
}
