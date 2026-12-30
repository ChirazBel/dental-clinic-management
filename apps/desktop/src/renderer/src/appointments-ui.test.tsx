// @vitest-environment jsdom
/** Calendar and appointments (T3.5). Synthetic data only. */
import { clinicDateKey, createI18n, type Language } from '@dcm/i18n';
import { addDays, weekOf, type Role } from '@dcm/shared';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppointmentSaveResult,
  AppointmentStatus,
  AppointmentView,
} from '../../shared/appointments';
import type { AppointmentTypeView } from '../../shared/appointment-types';
import type { DcmBridge } from '../../shared/ipc';
import { PatientInputSchema, type PatientView } from '../../shared/patients';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge, ok } from './test-bridge';

const TODAY = clinicDateKey(Date.now());
const PATIENT = {
  id: '01900000-0000-7000-8000-0000000000b1',
  fileNumber: 'A-00001',
  lastName: 'Ben Exemple',
  firstName: 'Zoé',
  lastNameAr: 'بن مثال',
  firstNameAr: 'زوي',
  birthDate: '1990-05-01',
  phonePrimary: '98 000 111',
};
const DR_A = { id: '01900000-0000-7000-8000-0000000000a1', displayName: 'Dr Alpha' };
const DR_B = { id: '01900000-0000-7000-8000-0000000000a2', displayName: 'Dr Beta' };

/** Clinic time (UTC+1). */
function appointment(
  over: Partial<AppointmentView> = {},
  day = TODAY,
  time = '14:00',
): AppointmentView {
  const start = Date.parse(`${day}T${time}:00+01:00`);
  return {
    id: '01900000-0000-7000-8000-0000000000e1',
    patient: PATIENT,
    practitioner: DR_A,
    type: null,
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(start + 30 * 60_000).toISOString(),
    status: 'scheduled',
    cancelReason: null,
    notes: null,
    version: 1,
    ...over,
  };
}

beforeEach(() => {
  document.documentElement.removeAttribute('dir');
});

async function open(
  options: {
    path?: string;
    role?: Role;
    language?: Language;
    list?: AppointmentView[];
    dentists?: (typeof DR_A)[];
    prepare?: (bridge: DcmBridge) => void;
  } = {},
) {
  const { path = '', role = 'receptionist', language = 'en', list = [], prepare } = options;
  window.location.hash = `#/appointments${path}`;
  const view = activeView([role], { language, theme: 'light' });
  const bridge = installBridge(view);
  bridge.appointments.practitioners = vi.fn(() => ok(options.dentists ?? [DR_A, DR_B]));
  bridge.appointments.list = vi.fn(() => ok(list));
  bridge.appointments.get = vi.fn(() => ok(list[0]!));
  bridge.patients.search = vi.fn(() => ok({ patients: [PATIENT], hasMore: false }));
  prepare?.(bridge);
  const i18n = await createI18n(language);
  render(
    <SessionProvider initial={view}>
      <PreferencesProvider i18n={i18n}>
        <App />
      </PreferencesProvider>
    </SessionProvider>,
  );
  return { bridge, user: userEvent.setup() };
}

const NAME = /Ben Exemple Zoé/;

