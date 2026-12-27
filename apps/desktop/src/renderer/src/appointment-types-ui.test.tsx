// @vitest-environment jsdom
/** Appointment types in the administration page (T3.13). Synthetic data only. */
import { createI18n } from '@dcm/i18n';
import type { Role } from '@dcm/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AppointmentTypeView } from '../../shared/appointment-types';
import type { DcmBridge } from '../../shared/ipc';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge, ok } from './test-bridge';

const CHECKUP: AppointmentTypeView = {
  id: '01900000-0000-7000-8000-0000000000f1',
  name: 'Contrôle',
  durationMinutes: 75,
  colour: 'teal',
  version: 3,
};

async function open(prepare: (bridge: DcmBridge) => void, role: Role = 'administrator') {
  window.location.hash = '#/administration';
  const view = activeView([role], { language: 'en', theme: 'light' });
  const bridge = installBridge(view);
  prepare(bridge);
  const i18n = await createI18n('en');
  render(
    <SessionProvider initial={view}>
      <PreferencesProvider i18n={i18n}>
        <App />
      </PreferencesProvider>
    </SessionProvider>,
  );
  return { bridge, user: userEvent.setup() };
}
const section = () => screen.findByTestId('appointment-types');

describe('appointment types', () => {
  it('adds a type, after asking for its name', async () => {
    const { bridge, user } = await open((b) => {
      b.appointmentTypes.add = vi.fn(() => ok(null));
    });
    expect(await within(await section()).findByText(/No types/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add a type' }));
    const form = screen.getByRole('form', { name: 'Add a type' });
    const name = within(form).getByLabelText('Name');
    expect(name).toHaveFocus();
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(name).toBeInvalid();
    expect(bridge.appointmentTypes.add).not.toHaveBeenCalled();
    await user.type(name, 'Urgence');
    await user.selectOptions(within(form).getByLabelText('Usual duration'), '20 minutes');
    await user.click(within(form).getByRole('radio', { name: 'Red' }));
    bridge.appointmentTypes.list = vi.fn(() => ok([CHECKUP]));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(bridge.appointmentTypes.add).toHaveBeenCalledWith({
      name: 'Urgence',
      durationMinutes: 20,
      colour: 'red',
    });
    expect(await screen.findByText('Appointment type saved.')).toBeInTheDocument();
    expect(await screen.findByText('75 minutes · Teal')).toBeInTheDocument();
    expect(form).not.toBeInTheDocument();
  });

  it('changes a type, and keeps the form open when the change is refused', async () => {
    const { bridge, user } = await open((b) => {
      b.appointmentTypes.list = vi.fn(() => ok([CHECKUP]));
      b.appointmentTypes.update = vi.fn(() => fail('appointment_type_exists'));
    });
    await user.click(await screen.findByRole('button', { name: 'Edit the type: Contrôle' }));
    const form = screen.getByRole('form', { name: 'Edit the type: Contrôle' });
    expect(within(form).getByLabelText('Usual duration')).toHaveValue('75');
    expect(within(form).getByRole('radio', { name: 'Teal' })).toBeChecked();
    // Nothing else can be changed meanwhile.
    expect(screen.getByRole('button', { name: 'Remove the type: Contrôle' })).toBeDisabled();
    await user.type(within(form).getByLabelText('Name'), ' annuel');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(bridge.appointmentTypes.update).toHaveBeenCalledWith(CHECKUP.id, 3, {
      name: 'Contrôle annuel',
      durationMinutes: 75,
      colour: 'teal',
    });
    expect(await within(form).findByRole('alert')).toHaveTextContent('already has this name');
    const loads = vi.mocked(bridge.appointmentTypes.list).mock.calls.length;
    await user.click(within(form).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(bridge.appointmentTypes.list).toHaveBeenCalledTimes(loads + 1));
  });

  it('removes a type, or says why not', async () => {
    const { bridge, user } = await open((b) => {
      b.appointmentTypes.list = vi.fn(() => ok([CHECKUP]));
      b.appointmentTypes.remove = vi
        .fn()
        .mockImplementationOnce(() => fail('appointment_type_not_found'))
        .mockImplementation(() => ok(null));
    });
    const button = await screen.findByRole('button', { name: 'Remove the type: Contrôle' });
    await user.click(button);
    expect(await within(await section()).findByRole('alert')).toHaveTextContent('already been');
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(bridge.appointmentTypes.remove).toHaveBeenLastCalledWith(CHECKUP.id, 3);
    expect(await screen.findByText(/^Type removed\./)).toBeInTheDocument();
    expect(within(await section()).queryByRole('alert')).not.toBeInTheDocument();
  });
});
