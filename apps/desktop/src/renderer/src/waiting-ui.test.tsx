// @vitest-environment jsdom
/** Waiting list (T3.17). Synthetic data only. */
import { clinicDateKey, createI18n, type Language } from '@dcm/i18n';
import { addDays, type Role } from '@dcm/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppointmentView } from '../../shared/appointments';
import type { DcmBridge } from '../../shared/ipc';
import type { PatientView } from '../../shared/patients';
import type { WaitingView } from '../../shared/waiting';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge, ok } from './test-bridge';

const TOMORROW = addDays(clinicDateKey(Date.now()), 1);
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
const ENTRY: WaitingView = {
  id: '01900000-0000-7000-8000-0000000000f1',
  patient: PATIENT,
  practitioner: DR_B,
  durationMinutes: 45,
  priority: 'urgent',
  days: ['mon', 'fri'],
  timeFrom: '14:00',
  timeTo: null,
  notes: null,
  since: '2026-12-01T09:00:00.000Z',
  nextAppointment: null,
  version: 3,
};
const APPOINTMENT: AppointmentView = {
  id: '01900000-0000-7000-8000-0000000000e1',
  patient: { ...PATIENT, id: '01900000-0000-7000-8000-0000000000b2', firstName: 'Ali' },
  practitioner: DR_B,
  type: null,
  startsAt: `${TOMORROW}T14:00:00.000Z`,
  endsAt: `${TOMORROW}T14:30:00.000Z`,
  status: 'cancelled',
  cancelReason: 'patient',
  notes: null,
  version: 2,
};
const NAME = 'Ben Exemple Zoé';

beforeEach(() => {
  document.documentElement.removeAttribute('dir');
});