describe('calendar', () => {
  it('opens on this week and asks for exactly its days', async () => {
    const { bridge } = await open({ list: [appointment()] });
    const link = await screen.findByRole('link', { name: NAME });
    expect(link).toHaveAccessibleName('14:00–14:30, Ben Exemple Zoé, Dr Alpha, Scheduled');
    const week = weekOf(TODAY);
    expect(bridge.appointments.list).toHaveBeenCalledWith({ from: week[0], to: week[6] });
    expect(within(screen.getByTestId('time-grid')).getAllByRole('region')).toHaveLength(7);
    expect(screen.getByTestId('synthetic-only')).toBeInTheDocument();
  });

  it('hides cancelled and missed appointments until asked', async () => {
    const { user } = await open({
      list: [appointment({ status: 'cancelled', cancelReason: 'patient' })],
    });
    expect(await screen.findByText('0 appointments')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: NAME })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /cancelled and missed/ }));
    expect(screen.getByRole('link', { name: /Cancelled/ })).toBeInTheDocument();
  });

  it('shows one column per dentist on a day, and filters by dentist', async () => {
    const other = appointment({ id: 'x', practitioner: DR_B });
    const { user } = await open({ list: [appointment(), other] });
    await user.click(await screen.findByRole('radio', { name: 'Day' }));
    const alpha = await screen.findByRole('region', { name: 'Dr Alpha' });
    expect(within(alpha).getAllByRole('link')).toHaveLength(1);
    await user.selectOptions(screen.getByLabelText('Dentist'), 'Dr Beta');
    expect(screen.getByText('1 appointment')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Dr Beta/ })).toBeInTheDocument();
  });

  it('keeps a dentist who left visible on the days they still have appointments', async () => {
    const gone = { id: 'gone', displayName: null };
    const { user } = await open({ list: [appointment({ practitioner: gone })] });
    await user.click(await screen.findByRole('radio', { name: 'Day' }));
    const column = await screen.findByRole('region', { name: 'Unknown dentist' });
    expect(within(column).getByRole('link', { name: NAME })).toBeInTheDocument();
  });

  it('summarises a busy day of the month and opens it', async () => {
    const list = Array.from({ length: 5 }, (_, i) =>
      appointment({ id: `m${i}` }, TODAY, `0${i + 4}:00`),
    );
    const { user } = await open({ list });
    await user.click(await screen.findByRole('radio', { name: 'Month' }));
    const grid = await screen.findByTestId('month-grid');
    expect(within(grid).getAllByRole('link')).toHaveLength(3);
    await user.click(within(grid).getByRole('button', { name: '+ 2 more' }));
    expect(await screen.findByTestId('time-grid')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Day' })).toBeChecked();
  });

  it('pages through weeks and returns to today', async () => {
    const { bridge, user } = await open();
    await user.click(await screen.findByRole('button', { name: 'Next week' }));
    const next = weekOf(addDays(TODAY, 7));
    await waitFor(() =>
      expect(bridge.appointments.list).toHaveBeenLastCalledWith({ from: next[0], to: next[6] }),
    );
    const period = screen.getByTestId('calendar-period').textContent;
    await user.click(screen.getByRole('button', { name: 'Today' }));
    expect(screen.getByTestId('calendar-period')).not.toHaveTextContent(period!);
  });

  it('never shows a failed load as a free day', async () => {
    await open({ prepare: (b) => (b.appointments.list = vi.fn(() => fail('internal'))) });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('time-grid')).not.toBeInTheDocument();
  });

  it('explains what is missing when there is no dentist', async () => {
    await open({ dentists: [] });
    expect(await screen.findByText(/no active dentist account/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'New appointment' })).not.toBeInTheDocument();
  });

  it('lets the assistant read but not book or change anything', async () => {
    const { user } = await open({ role: 'assistant', list: [appointment()] });
    const link = await screen.findByRole('link', { name: NAME });
    expect(screen.queryByRole('link', { name: 'New appointment' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^New appointment,/ })).not.toBeInTheDocument();
    await user.click(link);
    expect(await screen.findByTestId('appointment')).toHaveTextContent('A-00001');
    expect(screen.queryByRole('group', { name: 'Change the status' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Move or edit' })).not.toBeInTheDocument();
  });

  it('is not offered to an administrator without a clinic role', async () => {
    const { bridge } = await open({ role: 'administrator' });
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Dashboard');
    expect(screen.queryByRole('link', { name: 'Appointments' })).not.toBeInTheDocument();
    expect(bridge.appointments.list).not.toHaveBeenCalled();
  });

  it('works in Arabic, with names in Arabic', async () => {
    await open({ language: 'ar', list: [appointment()] });
    expect(await screen.findByRole('link', { name: /بن مثال زوي/ })).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByText('موعد واحد')).toBeInTheDocument();
  });
});

