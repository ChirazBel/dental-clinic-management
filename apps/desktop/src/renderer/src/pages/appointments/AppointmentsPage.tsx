import { clinicDateKey, formatDateKey, type Language } from '@dcm/i18n';
import { isDateKey } from '@dcm/shared';
import { CalendarPlus, ChevronLeft, ChevronRight, Hourglass, PhoneCall } from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import {
  isEditable,
  isReleased,
  type AppointmentView,
  type PractitionerView,
} from '../../../../shared/appointments';
import type { AppointmentTypeView } from '../../../../shared/appointment-types';
import { TestDataNotice } from '../../components/TestDataNotice';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Checkbox, Field, FormAlert, Input } from '../../components/ui/input';
import { SegmentedControl } from '../../components/ui/segmented-control';
import { useToast } from '../../components/ui/toast';
import { call } from '../../lib/bridge';
import { CALENDAR_VIEWS, stepDate, visibleDays, type CalendarView } from '../../lib/calendar';
import { errorMessage } from '../../lib/errors';
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { useLoader, type Loaded } from '../../lib/use-loader';
import { useNow } from '../../lib/use-now';
import { cn } from '../../lib/utils';
import { controlClass } from '../patients/PatientForm';
import { AppointmentDetails } from './AppointmentDetails';
import { AppointmentForm, type AppointmentPrefill } from './AppointmentForm';
import { calendarColumns, MonthGrid, TimeGrid, type Slot } from './Calendar';
import { timeRange } from './display';
import type { AppointmentMove } from './drag';
import { MoveConfirmation } from './MoveConfirmation';
import { REMINDERS_PATH, RemindersPage } from './RemindersPage';
import { WaitingEdit, WaitingListPage, WaitingNew } from './WaitingListPage';

interface CalendarState {
  view: CalendarView;
  date: string;
  /** Null: every dentist. */
  practitionerId: string | null;
  showReleased: boolean;
}

/** Router state used to open the form from the calendar or from a patient file. */
export interface NewAppointmentState extends AppointmentPrefill {
  patientId?: string;
  /** Where Cancel goes back to. */
  backTo?: string;
}

const fetchChoices = () =>
  Promise.all([
    call(window.dcm.appointments.practitioners()),
    call(window.dcm.appointmentTypes.list()),
  ]);

export function AppointmentsPage() {
  const { can } = useSession();
  const write = can('appointment.write');
  // Kept here so the calendar is where it was when coming back from an appointment.
  const [calendar, setCalendar] = useState<CalendarState>(() => ({
    view: 'week',
    date: clinicDateKey(Date.now()),
    practitionerId: null,
    showReleased: false,
  }));
  const [reminderDay, setReminderDay] = useState<string | null>(null);
  const [choices] = useLoader(fetchChoices);
  const change = useCallback(
    (part: Partial<CalendarState>) => setCalendar((c) => ({ ...c, ...part })),
    [],
  );
  const showDay = (date: string) => change({ date });
  const back = <Navigate to="/appointments" replace />;
  return (
    <div className="flex flex-col gap-4">
      <TestDataNotice />
      <Ready loaded={choices}>
        {([dentists, types]) => (
          <Routes>
            <Route
              index
              element={<Calendar state={calendar} onChange={change} practitioners={dentists} />}
            />
            <Route
              path="new"
              element={
                write && dentists.length > 0 ? (
                  <NewAppointment practitioners={dentists} types={types} onBooked={showDay} />
                ) : (
                  back
                )
              }
            />
            <Route
              path="reminders"
              element={<RemindersPage date={reminderDay} onDate={setReminderDay} />}
            />
            <Route path="waiting" element={<WaitingListPage canBook={dentists.length > 0} />} />
            <Route
              path="waiting/new"
              element={write ? <WaitingNew practitioners={dentists} /> : back}
            />
            <Route
              path="waiting/:id/edit"
              element={write ? <WaitingEdit practitioners={dentists} /> : back}
            />
            <Route path=":id" element={<Appointment practitioners={dentists} types={types} />} />
            <Route
              path=":id/edit"
              element={
                write ? (
                  <Appointment practitioners={dentists} types={types} edit onMoved={showDay} />
                ) : (
                  back
                )
              }
            />
            <Route path="*" element={back} />
          </Routes>
        )}
      </Ready>
    </div>
  );
}

/** Shows loaded data, or that it is loading or could not be loaded (never an empty calendar). */
function Ready<T>({ loaded, children }: { loaded: Loaded<T>; children(data: T): ReactNode }) {
  const { t } = useTranslation();
  if (loaded.kind === 'loading') {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('status.loading')}
      </p>
    );
  }
  if (loaded.kind === 'error') return <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>;
  return children(loaded.data);
}

