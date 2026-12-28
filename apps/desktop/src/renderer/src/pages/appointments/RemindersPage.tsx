/** Reminder list (T3.9): whom to call about the appointments of a day. Nothing is sent. */
import { clinicDateKey, clinicTimeKey, formatDateKey } from '@dcm/i18n';
import { isDateKey } from '@dcm/shared';
import { Phone } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { AppointmentView } from '../../../../shared/appointments';
import { CALL_OUTCOMES, type CallOutcome, type ReminderView } from '../../../../shared/reminders';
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
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { useLoader } from '../../lib/use-loader';
import { useNow } from '../../lib/use-now';
import { patientName, StatusBadge, timeRange, TypeName } from './display';

export const REMINDERS_PATH = '/appointments/reminders';

/** Router state of an appointment opened from the list, so that one can come back to it. */
export interface FromReminders {
  fromReminders?: boolean;
}

interface Props {
  /** Null: the next day the clinic works. */
  date: string | null;
  onDate(date: string): void;
}

export function RemindersPage({ date, onDate }: Props) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const today = clinicDateKey(useNow());
  const fetchList = useCallback(() => call(window.dcm.reminders.list(date)), [date]);
  const [loaded, reload] = useLoader(fetchList);
  const [error, setError] = useState<string | null>(null);
  // The patients of the previous day are never shown under the new one.
  const list =
    loaded.kind === 'ready' && (date === null || loaded.data.date === date) ? loaded.data : null;
  const toCall = list?.reminders.filter((r) => r.appointment.status === 'scheduled') ?? [];
  const confirmed = list?.reminders.filter((r) => r.appointment.status === 'confirmed') ?? [];
  const day = date ?? list?.date ?? '';
  const done = (failure: string | null) => {
    setError(failure);
    reload();
  };
  return (
    <Card data-testid="reminders">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('reminders.title')}</CardTitle>
          <CardDescription>{t('reminders.description')}</CardDescription>
        </div>
        <Button size="sm" variant="outline" asChild>
          <Link to="/appointments">{t('appointments.backToCalendar')}</Link>
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-4">
          <Field label={t('reminders.day')}>
            {(props) => (
              <Input
                {...props}
                type="date"
                dir="ltr"
                className="w-40"
                min={today}
                value={day}
                onChange={(e) => {
                  if (isDateKey(e.target.value) && e.target.value >= today) {
                    setError(null);
                    onDate(e.target.value);
                  }
                }}
              />
            )}
          </Field>
          {day && (
            <p className="pb-2 text-sm font-medium" data-testid="reminders-day">
              {formatDateKey(day, preferences.language, {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
              })}
            </p>
          )}
        </div>
        {error && <FormAlert>{error}</FormAlert>}
        {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
        {!list && loaded.kind !== 'error' && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('status.loading')}
          </p>
        )}
        {list && (
          <p role="status" className="text-sm text-muted-foreground">
            {list.reminders.length === 0
              ? t('reminders.empty')
              : toCall.length === 0
                ? t('reminders.allConfirmed')
                : t('reminders.count', { count: toCall.length })}
          </p>
        )}
        <Section title={t('reminders.toCall')} reminders={toCall} onDone={done} />
        <Section title={t('reminders.confirmed')} reminders={confirmed} onDone={done} />
      </CardContent>
    </Card>
  );
}

interface RowActions {
  /** Something was saved, or refused with that message: the list is read again. */
  onDone(failure: string | null): void;
}

function Section({
  title,
  reminders,
  onDone,
}: RowActions & { title: string; reminders: ReminderView[] }) {
  if (reminders.length === 0) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      <ul className="divide-y rounded-lg border">
        {reminders.map((r) => (
          <ReminderRow key={r.appointment.id} reminder={r} onDone={onDone} />
        ))}
      </ul>
    </section>
  );
}