describe('booking', () => {
  it('points at what is missing and sends nothing', async () => {
    const { bridge, user } = await open({ path: '/new' });
    const form = await screen.findByRole('form', { name: 'New appointment' });
    await user.click(within(form).getByRole('button', { name: 'Book appointment' }));
    expect(within(form).getByRole('searchbox')).toHaveFocus();
    expect(within(form).getByText('Search for a patient, then choose one.')).toBeInTheDocument();
    expect(within(form).getByText('Time such as 9:30 or 14:00.')).toBeInTheDocument();
    expect(bridge.appointments.create).not.toHaveBeenCalled();
  });

  it('books from a free slot, asking before booking over another appointment', async () => {
    const taken = appointment({ id: 'taken' });
    const { bridge, user } = await open({
      prepare: (b) => {
        b.appointments.create = vi
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            value: { status: 'confirm', overlaps: [taken], closed: null },
          })
          .mockResolvedValueOnce({
            ok: true,
            value: { status: 'saved', appointment: appointment() },
          });
      },
    });
    await user.click(await screen.findByRole('radio', { name: 'Day' }));
    const beta = await screen.findByRole('region', { name: 'Dr Beta' });
    await user.click(within(beta).getByRole('button', { name: /14:00$/ }));

    const form = await screen.findByRole('form', { name: 'New appointment' });
    expect(within(form).getByLabelText('Time')).toHaveValue('14:00');
    expect(within(form).getByLabelText('Dentist')).toHaveDisplayValue('Dr Beta');
    await user.type(within(form).getByRole('searchbox'), 'exemple');
    await user.click(await within(form).findByRole('button', { name: NAME }));
    await user.clear(within(form).getByLabelText('Time'));
    await user.type(within(form).getByLabelText('Time'), '14h15');
    await user.click(within(form).getByRole('button', { name: 'Book appointment' }));

    const input = {
      patientId: PATIENT.id,
      practitionerId: DR_B.id,
      date: TODAY,
      time: '14:15',
      durationMinutes: 30,
      typeId: null,
      notes: '',
    };
    expect(await within(form).findByTestId('booking-warning')).toHaveTextContent('14:00–14:30');
    expect(bridge.appointments.create).toHaveBeenLastCalledWith(input, { confirmed: false });
    await user.click(within(form).getByRole('button', { name: 'Save anyway' }));
    expect(bridge.appointments.create).toHaveBeenLastCalledWith(input, { confirmed: true });
    expect(await screen.findByText(/^Appointment booked/)).toBeInTheDocument();
    expect(await screen.findByTestId('time-grid')).toBeInTheDocument();
  });

  it('asks again when the time changes after a warning', async () => {
    const { user } = await open({
      dentists: [DR_A],
      path: '/new',
      prepare: (b) =>
        (b.appointments.create = vi.fn(() =>
          ok<AppointmentSaveResult>({ status: 'confirm', overlaps: [appointment()], closed: null }),
        )),
    });
    const form = await screen.findByRole('form', { name: 'New appointment' });
    await user.type(within(form).getByRole('searchbox'), 'ex');
    await user.click(await within(form).findByRole('button', { name: NAME }));
    await user.type(within(form).getByLabelText('Time'), '14');
    await user.click(within(form).getByRole('button', { name: 'Book appointment' }));
    await within(form).findByTestId('booking-warning');
    await user.selectOptions(within(form).getByLabelText('Duration'), '15 minutes');
    expect(within(form).queryByTestId('booking-warning')).not.toBeInTheDocument();
    expect(within(form).getByRole('button', { name: 'Book appointment' })).toBeInTheDocument();
  });

  it('starts from the patient file with that patient', async () => {
    const file: PatientView = {
      ...PatientInputSchema.parse({ lastName: 'Ben Exemple', firstName: 'Zoé' }),
      id: PATIENT.id,
      fileNumber: 'A-00001',
      version: 1,
      createdAt: '2026-12-21T09:00:00.000Z',
      updatedAt: '2026-12-21T09:00:00.000Z',
      mergedFiles: [],
    };
    const { user } = await open({ prepare: (b) => (b.patients.get = vi.fn(() => ok(file))) });
    await screen.findByTestId('time-grid');
    window.location.hash = `#/patients/${PATIENT.id}`;
    await user.click(
      within(await screen.findByTestId('patient-file')).getByRole('link', {
        name: 'New appointment',
      }),
    );
    expect(await screen.findByTestId('chosen-patient')).toHaveTextContent('A-00001');
    expect(window.location.hash).toBe('#/appointments/new');
  });
});

