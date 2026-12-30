// @vitest-environment jsdom
/** Reminder list (T3.9). Synthetic data only. */
import { clinicDateKey, createI18n, type Language } from '@dcm/i18n';
import { addDays, type Role } from '@dcm/shared';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppointmentView } from '../../shared/appointments';
import type { DcmBridge } from '../../shared/ipc';
import type { ReminderView } from '../../shared/reminders';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge, ok } from './test-bridge';

const TOMORROW = addDays(clinicDateKey(Date.now()), 1);
const LATER = addDays(TOMORROW, 3);
const DR = { id: '01900000-0000-7000-8000-0000000000a1', displayName: 'Dr Alpha' };
const appointment = (n: number, part: Partial<AppointmentView> = {}): AppointmentView => ({
  id: `01900000-0000-7000-8000-0000000000e${n}`,
  patient: {
    id: `01900000-0000-7000-8000-0000000000b${n}`,
    fileNumber: `A-0000${n}`,
    lastName: 'Exemple',
    firstName: `Patient${n}`,
    lastNameAr: null,
    firstNameAr: null,
    birthDate: null,
    phonePrimary: `98 000 00${n}`,
  },
  practitioner: DR,
  type: null,
  startsAt: `${TOMORROW}T0${n + 6}:00:00.000Z`,
  endsAt: `${TOMORROW}T0${n + 6}:30:00.000Z`,
  status: 'scheduled',
  cancelReason: null,
  notes: null,
  version: 4,
  ...part,
});
const reminder = (n: number, part: Partial<ReminderView> = {}): ReminderView => ({
  appointment: appointment(n),
  phoneSecondary: null,
  guardian: null,
  calls: [],
  ...part,
});
const CONFIRMED = reminder(3, { appointment: appointment(3, { status: 'confirmed' }) });

beforeEach(() => {
  document.documentElement.removeAttribute('dir');
});

