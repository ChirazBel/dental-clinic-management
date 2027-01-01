// @vitest-environment jsdom
/** The notation of teeth in the settings of a user (T4.8). Synthetic data only. */
import { createI18n } from '@dcm/i18n';
import type { Role } from '@dcm/shared';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge } from './test-bridge';

async function open(role: Role) {
  window.location.hash = '#/settings';
  const view = activeView([role], { language: 'en', theme: 'light' });
  const bridge = installBridge(view);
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

describe('the notation of teeth', () => {
  it('is chosen with an example, and saved for the user', async () => {
    const { bridge, user } = await open('dentist');
    const notations = within(await screen.findByRole('radiogroup', { name: 'Tooth numbering' }));
    expect(notations.getByRole('radio', { name: 'FDI' })).toBeChecked();
    expect(screen.getByText('Example: tooth 16, upper right first molar.')).toBeInTheDocument();
    await user.click(notations.getByRole('radio', { name: 'Palmer' }));
    expect(
      await screen.findByText('Example: tooth UR6, upper right first molar.'),
    ).toBeInTheDocument();
    expect(bridge.session.setPreferences).toHaveBeenCalledExactlyOnceWith({
      toothNotation: 'palmer',
    });
    expect(bridge.preferences.set).not.toHaveBeenCalled();
  });

  it('says when it could not be saved', async () => {
    const { bridge, user } = await open('assistant');
    bridge.session.setPreferences = vi.fn(() => fail('internal'));
    await user.click(await screen.findByRole('radio', { name: 'Universal (American)' }));
    expect(await screen.findByText('Could not save preferences.')).toBeInTheDocument();
  });

  it('is not offered to those who see no teeth', async () => {
    await open('receptionist');
    await screen.findByRole('radiogroup', { name: 'Interface language' });
    expect(screen.queryByRole('radiogroup', { name: 'Tooth numbering' })).toBeNull();
  });
});