describe('an appointment', () => {
  const PATH = '/01900000-0000-7000-8000-0000000000e1';
  // A day in the past: every status is possible.
  const past = (status: AppointmentStatus) =>
    appointment(
      { status, ...(status === 'cancelled' && { cancelReason: 'patient' }) },
      addDays(TODAY, -1),
    );

  it('offers only the status changes that make sense', async () => {
    await open({ path: PATH, list: [past('completed')] });
    const group = await screen.findByRole('group', { name: 'Change the status' });
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Seat in the chair']);
    expect(screen.queryByRole('link', { name: 'Move or edit' })).not.toBeInTheDocument();
  });

  it('does not offer arrival or absence before the day', async () => {
    await open({ path: PATH, list: [appointment({}, addDays(TODAY, 2))] });
    const group = await screen.findByRole('group', { name: 'Change the status' });
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Mark as confirmed', 'Cancel the appointment']);
  });

  it('cancels only with a reason', async () => {
    const { bridge, user } = await open({
      path: PATH,
      list: [past('scheduled')],
      prepare: (b) =>
        (b.appointments.setStatus = vi.fn(() =>
          ok<AppointmentSaveResult>({ status: 'saved', appointment: past('cancelled') }),
        )),
    });
    await user.click(await screen.findByRole('button', { name: 'Cancel the appointment' }));
    const form = screen.getByRole('form', { name: 'Cancel the appointment' });
    expect(within(form).getByLabelText('Reason for cancelling')).toHaveFocus();
    await user.click(within(form).getByRole('button', { name: 'Cancel the appointment' }));
    expect(within(form).getByText('This field is required.')).toBeInTheDocument();
    expect(bridge.appointments.setStatus).not.toHaveBeenCalled();
    await user.selectOptions(within(form).getByRole('combobox'), 'Requested by the patient');
    await user.click(within(form).getByRole('button', { name: 'Cancel the appointment' }));
    expect(bridge.appointments.setStatus).toHaveBeenCalledWith(
      past('scheduled').id,
      1,
      { status: 'cancelled', reason: 'patient' },
      { confirmed: false },
    );
    expect(await screen.findByText('Status saved: Cancelled.')).toBeInTheDocument();
  });

  it('shows the current appointment when a change was refused as outdated', async () => {
    const { bridge, user } = await open({
      path: PATH,
      list: [past('scheduled')],
      prepare: (b) => (b.appointments.setStatus = vi.fn(() => fail('appointment_changed'))),
    });
    const button = await screen.findByRole('button', { name: 'Mark as confirmed' });
    bridge.appointments.get = vi.fn(() => ok({ ...past('arrived'), version: 2 }));
    await user.click(button);
    expect(await screen.findByText(/changed in the meantime/)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId('appointment-status')).toHaveAttribute('data-status', 'arrived'),
    );
  });

  it('moves an appointment, keeping its patient', async () => {
    const confirmed = appointment({ status: 'confirmed', notes: 'Remarque' }, addDays(TODAY, 1));
    const { bridge, user } = await open({
      path: `${PATH}/edit`,
      list: [confirmed],
      prepare: (b) =>
        (b.appointments.update = vi.fn(() =>
          ok<AppointmentSaveResult>({ status: 'saved', appointment: confirmed }),
        )),
    });
    const form = await screen.findByRole('form', { name: 'Move or edit the appointment' });
    expect(within(form).queryByRole('button', { name: 'Change patient' })).not.toBeInTheDocument();
    expect(within(form).getByText(/must be confirmed again/)).toBeInTheDocument();
    await user.clear(within(form).getByLabelText('Time'));
    await user.type(within(form).getByLabelText('Time'), '9:05');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(bridge.appointments.update).toHaveBeenCalledWith(
      confirmed.id,
      1,
      {
        practitionerId: DR_A.id,
        date: addDays(TODAY, 1),
        time: '09:05',
        durationMinutes: 30,
        typeId: null,
        notes: 'Remarque',
      },
      { confirmed: false },
    );
    expect(await screen.findByText('Appointment changed.')).toBeInTheDocument();
  });
});