async function open(
  path: string,
  options: {
    role?: Role;
    language?: Language;
    list?: WaitingView[];
    prepare?: (bridge: DcmBridge) => void;
  } = {},
) {
  const { role = 'receptionist', language = 'en', list = [ENTRY], prepare } = options;
  window.location.hash = `#${path}`;
  const view = activeView([role], { language, theme: 'light' });
  const bridge = installBridge(view);
  bridge.appointments.practitioners = vi.fn(() => ok([DR_A, DR_B]));
  bridge.appointments.get = vi.fn(() => ok(APPOINTMENT));
  bridge.patients.get = vi.fn(() => ok(PATIENT as PatientView));
  bridge.patients.search = vi.fn(() => ok({ patients: [PATIENT], hasMore: false }));
  bridge.waiting.list = vi.fn(() => ok(list));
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

const saved = () => ok({ status: 'saved' as const, appointment: APPOINTMENT });

describe('waiting list', () => {
  it('shows what each patient asked for, and is opened from the calendar', async () => {
    const next = { id: APPOINTMENT.id, startsAt: APPOINTMENT.startsAt };
    const { user } = await open('/appointments', { list: [{ ...ENTRY, nextAppointment: next }] });
    await user.click(await screen.findByRole('link', { name: 'Waiting list' }));
    const row = await within(await screen.findByTestId('waiting-list')).findByRole('listitem');
    expect(row).toHaveTextContent('45 minutes · Dr Beta · Monday or Friday · from 14:00');
    expect(row).toHaveTextContent('Urgent');
    expect(row).toHaveTextContent('98 000 111');
    expect(within(row).getByRole('link', { name: /already booked.*15:00/ })).toHaveAttribute(
      'href',
      `#/appointments/${APPOINTMENT.id}`,
    );
  });

  it('is read-only for an assistant', async () => {
    await open('/appointments/waiting', { role: 'assistant' });
    const list = await screen.findByTestId('waiting-list');
    await within(list).findByRole('listitem');
    expect(within(list).queryByRole('button')).not.toBeInTheDocument();
    expect(within(list).getAllByRole('link')).toHaveLength(1);
  });

  it('says when nobody waits', async () => {
    await open('/appointments/waiting', { list: [] });
    expect(await screen.findByText('Nobody is waiting.')).toBeInTheDocument();
  });

  it('never shows an empty list when it could not be read', async () => {
    await open('/appointments/waiting', {
      prepare: (b) => (b.waiting.list = vi.fn(() => fail('internal'))),
    });
    expect(await screen.findByText(/unexpected|went wrong|error/i)).toBeInTheDocument();
    expect(screen.queryByText('Nobody is waiting.')).not.toBeInTheDocument();
  });

  it('adds a patient with days and times', async () => {
    const { bridge, user } = await open('/appointments/waiting/new', {
      prepare: (b) => (b.waiting.add = vi.fn(() => ok(ENTRY))),
    });
    const form = await screen.findByRole('form', { name: 'Add to the waiting list' });
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(bridge.waiting.add).not.toHaveBeenCalled();
    expect(within(form).getByRole('searchbox')).toHaveFocus();
    await user.type(within(form).getByRole('searchbox'), 'exemple');
    await user.click(await within(form).findByRole('button', { name: /Ben Exemple/ }));
    await user.click(within(form).getByRole('checkbox', { name: 'Friday' }));
    await user.click(within(form).getByRole('checkbox', { name: 'Monday' }));
    await user.type(within(form).getByLabelText('Not before'), '14h');
    await user.type(within(form).getByLabelText('Finished by'), '14:15');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(within(form).getByText(/does not fit between/)).toBeInTheDocument();
    await user.clear(within(form).getByLabelText('Finished by'));
    await user.type(within(form).getByLabelText('Finished by'), '18');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(bridge.waiting.add).toHaveBeenCalledWith({
        patientId: PATIENT.id,
        practitionerId: null,
        durationMinutes: 30,
        priority: 'normal',
        days: ['mon', 'fri'],
        timeFrom: '14:00',
        timeTo: '18:00',
        notes: '',
      }),
    );
    expect(await screen.findByTestId('waiting-list')).toBeInTheDocument();
  });

  it('changes a request from the version that was read, and keeps the form when refused', async () => {
    const { bridge, user } = await open(`/appointments/waiting/${ENTRY.id}/edit`, {
      prepare: (b) => (b.waiting.update = vi.fn(() => fail('stale_version'))),
    });
    const form = await screen.findByRole('form', { name: 'Edit the request' });
    await user.selectOptions(within(form).getByLabelText('Priority'), 'Normal');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByRole('alert')).toBeInTheDocument();
    expect(bridge.waiting.update).toHaveBeenCalledWith(
      ENTRY.id,
      3,
      expect.objectContaining({ priority: 'normal', days: ['mon', 'fri'], timeTo: null }),
    );
    expect(within(form).getByLabelText('Priority')).toHaveValue('normal');
  });

  it('says so when the request was closed meanwhile', async () => {
    await open(`/appointments/waiting/${ENTRY.id}/edit`, { list: [] });
    expect(await screen.findByText(/it was taken off the waiting list/)).toBeInTheDocument();
  });

  it('asks before removing a patient', async () => {
    const { bridge, user } = await open('/appointments/waiting', {
      prepare: (b) => (b.waiting.remove = vi.fn(() => ok(null))),
    });
    await user.click(
      await screen.findByRole('button', { name: `Remove ${NAME} from the waiting list` }),
    );
    expect(bridge.waiting.remove).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(bridge.waiting.remove).toHaveBeenCalledWith(ENTRY.id, 3);
    expect(await screen.findByText('Patient taken off the waiting list.')).toBeInTheDocument();
  });

  it('books from the list with what was asked for, and takes the patient off', async () => {
    const { bridge, user } = await open('/appointments/waiting', {
      list: [{ ...ENTRY, nextAppointment: { id: 'x', startsAt: APPOINTMENT.startsAt } }],
      prepare: (b) => (b.waiting.book = vi.fn(saved)),
    });
    await user.click(await screen.findByRole('link', { name: `Give an appointment to ${NAME}` }));
    const form = await screen.findByRole('form', { name: 'New appointment' });
    expect(within(form).getByLabelText('Dentist')).toHaveValue(DR_B.id);
    expect(within(form).getByLabelText('Duration')).toHaveValue('45');
    expect(form).toHaveTextContent('Monday or Friday');
    expect(form).toHaveTextContent(/already booked: .*15:00\. Remember to cancel it/);
    await user.type(within(form).getByLabelText('Time'), '15:00');
    await user.click(within(form).getByRole('button', { name: 'Book appointment' }));
    expect(bridge.waiting.book).toHaveBeenCalledWith(
      ENTRY.id,
      expect.objectContaining({ time: '15:00', durationMinutes: 45 }),
      { confirmed: false },
    );
    expect(bridge.appointments.create).not.toHaveBeenCalled();
  });

  it('books without leaving the list when asked, and Cancel goes back to the list', async () => {
    const { bridge, user } = await open('/appointments/waiting', {
      prepare: (b) => (b.appointments.create = vi.fn(saved)),
    });
    await user.click(await screen.findByRole('link', { name: `Give an appointment to ${NAME}` }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await user.click(await screen.findByRole('link', { name: `Give an appointment to ${NAME}` }));
    await user.click(await screen.findByRole('checkbox', { name: /Take off the waiting list/ }));
    await user.type(screen.getByLabelText('Time'), '15:00');
    await user.click(screen.getByRole('button', { name: 'Book appointment' }));
    expect(bridge.appointments.create).toHaveBeenCalledOnce();
    expect(bridge.waiting.book).not.toHaveBeenCalled();
  });

  it('does not carry the choice to stay on the list over to the next patient', async () => {
    const { user } = await open('/appointments/waiting');
    await user.click(await screen.findByRole('link', { name: `Give an appointment to ${NAME}` }));
    await user.click(await screen.findByRole('checkbox', { name: /Take off the waiting list/ }));
    await user.click(screen.getByRole('button', { name: 'Change patient' }));
    await user.type(screen.getByRole('searchbox'), 'exemple');
    await user.click(await screen.findByRole('button', { name: /Ben Exemple/ }));
    expect(screen.getByRole('checkbox', { name: /Take off the waiting list/ })).toBeChecked();
  });

  it('proposes who the freed time of a cancelled appointment suits', async () => {
    const { bridge, user } = await open(`/appointments/${APPOINTMENT.id}`, {
      prepare: (b) => (b.waiting.match = vi.fn(() => ok([ENTRY]))),
    });
    await user.click(await screen.findByRole('button', { name: `Choose ${NAME}` }));
    const slot = { practitionerId: DR_B.id, date: TOMORROW, time: '15:00' };
    expect(bridge.waiting.match).toHaveBeenCalledWith(slot);
    const form = await screen.findByRole('form', { name: 'New appointment' });
    expect(within(form).getByTestId('chosen-patient')).toHaveTextContent(NAME);
    expect(within(form).getByLabelText('Date')).toHaveValue(TOMORROW);
    expect(within(form).getByLabelText('Time')).toHaveValue('15:00');
  });

  it('proposes nobody for an appointment that is kept, or to someone who cannot book', async () => {
    const { bridge } = await open(`/appointments/${APPOINTMENT.id}`, { role: 'assistant' });
    await screen.findByTestId('appointment');
    expect(bridge.waiting.match).not.toHaveBeenCalled();
  });

  it('proposes patients in the booking form until one is chosen', async () => {
    const { bridge, user } = await open('/appointments/new', {
      prepare: (b) => {
        b.waiting.match = vi.fn(() => ok([ENTRY]));
        b.waiting.book = vi.fn(saved);
      },
    });
    const form = await screen.findByRole('form', { name: 'New appointment' });
    await user.selectOptions(within(form).getByLabelText('Dentist'), 'Dr Alpha');
    expect(bridge.waiting.match).not.toHaveBeenCalled();
    await user.type(within(form).getByLabelText('Time'), '15:00');
    await user.click(await within(form).findByRole('button', { name: `Choose ${NAME}` }));
    expect(within(form).queryByTestId('waiting-matches')).not.toBeInTheDocument();
    // The dentist of the free time is kept, whoever the patient asked for.
    expect(within(form).getByLabelText('Dentist')).toHaveValue(DR_A.id);
    expect(within(form).getByLabelText('Duration')).toHaveValue('45');
    await user.click(within(form).getByRole('button', { name: 'Book appointment' }));
    expect(bridge.waiting.book).toHaveBeenCalledOnce();
  });

  it('reads in Arabic, right to left', async () => {
    await open('/appointments/waiting', { language: 'ar' });
    const row = within(await screen.findByTestId('waiting-list'));
    expect(await row.findByRole('listitem')).toHaveTextContent('ابتداء من 14:00');
    expect(document.documentElement).toHaveAttribute('dir', 'rtl');
  });
});
