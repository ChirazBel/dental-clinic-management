// @vitest-environment jsdom
import { createI18n } from '@dcm/i18n';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionView } from '../../shared/ipc';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, installBridge, ok, STATUS } from './test-bridge';

beforeEach(() => {
  window.location.hash = '#/';
  document.documentElement.removeAttribute('dir');
  document.documentElement.classList.remove('dark');
});

async function renderApp(
  view: SessionView,
  customize?: (bridge: ReturnType<typeof installBridge>) => void,
) {
  const bridge = installBridge(view);
  customize?.(bridge);
  const prefs = view.user?.preferences ?? view.workstation;
  const i18n = await createI18n(prefs.language);
  const result = render(
    <SessionProvider initial={view}>
      <PreferencesProvider i18n={i18n}>
        <App />
      </PreferencesProvider>
    </SessionProvider>,
  );
  return { bridge, ...result };
}

const owner = () => activeView(['administrator', 'dentist']);

describe('application shell', () => {
  it('starts in French, left-to-right, and shows the system status', async () => {
    await renderApp(owner());
    expect(document.documentElement.lang).toBe('fr');
    expect(document.documentElement.dir).toBe('ltr');
    const nav = screen.getByRole('navigation', { name: 'Navigation principale' });
    expect(within(nav).getByRole('link', { name: /Patients/ })).toBeInTheDocument();
    expect(await screen.findByTestId('device-id')).toHaveTextContent(STATUS.deviceId);
    expect(screen.getByText('Opérationnelle')).toBeInTheDocument();
    expect(screen.getByTestId('current-user')).toHaveTextContent('Utilisateur Test');
  });

  it('switches to Arabic right-to-left and saves it as the user’s preference', async () => {
    const user = userEvent.setup();
    const { bridge } = await renderApp(owner());
    await user.click(screen.getByRole('radio', { name: 'العربية' }));
    await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
    expect(document.documentElement.lang).toBe('ar');
    expect(screen.getByRole('navigation', { name: 'القائمة الرئيسية' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('لوحة القيادة');
    expect(bridge.session.setPreferences).toHaveBeenCalledWith({ language: 'ar' });
    expect(bridge.preferences.set).not.toHaveBeenCalled();
  });

  it('applies the logged-in user’s own language', async () => {
    await renderApp(activeView(['dentist'], { language: 'en', theme: 'light' }));
    expect(document.documentElement.lang).toBe('en');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Dashboard');
  });

  it('toggles the dark theme', async () => {
    const user = userEvent.setup();
    const { bridge } = await renderApp(activeView(['dentist'], { language: 'en', theme: 'light' }));
    await user.click(screen.getByRole('button', { name: 'Change theme' }));
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
    expect(bridge.session.setPreferences).toHaveBeenCalledWith({ theme: 'dark' });
  });

  it('marks unbuilt modules as planned, with no data entry controls', async () => {
    const user = userEvent.setup();
    await renderApp(activeView(['dentist'], { language: 'en', theme: 'light' }));
    await user.click(screen.getByRole('link', { name: /Prescriptions/ }));
    expect(await screen.findByText('This module is not available yet')).toBeInTheDocument();
    expect(screen.getByText(/phase 8/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('reports a failed status load and lets the user retry', async () => {
    await renderApp(activeView(['dentist'], { language: 'en', theme: 'light' }), (bridge) => {
      bridge.system.status = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, error: { code: 'internal' } })
        .mockResolvedValueOnce({ ok: true, value: STATUS });
    });
    const user = userEvent.setup();
    expect(await screen.findByText('Could not read the system status.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('system-status')).toBeInTheDocument();
  });
});

describe('roles in the interface (display only; enforced in the main process)', () => {
  it('hides administration from the receptionist and asks them to alert an administrator', async () => {
    await renderApp(activeView(['receptionist'], { language: 'en', theme: 'light' }));
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(within(nav).queryByRole('link', { name: /Administration/ })).not.toBeInTheDocument();
    const backup = await screen.findByTestId('backup-indicator');
    expect(backup).toHaveAttribute('data-state', 'critical');
    expect(within(backup).getByText(/No backup folder is configured/)).toBeInTheDocument();
    expect(within(backup).getByText('Tell the clinic administrator.')).toBeInTheDocument();
    expect(within(backup).queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows the administrator the backup action, leading to the backups page', async () => {
    const user = userEvent.setup();
    await renderApp(activeView(['administrator'], { language: 'en', theme: 'light' }));
    expect(await screen.findByTestId('recovery-indicator')).toHaveAttribute('data-state', 'ok');
    await user.click(screen.getByRole('link', { name: 'Configure backups' }));
    expect(await screen.findByText('Backup folders')).toBeInTheDocument();
    expect(await screen.findByTestId('no-destination')).toBeInTheDocument();
    expect(screen.queryByText('This module is not available yet')).not.toBeInTheDocument();
  });

  it('redirects a route the user may not open to the dashboard', async () => {
    window.location.hash = '#/administration';
    await renderApp(activeView(['assistant'], { language: 'en', theme: 'light' }));
    await waitFor(() => expect(window.location.hash).toBe('#/'));
  });
});

describe('session screens', () => {
  const anonymous: SessionView = {
    status: 'anonymous',
    setupStep: 'complete',
    user: null,
    workstation: { language: 'fr', theme: 'system' },
  };

  it('shows the login screen with the same message for every failure, then logs in', async () => {
    const user = userEvent.setup();
    const { bridge } = await renderApp(anonymous);
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    bridge.session.login = vi.fn(() =>
      ok({ ok: false as const, code: 'invalid_credentials' as const }),
    );
    await user.type(screen.getByLabelText('Identifiant'), 'test.user');
    await user.type(screen.getByLabelText('Mot de passe'), 'mauvais-mot-de-passe');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Identifiant ou mot de passe incorrect.',
    );
    expect(screen.getByLabelText('Mot de passe')).toHaveValue('');

    bridge.session.login = vi.fn(() => ok({ ok: true as const, mustChangePassword: false }));
    bridge.session.state = vi.fn(() => ok(owner()));
    await user.type(screen.getByLabelText('Mot de passe'), 'corail-velo-lampe-29');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(
      await screen.findByRole('navigation', { name: 'Navigation principale' }),
    ).toBeInTheDocument();
  });

  it('works in Arabic right-to-left on the login screen', async () => {
    await renderApp({ ...anonymous, workstation: { language: 'ar', theme: 'system' } });
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('تسجيل الدخول');
    expect(screen.getByLabelText('اسم المستخدم')).toHaveAttribute('dir', 'ltr');
  });

  it('locks without rendering anything of the previous screen', async () => {
    const view = owner();
    const { bridge } = await renderApp(view);
    expect(await screen.findByTestId('device-id')).toBeInTheDocument();
    bridge.session.state = vi.fn(() =>
      ok({ ...view, status: 'locked' as const, user: { ...view.user!, permissions: [] } }),
    );
    bridge.emitChanged();
    expect(await screen.findByRole('heading', { name: 'Session verrouillée' })).toBeInTheDocument();
    expect(screen.queryByTestId('device-id')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('forces a password change after an administrator reset', async () => {
    const view = owner();
    await renderApp({ ...view, user: { ...view.user!, mustChangePassword: true } });
    expect(
      screen.getByRole('heading', { name: 'Choisissez votre mot de passe' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });
});