function ReminderRow({ reminder, onDone }: RowActions & { reminder: ReminderView }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const { preferences } = usePreferences();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const a = reminder.appointment;
  const name = patientName(a, preferences.language);
  const save = async (work: () => Promise<unknown>, message: string) => {
    setBusy(true);
    try {
      await work();
      toast.success(message);
      onDone(null);
    } catch (e) {
      onDone(errorMessage(t, e));
    }
    setBusy(false);
  };
  const confirm = () =>
    save(
      () =>
        // Never a question: the appointment keeps its time.
        call(
          window.dcm.appointments.setStatus(
            a.id,
            a.version,
            { status: 'confirmed' },
            { confirmed: false },
          ),
        ),
      t('appointments.statusSaved', { status: t('appointments.status.confirmed') }),
    );
  const record = (outcome: CallOutcome) =>
    save(
      () => call(window.dcm.reminders.recordCall(a.id, a.version, outcome)),
      t('reminders.recorded'),
    );
  return (
    <li className="flex flex-wrap items-center gap-3 p-3 text-sm">
      <div className="flex min-w-0 flex-1 flex-col gap-1 break-words">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="ltr-isolate font-medium">{timeRange(a)}</span>
          <Link
            to={`/appointments/${a.id}`}
            state={{ fromReminders: true } satisfies FromReminders}
            className="rounded font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <bdi>{name}</bdi>
          </Link>
          <span className="ltr-isolate text-muted-foreground">{a.patient.fileNumber}</span>
          {a.status === 'confirmed' && <StatusBadge status={a.status} />}
        </span>
        <Phones reminder={reminder} />
        <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          <bdi>{a.practitioner.displayName ?? t('appointments.unknownPractitioner')}</bdi>
          {a.type && <TypeName type={a.type} />}
        </span>
        <LastCall appointment={a} calls={reminder.calls} />
      </div>
      {can('appointment.write') && a.status === 'scheduled' && (
        <div
          role="group"
          aria-label={t('reminders.resultOf', { name })}
          className="flex flex-wrap gap-2"
        >
          <Button size="sm" disabled={busy} onClick={() => void confirm()}>
            {t('reminders.confirm')}
          </Button>
          {CALL_OUTCOMES.map((outcome) => (
            <Button
              key={outcome}
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void record(outcome)}
            >
              {t(`reminders.outcomes.${outcome}`)}
            </Button>
          ))}
        </div>
      )}
    </li>
  );
}

/** The person responsible first: for a child, they are the one to call. */
function Phones({
  reminder: { appointment: a, guardian, phoneSecondary },
}: {
  reminder: ReminderView;
}) {
  const { t } = useTranslation();
  const numbers = [
    guardian?.phone && { label: guardian.name ?? t('reminders.guardian'), phone: guardian.phone },
    a.patient.phonePrimary && {
      label: t('patients.fields.phonePrimary'),
      phone: a.patient.phonePrimary,
    },
    phoneSecondary && { label: t('patients.fields.phoneSecondary'), phone: phoneSecondary },
  ].filter((n) => !!n);
  return (
    <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {guardian?.name && !guardian.phone && (
        <span>
          {t('reminders.guardian')} <bdi>{guardian.name}</bdi>
        </span>
      )}
      {numbers.length === 0 && (
        <Link to={`/patients/${a.patient.id}`} className="text-destructive underline">
          {t('reminders.noPhone')}
        </Link>
      )}
      {numbers.map(({ label, phone }, index) => (
        <span key={index} className="inline-flex items-center gap-1">
          <Phone className="size-3 text-muted-foreground" aria-hidden="true" />
          <bdi className="text-muted-foreground">{label}</bdi>{' '}
          <span className="ltr-isolate font-medium">{phone}</span>
        </span>
      ))}
    </span>
  );
}

function LastCall({
  appointment,
  calls,
}: {
  appointment: AppointmentView;
  calls: ReminderView['calls'];
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const last = calls[0];
  if (!last || appointment.status !== 'scheduled') return null;
  const at = Date.parse(last.at);
  return (
    <span className="text-xs" data-testid="last-call">
      {t(`reminders.last.${last.outcome}`, {
        date: formatDateKey(clinicDateKey(at), preferences.language, { dateStyle: 'medium' }),
        time: clinicTimeKey(at),
      })}
      {calls.length > 1 && ` ${t('reminders.calls', { count: calls.length })}`}
    </span>
  );
}