async function open(
  reminders: ReminderView[],
  options: {
    role?: Role;
    language?: Language;
    path?: string;
    prepare?: (bridge: DcmBridge) => void;
  } = {},
) {
  const { role = 'receptionist', language = 'en', path = '/appointments/reminders' } = options;
  window.location.hash = `#${path}`;
  const view = activeView([role], { language, theme: 'light' });
  const bridge = installBridge(view);
  bridge.appointments.practitioners = vi.fn(() => ok([DR]));
  bridge.reminders.list = vi.fn((date) => ok({ date: date ?? TOMORROW, reminders }));
  options.prepare?.(bridge);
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

/** Without the notices and confirmations around it. */
const panel = () => within(screen.getByTestId('reminders'));

const result = (n: number) =>
  within(screen.getByRole('group', { name: `Result of the call: Exemple Patient${n}` }));

describe('reminder list', () => {
  it('is opened from the calendar and separates who is still to call', async () => {
    const { bridge, user } = await open([reminder(1), reminder(2), CONFIRMED], {
      path: '/appointments',
    });
    await user.click(await screen.findByRole('link', { name: 'Reminders' }));
    expect(await screen.findByText('2 patients to call')).toBeInTheDocument();
    expect(bridge.reminders.list).toHaveBeenCalledWith(null);
    const toCall = within(screen.getByRole('region', { name: 'To call' }));
    expect(toCall.getAllByRole('listitem')).toHaveLength(2);
    expect(toCall.getAllByRole('listitem')[0]).toHaveTextContent('08:00–08:30');
    const confirmed = within(screen.getByRole('region', { name: 'Confirmed' }));
    expect(confirmed.getByRole('listitem')).toHaveTextContent('Exemple Patient3');
    expect(confirmed.queryByRole('button')).not.toBeInTheDocument();
  });

  it('puts the person responsible before the patient, and says when there is no number', async () => {
    const none = appointment(2);
    await open([
      reminder(1, {
        guardian: { name: 'Parent Exemple', phone: '98 111 111' },
        phoneSecondary: '98 222 222',
      }),
      reminder(2, { appointment: { ...none, patient: { ...none.patient, phonePrimary: null } } }),
    ]);
    const [child, unreachable] = await within(await screen.findByTestId('reminders')).findAllByRole(
      'listitem',
    );
    expect(child).toHaveTextContent(/Parent Exemple 98 111 111.*98 000 001.*98 222 222/);
    expect(
      within(unreachable!).getByRole('link', { name: 'No phone number recorded' }),
    ).toHaveAttribute('href', `#/patients/${none.patient.id}`);
  });

  it('confirms the appointment, then reads the list again', async () => {
    const { bridge, user } = await open([reminder(1)], {
      prepare: (b) => {
        b.appointments.setStatus = vi.fn(() =>
          ok({ status: 'saved' as const, appointment: appointment(1, { status: 'confirmed' }) }),
        );
      },
    });
    await screen.findByText('1 patient to call');
    await user.click(result(1).getByRole('button', { name: 'Patient is coming' }));
    expect(bridge.appointments.setStatus).toHaveBeenCalledWith(
      appointment(1).id,
      4,
      { status: 'confirmed' },
      { confirmed: false },
    );
    await waitFor(() => expect(bridge.reminders.list).toHaveBeenCalledTimes(2));
  });

  it('records that nobody answered and shows the earlier calls', async () => {
    const { bridge, user } = await open(
      [
        reminder(1, {
          calls: [
            { outcome: 'no_answer', at: '2026-12-20T14:05:00.000Z' },
            { outcome: 'message_left', at: '2026-12-20T09:00:00.000Z' },
          ],
        }),
      ],
      { prepare: (b) => (b.reminders.recordCall = vi.fn(() => ok(null))) },
    );
    expect(await screen.findByTestId('last-call')).toHaveTextContent(
      /No answer on .*2026 at 15:05\. 2 calls in all\./,
    );
    await user.click(result(1).getByRole('button', { name: 'No answer' }));
    expect(bridge.reminders.recordCall).toHaveBeenCalledWith(appointment(1).id, 4, 'no_answer');
    expect(await screen.findByText('Call recorded.')).toBeInTheDocument();
    await waitFor(() => expect(bridge.reminders.list).toHaveBeenCalledTimes(2));
  });

  it('says why a call was refused and shows the appointment as it is now', async () => {
    const { bridge, user } = await open([reminder(1)], {
      prepare: (b) => (b.reminders.recordCall = vi.fn(() => fail('appointment_changed'))),
    });
    await screen.findByText('1 patient to call');
    await user.click(result(1).getByRole('button', { name: 'Message left' }));
    expect(await panel().findByRole('alert')).toHaveTextContent(/changed in the meantime/);
    await waitFor(() => expect(bridge.reminders.list).toHaveBeenCalledTimes(2));
  });

  it('never shows the patients of one day under another', async () => {
    const { bridge } = await open([reminder(1)]);
    await screen.findByText('1 patient to call');
    bridge.reminders.list = vi.fn(() => new Promise<never>(() => undefined));
    fireEvent.change(screen.getByLabelText('Appointments on'), { target: { value: LATER } });
    expect(await panel().findByRole('status')).toHaveTextContent('Loading');
    expect(panel().queryByRole('listitem')).not.toBeInTheDocument();
    await waitFor(() => expect(bridge.reminders.list).toHaveBeenCalledWith(LATER));
  });

  it('comes back from an appointment to the day that was open', async () => {
    const { bridge, user } = await open([reminder(1)], {
      prepare: (b) => (b.appointments.get = vi.fn(() => ok(appointment(1)))),
    });
    await screen.findByText('1 patient to call');
    fireEvent.change(screen.getByLabelText('Appointments on'), { target: { value: LATER } });
    await user.click(await screen.findByRole('link', { name: 'Exemple Patient1' }));
    await user.click(await screen.findByRole('link', { name: 'Back to reminders' }));
    expect(await screen.findByLabelText('Appointments on')).toHaveValue(LATER);
    expect(bridge.reminders.list).toHaveBeenLastCalledWith(LATER);
  });

  it('is read-only for an assistant', async () => {
    await open([reminder(1)], { role: 'assistant' });
    const list = within(await screen.findByTestId('reminders'));
    await list.findByRole('listitem');
    expect(list.queryByRole('button')).not.toBeInTheDocument();
  });

  it('tells an empty day from a list that could not be read', async () => {
    await open([], { prepare: (b) => (b.reminders.list = vi.fn(() => fail('internal'))) });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('No appointment to remind that day.')).not.toBeInTheDocument();
  });

  it('says when nobody is left to call', async () => {
    await open([CONFIRMED]);
    expect(await screen.findByText('Every patient has confirmed.')).toBeInTheDocument();
  });

  it('is in Arabic from right to left', async () => {
    await open([reminder(1)], { language: 'ar' });
    expect(await screen.findByText('مريض واحد للاتصال به')).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute('dir', 'rtl');
  });
});
