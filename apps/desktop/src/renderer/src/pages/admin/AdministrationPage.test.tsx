// @vitest-environment jsdom
import { createI18n } from '@dcm/i18n';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoleOptionView, UserView } from '../../../../shared/ipc';
import { App } from '../../App';
import { PreferencesProvider } from '../../lib/preferences';
import { SessionProvider } from '../../lib/session';
import { activeView, fail, installBridge, ok } from '../../test-bridge';

const ME = '01900000-0000-7000-8000-0000000000aa';
const OTHER = '01900000-0000-7000-8000-0000000000bb';
const USERS: UserView[] = [
  {
    id: ME,
    username: 'test.user',
    displayName: 'Utilisateur Test',
    status: 'active',
    roles: ['administrator'],
    mustChangePassword: false,
    lockedUntil: null,
  },
  {
    id: OTHER,
    username: 'assist.test',
    displayName: 'Assistant Test',
    status: 'active',
    roles: ['assistant'],
    mustChangePassword: true,
    lockedUntil: null,
  },
];
const OPTIONS: RoleOptionView[] = [
  { role: 'assistant', permission: 'clinical.history.write', enabled: false },
  { role: 'assistant', permission: 'clinical.chart.write', enabled: true },
  { role: 'assistant', permission: 'clinical.notes.write', enabled: false },
];

beforeEach(() => {
  window.location.hash = '#/administration';
});

async function renderAdmin() {
  const view = activeView(['administrator'], { language: 'en', theme: 'light' });
  const bridge = installBridge(view);
  bridge.users.list = vi.fn(() => ok(USERS));
  bridge.roleOptions.list = vi.fn(() => ok(OPTIONS));
  const i18n = await createI18n('en');
  render(
    <SessionProvider initial={view}>
      <PreferencesProvider i18n={i18n}>
        <App />
      </PreferencesProvider>
    </SessionProvider>,
  );
  return bridge;
}

describe('administration', () => {
  it('lists users without offering self-disable or self-reset', async () => {
    await renderAdmin();
    const me = await screen.findByTestId('user-test.user');
    expect(within(me).queryByRole('button', { name: 'Disable' })).not.toBeInTheDocument();
    expect(within(me).queryByRole('button', { name: 'Reset password' })).not.toBeInTheDocument();
    const other = screen.getByTestId('user-assist.test');
    expect(within(other).getByText('Temporary password')).toBeInTheDocument();
    expect(within(other).getByRole('button', { name: 'Disable' })).toBeInTheDocument();
  });

  it('asks for the password when a role change needs re-authentication, then retries', async () => {
    const user = userEvent.setup();
    const bridge = await renderAdmin();
    bridge.users.setRoles = vi
      .fn()
      .mockImplementationOnce(() => fail('reauth_required'))
      .mockImplementationOnce(() => ok(null));
    bridge.session.reauth = vi
      .fn()
      .mockImplementationOnce(() => ok({ ok: false, code: 'invalid_credentials' }))
      .mockImplementationOnce(() => ok({ ok: true }));

    const row = await screen.findByTestId('user-assist.test');
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    await user.click(within(row).getByLabelText(/Receptionist/));
    await user.click(within(row).getByRole('button', { name: 'Save' }));

    const dialog = await screen.findByRole('dialog', { name: 'Confirm your identity' });
    await user.type(within(dialog).getByLabelText('Password'), 'wrong-password');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Incorrect username or password.',
    );
    await user.type(within(dialog).getByLabelText('Password'), 'corail-velo-lampe-29');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    await vi.waitFor(() => expect(bridge.users.setRoles).toHaveBeenCalledTimes(2));
    expect(bridge.users.setRoles).toHaveBeenLastCalledWith(OTHER, ['assistant', 'receptionist']);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the assistant options from the allow-list only', async () => {
    await renderAdmin();
    expect(
      await screen.findByLabelText('Update the dental chart and record treatments done'),
    ).toBeChecked();
    expect(screen.getByLabelText('Write examinations and clinical notes')).not.toBeChecked();
    expect(screen.getByText(/never has access to financial reports/)).toBeInTheDocument();
  });
});