describe('appointment types', () => {
  const CHECKUP: AppointmentTypeView = {
    id: '01900000-0000-7000-8000-0000000000f1',
    name: 'Contrôle',
    durationMinutes: 15,
    colour: 'teal',
    version: 1,
  };
  const typed = { id: CHECKUP.id, name: CHECKUP.name, colour: CHECKUP.colour };
  const withTypes =
    (types: AppointmentTypeView[], result = appointment()) =>
    (b: DcmBridge) => {
      b.appointmentTypes.list = vi.fn(() => ok(types));
      const saved = () => ok<AppointmentSaveResult>({ status: 'saved', appointment: result });
      b.appointments.create = vi.fn(saved);
      b.appointments.update = vi.fn(saved);
    };

  it('shows the type in the calendar, in words and with its colour', async () => {
    await open({ list: [appointment({ type: typed })] });
    const link = await screen.findByRole('link', { name: NAME });
    expect(link).toHaveAccessibleName(
      '14:00–14:30, Ben Exemple Zoé, Contrôle, Dr Alpha, Scheduled',
    );
    expect(link).toHaveTextContent('Contrôle · Dr Alpha');
    expect(link.querySelector('[data-type-colour]')).toHaveAttribute('data-type-colour', 'teal');
  });

  it('proposes the usual duration of the chosen type, which can be changed', async () => {
    const { bridge, user } = await open({
      path: '/new',
      dentists: [DR_A],
      prepare: withTypes([
        CHECKUP,
        { ...CHECKUP, id: CHECKUP.id.replace('f1', 'f2'), name: 'Long', durationMinutes: 75 },
      ]),
    });
    const form = await screen.findByRole('form', { name: 'New appointment' });
    const duration = within(form).getByLabelText('Duration');
    await user.selectOptions(within(form).getByLabelText('Type'), 'Long');
    expect(duration).toHaveValue('75');
    await user.selectOptions(within(form).getByLabelText('Type'), 'Contrôle');
    expect(duration).toHaveValue('15');
    await user.selectOptions(duration, '20 minutes');
    await user.type(within(form).getByRole('searchbox'), 'exemple');
    await user.click(await within(form).findByRole('button', { name: NAME }));
    await user.type(within(form).getByLabelText('Time'), '14:00');
    await user.click(within(form).getByRole('button', { name: 'Book appointment' }));
    expect(bridge.appointments.create).toHaveBeenCalledWith(
      expect.objectContaining({ typeId: CHECKUP.id, durationMinutes: 20 }),
      { confirmed: false },
    );
  });

  it('does not ask for a type when the clinic has none', async () => {
    await open({ path: '/new' });
    await screen.findByRole('form', { name: 'New appointment' });
    expect(screen.queryByLabelText('Type')).not.toBeInTheDocument();
  });

  it('keeps a removed type, and its duration, when the appointment is edited', async () => {
    const mine = appointment({ type: typed }, addDays(TODAY, 1));
    const { bridge, user } = await open({
      path: `/${mine.id}/edit`,
      list: [mine],
      prepare: withTypes([], mine),
    });
    expect(await screen.findByLabelText('Type')).toHaveDisplayValue('Contrôle');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(bridge.appointments.update).toHaveBeenCalledWith(
      mine.id,
      1,
      expect.objectContaining({ typeId: CHECKUP.id, durationMinutes: 30 }),
      { confirmed: false },
    );
    expect(await screen.findByTestId('appointment')).toHaveTextContent('TypeContrôle');
  });
});

