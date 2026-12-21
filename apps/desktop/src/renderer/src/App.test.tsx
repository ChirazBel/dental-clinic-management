// @vitest-environment jsdom
import { createI18n } from '@dcm/i18n';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DcmBridge, SystemStatus, UiPreferences } from '../../shared/ipc';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';

const status: SystemStatus = {
  appVersion: '0.1.0',
  database: { ok: true, schemaVersion: '0001_foundation', keyProtection: 'os' },
  deviceId: '01900000-0000-7000-8000-000000000001',
  sync: { configured: false, pendingOutbox: 0 },
};

let setPreferences: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.location.hash = '#/';
  document.documentElement.removeAttribute('dir');
  document.documentElement.classList.remove('dark');
  setPreferences = vi.fn((patch: Partial<UiPreferences>) =>
    Promise.resolve({
      ok: true as const,
      value: { language: 'fr', theme: 'system', ...patch } as UiPreferences,
    }),
  );
  const bridge: DcmBridge = {
    system: { status: () => Promise.resolve({ ok: true, value: status }) },
    preferences: {
      get: () => Promise.resolve({ ok: true, value: { language: 'fr', theme: 'system' } }),
      set: setPreferences as DcmBridge['preferences']['set'],
    },
  };
  window.dcm = bridge;
});

async function renderApp(initial: UiPreferences = { language: 'fr', theme: 'system' }) {
  const i18n = await createI18n(initial.language);
  return render(
    <PreferencesProvider initial={initial} i18n={i18n}>
      <App />
    </PreferencesProvider>,
  );
}

describe('application shell', () => {
  it('starts in French, left-to-right, and shows the system status', async () => {
    await renderApp();
    expect(document.documentElement.lang).toBe('fr');
    expect(document.documentElement.dir).toBe('ltr');
    const nav = screen.getByRole('navigation', { name: 'Navigation principale' });
    expect(within(nav).getByRole('link', { name: /Patients/ })).toBeInTheDocument();
    expect(await screen.findByTestId('device-id')).toHaveTextContent(status.deviceId);
    expect(screen.getByText('Opérationnelle')).toBeInTheDocument();
  });

  it('switches to Arabic right-to-left without reloading, and persists the choice', async () => {
    const user = userEvent.setup();
    await renderApp();
    // Header quick switch (the Settings page offers the same control).
    await user.click(screen.getByRole('radio', { name: 'العربية' }));
    await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
    expect(document.documentElement.lang).toBe('ar');
    expect(screen.getByRole('navigation', { name: 'القائمة الرئيسية' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('لوحة القيادة');
    expect(setPreferences).toHaveBeenCalledWith({ language: 'ar' });
  });

  it('switches to English', async () => {
    const user = userEvent.setup();
    await renderApp({ language: 'ar', theme: 'system' });
    expect(document.documentElement.dir).toBe('rtl');
    await user.click(screen.getByRole('radio', { name: 'English' }));
    await waitFor(() => expect(document.documentElement.dir).toBe('ltr'));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Dashboard');
  });

  it('toggles the dark theme', async () => {
    const user = userEvent.setup();
    await renderApp({ language: 'en', theme: 'light' });
    await user.click(screen.getByRole('button', { name: 'Change theme' }));
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
    expect(setPreferences).toHaveBeenCalledWith({ theme: 'dark' });
  });

  it('marks unbuilt modules as planned, with no data entry controls', async () => {
    const user = userEvent.setup();
    await renderApp({ language: 'en', theme: 'light' });
    await user.click(screen.getByRole('link', { name: /Patients/ }));
    expect(await screen.findByText('This module is not available yet')).toBeInTheDocument();
    expect(screen.getByText(/phase 3/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('reports a failed status load and lets the user retry', async () => {
    window.dcm.system.status = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: { code: 'internal' } })
      .mockResolvedValueOnce({ ok: true, value: status });
    const user = userEvent.setup();
    await renderApp({ language: 'en', theme: 'light' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not read the system status.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('system-status')).toBeInTheDocument();
  });
});
