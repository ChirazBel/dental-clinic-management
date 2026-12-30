// @vitest-environment jsdom
/** Appointments and visits on the patient file (T3.8). Synthetic data only. */
import { createI18n } from '@dcm/i18n';
import type { Role } from '@dcm/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AppointmentView, PatientVisits } from '../../shared/appointments';
import { PatientInputSchema, type PatientView } from '../../shared/patients';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge, ok } from './test-bridge';

const ID = '01900000-0000-7000-8000-0000000000b1';
const PATIENT: PatientView = {
  ...PatientInputSchema.parse({ lastName: 'Ben Exemple', firstName: 'Zoé' }),
  id: ID,
  fileNumber: 'A-00001',
  version: 1,
  createdAt: '2026-12-21T09:00:00.000Z',
  updatedAt: '2026-12-21T09:00:00.000Z',
  mergedFiles: [],
};

const visit = (day: string, over: Partial<AppointmentView> = {}): AppointmentView => ({
  id: `visit-${day}`,
  patient: {
    id: ID,
    fileNumber: 'A-00001',
    lastName: 'Ben Exemple',
    firstName: 'Zoé',
    lastNameAr: null,
    firstNameAr: null,
    birthDate: null,
    phonePrimary: null,
  },
  practitioner: { id: '01900000-0000-7000-8000-0000000000a1', displayName: 'Dr Alpha' },
  type: null,
  startsAt: `${day}T13:00:00.000Z`,
  endsAt: `${day}T13:30:00.000Z`,
  status: 'completed',
  cancelReason: null,
  notes: null,
  version: 1,
  ...over,
});

async function open(visits: PatientVisits | 'error', role: Role = 'receptionist') {
  window.location.hash = `#/patients/${ID}`;
  const view = activeView([role], { language: 'en', theme: 'light' });
  const bridge = installBridge(view);
  bridge.patients.get = vi.fn(() => ok(PATIENT));
  bridge.appointments.ofPatient = vi.fn(() => (visits === 'error' ? fail('internal') : ok(visits)));
  const i18n = await createI18n('en');
  render(
    <SessionProvider initial={view}>
      <PreferencesProvider i18n={i18n}>
        <App />
      </PreferencesProvider>
    </SessionProvider>,
  );
  return { bridge, user: userEvent.setup(), card: await screen.findByTestId('visits') };
}

describe('visits on the patient file', () => {
  it('shows what is expected, the history, the last visit and missed appointments', async () => {
    const { bridge, card } = await open({
      upcoming: [
        visit('2027-02-01', {
          status: 'confirmed',
          type: { id: 't', name: 'Contrôle', colour: 'green' },
        }),
      ],
      history: [
        visit('2027-01-10', { status: 'cancelled', cancelReason: 'patient' }),
        visit('2026-12-10', { status: 'no_show' }),
        visit('2026-11-10'),
        visit('2026-10-10'),
      ],
    });
    const upcoming = within(await within(card).findByRole('region', { name: 'Upcoming' }));
    expect(bridge.appointments.ofPatient).toHaveBeenCalledWith(ID);
    expect(upcoming.getByRole('listitem')).toHaveTextContent(/14:00–14:30.*Dr Alpha.*Contrôle/);
    expect(upcoming.getByRole('link')).toHaveAttribute('href', '#/appointments/visit-2027-02-01');
    const items = within(within(card).getByRole('region', { name: 'History' })).getAllByRole(
      'listitem',
    );
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveTextContent(/Requested by the patient.*Cancelled/);
    expect(items[1]).toHaveTextContent('No-show');
    expect(card).toHaveTextContent(/Last visit: .*10 November 2026/);
    expect(card).toHaveTextContent('1 missed appointment.');
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows the older ones only when asked', async () => {
    const history = Array.from({ length: 13 }, (_, i) => visit(`2026-11-${28 - i}`));
    const { card, user } = await open({ upcoming: [], history });
    await waitFor(() => expect(within(card).getAllByRole('listitem')).toHaveLength(10));
    await user.click(within(card).getByRole('button', { name: 'Show 3 older appointments' }));
    expect(within(card).getAllByRole('listitem')).toHaveLength(13);
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
  });

  it('tells "no appointment" from "could not be loaded"', async () => {
    const { card } = await open({ upcoming: [], history: [] });
    expect(await within(card).findByText('No appointment for this patient.')).toBeVisible();
  });

  it('never shows a failure as an empty history', async () => {
    const { card } = await open('error', 'dentist');
    expect(await within(card).findByRole('alert')).toBeVisible();
    expect(card).not.toHaveTextContent('No appointment');
  });
});