describe('dragging an appointment', () => {
  const TOMORROW = addDays(TODAY, 1);

  /**
   * jsdom draws nothing: columns of 100 px side by side, one pixel per minute from 8:00. The day
   * view of tomorrow has one column per dentist.
   */
  async function openDay(options: Parameters<typeof open>[0] = {}) {
    const opened = await open(options);
    await opened.user.click(await screen.findByRole('radio', { name: 'Day' }));
    await opened.user.click(screen.getByRole('button', { name: 'Next day' }));
    await screen.findByRole('region', { name: 'Dr Alpha' });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const section = this.closest('section');
      const index = section ? [...section.parentElement!.children].indexOf(section) - 1 : 0;
      return new DOMRect(index * 100, 0, 100, 600);
    });
    return opened;
  }
  afterEach(() => vi.restoreAllMocks());

  const pointer = { pointerId: 1, pointerType: 'mouse', button: 0 };
  /** Presses at 14:10 in the first column (x 50, y 370) and drops at `to`. */
  function drag(element: Element, to: { x: number; y: number }, type = 'mouse') {
    const event = { ...pointer, pointerType: type };
    fireEvent.pointerDown(element, { ...event, clientX: 50, clientY: 370 });
    fireEvent.pointerMove(window, { ...event, clientX: to.x, clientY: to.y });
    return () => {
      fireEvent.pointerUp(window, { ...event, clientX: to.x, clientY: to.y });
      fireEvent.click(element);
    };
  }
  const saved = (b: DcmBridge) =>
    (b.appointments.update = vi.fn(() =>
      ok<AppointmentSaveResult>({ status: 'saved', appointment: appointment({}, TOMORROW) }),
    ));

  it('asks before it moves an appointment to another time and dentist', async () => {
    const type = { id: '01900000-0000-7000-8000-0000000000f1', name: null, colour: null };
    const confirmed = appointment({ status: 'confirmed', notes: 'Remarque', type }, TOMORROW);
    const { bridge, user } = await openDay({ list: [confirmed], prepare: saved });
    const link = await screen.findByRole('link', { name: NAME });
    const drop = drag(link, { x: 150, y: 430 });
    expect(await screen.findByTestId('move-preview')).toHaveTextContent('15:00–15:30');
    expect(
      within(screen.getByRole('region', { name: 'Dr Beta' })).getByTestId('move-preview'),
    ).toBeInTheDocument();
    drop();

    // The click that ends the drag does not open the appointment, and nothing is saved yet.
    const group = await screen.findByRole('group', { name: /Move this appointment\? Ben Exemple/ });
    expect(window.location.hash).toBe('#/appointments');
    expect(bridge.appointments.update).not.toHaveBeenCalled();
    expect(group).toHaveTextContent('14:00–14:30 · Dr Alpha');
    expect(group).toHaveTextContent('15:00–15:30 · Dr Beta');
    expect(group).toHaveTextContent('must be confirmed again');
    const button = within(group).getByRole('button', { name: 'Move' });
    expect(button).toHaveFocus();
    const loads = vi.mocked(bridge.appointments.list).mock.calls.length;
    await user.click(button);
    expect(bridge.appointments.update).toHaveBeenCalledWith(
      confirmed.id,
      1,
      {
        practitionerId: DR_B.id,
        date: TOMORROW,
        time: '15:00',
        durationMinutes: 30,
        typeId: type.id,
        notes: 'Remarque',
      },
      { confirmed: false },
    );
    await waitFor(() => expect(screen.queryByTestId('move-confirmation')).toBeNull());
    expect(screen.getByText('Appointment changed.')).toBeInTheDocument();
    await waitFor(() => expect(bridge.appointments.list).toHaveBeenCalledTimes(loads + 1));
  });

  it('asks again when the new time is taken, and Cancel saves nothing', async () => {
    const mine = appointment({}, TOMORROW);
    const other = appointment({ id: 'other', practitioner: DR_B }, TOMORROW, '15:00');
    const { bridge, user } = await openDay({
      list: [mine, other],
      prepare: (b) =>
        (b.appointments.update = vi.fn(() =>
          ok<AppointmentSaveResult>({ status: 'confirm', overlaps: [other], closed: null }),
        )),
    });
    const [link] = await screen.findAllByRole('link', { name: NAME });
    drag(link!, { x: 150, y: 430 })();
    await user.click(await screen.findByRole('button', { name: 'Move' }));
    expect(await screen.findByTestId('booking-warning')).toHaveTextContent('15:00–15:30');
    await user.click(screen.getByRole('button', { name: 'Save anyway' }));
    expect(vi.mocked(bridge.appointments.update).mock.lastCall![3]).toEqual({ confirmed: true });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('move-confirmation')).toBeNull();
    expect(screen.queryByTestId('move-preview')).toBeNull();
    expect(bridge.appointments.update).toHaveBeenCalledTimes(2);
  });

  it('changes the duration from the lower edge', async () => {
    const { bridge, user } = await openDay({
      list: [appointment({}, TOMORROW)],
      prepare: saved,
    });
    const link = await screen.findByRole('link', { name: NAME });
    // Sideways as well: a longer appointment stays with its dentist.
    drag(link.querySelector('[data-resize]')!, { x: 150, y: 402 })();
    await user.click(await screen.findByRole('button', { name: 'Change the duration' }));
    expect(vi.mocked(bridge.appointments.update).mock.lastCall![2]).toMatchObject({
      practitionerId: DR_A.id,
      time: '14:00',
      durationMinutes: 60,
    });
  });

  it('reloads the calendar when someone else changed the appointment', async () => {
    const { bridge, user } = await openDay({
      list: [appointment({}, TOMORROW)],
      prepare: (b) => (b.appointments.update = vi.fn(() => fail('appointment_changed'))),
    });
    const loads = vi.mocked(bridge.appointments.list).mock.calls.length;
    drag(await screen.findByRole('link', { name: NAME }), { x: 50, y: 430 })();
    await user.click(await screen.findByRole('button', { name: 'Move' }));
    expect(await screen.findByTestId('toast-error')).toBeInTheDocument();
    expect(screen.queryByTestId('move-confirmation')).toBeNull();
    await waitFor(() => expect(bridge.appointments.list).toHaveBeenCalledTimes(loads + 1));
  });

  it('forgets a drag that is cancelled, brought back or dropped outside', async () => {
    await openDay({ list: [appointment({}, TOMORROW)] });
    const link = await screen.findByRole('link', { name: NAME });
    drag(link, { x: 150, y: 430 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('move-preview')).toBeNull();
    fireEvent.pointerUp(window, { ...pointer, clientX: 150, clientY: 430 });
    drag(link, { x: 52, y: 376 })();
    drag(link, { x: 900, y: 430 })();
    drag(link, { x: 150, y: 430 }, 'touch')(); // a finger scrolls
    expect(screen.queryByTestId('move-confirmation')).toBeNull();
  });

  it('still opens the appointment with a click', async () => {
    await openDay({ list: [appointment({}, TOMORROW)] });
    const link = await screen.findByRole('link', { name: NAME });
    drag(link, { x: 52, y: 371 })();
    await waitFor(() => expect(window.location.hash).toMatch(/appointments\/01900000/));
  });

  it('is not offered once the patient arrived, nor to an assistant', async () => {
    const arrived = appointment({ status: 'arrived' }, TOMORROW);
    await openDay({ list: [arrived] });
    const link = await screen.findByRole('link', { name: NAME });
    expect(link.querySelector('[data-resize]')).toBeNull();
    drag(link, { x: 150, y: 430 });
    expect(screen.queryByTestId('move-preview')).toBeNull();
    cleanup();
    vi.restoreAllMocks();
    await openDay({ role: 'assistant', list: [appointment({}, TOMORROW)] });
    drag(await screen.findByRole('link', { name: NAME }), { x: 150, y: 430 });
    expect(screen.queryByTestId('move-preview')).toBeNull();
  });

  it('never proposes an earlier day', async () => {
    // The week view of today: a column before today refuses the drop, unless today is Monday.
    const { user } = await openDay({ list: [appointment()] });
    await user.click(screen.getByRole('button', { name: 'Previous day' }));
    await user.click(screen.getByRole('radio', { name: 'Week' }));
    const link = await screen.findByRole('link', { name: NAME });
    const index = weekOf(TODAY).indexOf(TODAY);
    fireEvent.pointerDown(link, { ...pointer, clientX: index * 100 + 50, clientY: 370 });
    for (let day = 0; day < 7; day++) {
      fireEvent.pointerMove(window, { ...pointer, clientX: day * 100 + 50, clientY: 430 });
      expect(screen.queryByTestId('move-preview') === null).toBe(day < index);
    }
  });
});