function periodLabel(view: CalendarView, days: string[], date: string, language: Language): string {
  const full = { day: 'numeric', month: 'long', year: 'numeric' } as const;
  if (view === 'month') {
    return formatDateKey(date, language, { month: 'long', year: 'numeric' });
  }
  if (view === 'day') return formatDateKey(date, language, { weekday: 'long', ...full });
  return `${formatDateKey(days[0]!, language, { day: 'numeric', month: 'long' })} – ${formatDateKey(days.at(-1)!, language, full)}`;
}

function Calendar({
  state,
  onChange,
  practitioners,
}: {
  state: CalendarState;
  onChange(part: Partial<CalendarState>): void;
  practitioners: PractitionerView[];
}) {
  const { t } = useTranslation();
  const { can } = useSession();
  const { preferences } = usePreferences();
  const navigate = useNavigate();
  const { view, date } = state;
  const days = visibleDays(view, date);
  const today = clinicDateKey(useNow());
  const book = can('appointment.write') && practitioners.length > 0;
  const prefill: NewAppointmentState = {
    practitionerId: state.practitionerId,
    ...(view === 'day' && date >= today && { date }),
  };
  const openSlot = (slot: Slot) => void navigate('/appointments/new', { state: slot });
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label={t(`appointments.previous.${view}`)}
            onClick={() => onChange({ date: stepDate(view, date, -1) })}
          >
            <ChevronLeft className="rtl:-scale-x-100" />
          </Button>
          <Button variant="outline" onClick={() => onChange({ date: today })}>
            {t('appointments.today')}
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label={t(`appointments.next.${view}`)}
            onClick={() => onChange({ date: stepDate(view, date, 1) })}
          >
            <ChevronRight className="rtl:-scale-x-100" />
          </Button>
          <CardTitle className="ms-2" aria-live="polite" data-testid="calendar-period">
            {periodLabel(view, days, date, preferences.language)}
          </CardTitle>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" asChild>
            <Link to={REMINDERS_PATH}>
              <PhoneCall aria-hidden="true" />
              {t('reminders.title')}
            </Link>
          </Button>
          <Button size="sm" variant="outline" asChild>
            <Link to="/appointments/waiting">
              <Hourglass aria-hidden="true" />
              {t('waiting.title')}
            </Link>
          </Button>
          {book && (
            <Button size="sm" asChild>
              <Link to="/appointments/new" state={prefill}>
                <CalendarPlus aria-hidden="true" />
                {t('appointments.new')}
              </Link>
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-4">
          <SegmentedControl
            label={t('appointments.view')}
            value={view}
            onChange={(next) => onChange({ view: next })}
            options={CALENDAR_VIEWS.map((value) => ({
              value,
              label: t(`appointments.views.${value}`),
            }))}
          />
          <Field label={t('appointments.goTo')}>
            {(props) => (
              <Input
                {...props}
                type="date"
                dir="ltr"
                className="w-40"
                value={date}
                onChange={(e) => isDateKey(e.target.value) && onChange({ date: e.target.value })}
              />
            )}
          </Field>
          {practitioners.length > 1 && (
            <Field label={t('appointments.fields.practitioner')}>
              {(props) => (
                <select
                  {...props}
                  className={cn(controlClass, 'h-9 w-56')}
                  value={state.practitionerId ?? ''}
                  onChange={(e) => onChange({ practitionerId: e.target.value || null })}
                >
                  <option value="">{t('appointments.allPractitioners')}</option>
                  {practitioners.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}
          <Checkbox
            className="pb-2"
            label={t('appointments.showReleased')}
            checked={state.showReleased}
            onChange={(e) => onChange({ showReleased: e.target.checked })}
          />
        </div>
        {practitioners.length === 0 && (
          <p role="note" className="rounded-lg bg-muted p-3 text-sm">
            {t('appointments.noPractitioner')}
          </p>
        )}
        {/* Keyed: the appointments of another period are never shown under this one. */}
        <CalendarContent
          key={`${days[0]}/${days.at(-1)}`}
          state={state}
          days={days}
          practitioners={practitioners}
          onDay={(day) => onChange({ view: 'day', date: day })}
          onSlot={book ? openSlot : null}
        />
      </CardContent>
    </Card>
  );
}

/** A new confirmation for every drop: a warning about the previous place is not kept. */
const moveKey = (m: AppointmentMove) => [m.appointment.id, m.columnKey, m.start, m.end].join('/');

function CalendarContent({
  state,
  days,
  practitioners,
  onDay,
  onSlot,
}: {
  state: CalendarState;
  days: string[];
  practitioners: PractitionerView[];
  onDay(date: string): void;
  onSlot: ((slot: Slot) => void) | null;
}) {
  const { t } = useTranslation();
  const { can } = useSession();
  const { preferences } = usePreferences();
  const from = days[0]!;
  const to = days.at(-1)!;
  const fetchPeriod = useCallback(
    () =>
      Promise.all([
        call(window.dcm.appointments.list({ from, to })),
        call(window.dcm.opening.get({ from, to })),
      ]),
    [from, to],
  );
  const [loaded, reload] = useLoader(fetchPeriod);
  const [move, setMove] = useState<AppointmentMove | null>(null);
  return (
    <Ready loaded={loaded}>
      {([all, opening]) => {
        const mine = all.filter(
          (a) => state.practitionerId === null || a.practitioner.id === state.practitionerId,
        );
        const shown = mine.filter((a) => state.showReleased || !isReleased(a.status));
        return (
          <>
            <p role="status" className="text-sm text-muted-foreground" data-testid="calendar-count">
              {t('appointments.count', { count: shown.length })}
            </p>
            {state.view === 'month' ? (
              <MonthGrid
                days={days}
                month={state.date.slice(0, 7)}
                appointments={shown}
                opening={opening}
                onDay={onDay}
              />
            ) : (
              <TimeGrid
                columns={calendarColumns(
                  days,
                  shown,
                  practitioners,
                  state.practitionerId,
                  preferences.language,
                  t('appointments.unknownPractitioner'),
                )}
                opening={opening}
                onSlot={onSlot}
                proposed={move}
                onMove={can('appointment.write') ? setMove : null}
              />
            )}
            {move && (
              <MoveConfirmation
                key={moveKey(move)}
                move={move}
                practitioners={practitioners}
                onDone={() => {
                  setMove(null);
                  reload();
                }}
                onCancel={() => setMove(null)}
              />
            )}
          </>
        );
      }}
    </Ready>
  );
}

function NewAppointment({
  practitioners,
  types,
  onBooked,
}: {
  practitioners: PractitionerView[];
  types: AppointmentTypeView[];
  onBooked(date: string): void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { preferences } = usePreferences();
  const prefill = (useLocation().state ?? {}) as NewAppointmentState;
  const { patientId, backTo } = prefill;
  const fetchData = useCallback(
    () =>
      Promise.all([
        patientId ? call(window.dcm.patients.get(patientId)) : null,
        call(window.dcm.waiting.list()),
      ]),
    [patientId],
  );
  const [loaded] = useLoader(fetchData);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('appointments.new')}</CardTitle>
      </CardHeader>
      <CardContent>
        <Ready loaded={loaded}>
          {([patient, waitingList]) => (
            <AppointmentForm
              appointment={null}
              patient={patient}
              waitingList={waitingList}
              prefill={prefill}
              practitioners={practitioners}
              types={types}
              onCancel={() =>
                void navigate(backTo ?? (patientId ? `/patients/${patientId}` : '/appointments'), {
                  replace: true,
                })
              }
              onSaved={(a) => {
                const day = clinicDateKey(Date.parse(a.startsAt));
                toast.success(
                  t('appointments.booked', {
                    date: formatDateKey(day, preferences.language, { dateStyle: 'medium' }),
                    time: timeRange(a).slice(0, 5),
                  }),
                );
                onBooked(day);
                void navigate('/appointments', { replace: true });
              }}
            />
          )}
        </Ready>
      </CardContent>
    </Card>
  );
}

interface AppointmentProps {
  practitioners: PractitionerView[];
  types: AppointmentTypeView[];
  edit?: boolean;
  onMoved?(date: string): void;
}

function Appointment(props: AppointmentProps) {
  const { id } = useParams();
  // Keyed: opening another appointment never shows data of the previous one.
  return <LoadedAppointment key={id} id={id ?? ''} {...props} />;
}

function LoadedAppointment({
  id,
  practitioners,
  types,
  edit = false,
  onMoved,
}: AppointmentProps & { id: string }) {
  const fetchAppointment = useCallback(() => call(window.dcm.appointments.get(id)), [id]);
  const [loaded, reload] = useLoader(fetchAppointment);
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const { state } = useLocation();
  const leave = () => {
    reload();
    void navigate(`/appointments/${id}`, { replace: true, state });
  };
  return (
    <Ready loaded={loaded}>
      {(appointment: AppointmentView) =>
        edit && isEditable(appointment.status) ? (
          <Card>
            <CardHeader>
              <CardTitle>{t('appointments.edit')}</CardTitle>
            </CardHeader>
            <CardContent>
              <AppointmentForm
                appointment={appointment}
                patient={appointment.patient}
                practitioners={practitioners}
                types={types}
                onCancel={leave}
                onSaved={(a) => {
                  toast.success(t('appointments.saved'));
                  onMoved?.(clinicDateKey(Date.parse(a.startsAt)));
                  leave();
                }}
              />
            </CardContent>
          </Card>
        ) : (
          <AppointmentDetails appointment={appointment} onChanged={reload} onOutdated={reload} />
        )
      }
    </Ready>
  );
}
