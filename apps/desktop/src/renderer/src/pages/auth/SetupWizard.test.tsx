// @vitest-environment jsdom
import { createI18n } from '@dcm/i18n';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { SessionView } from '../../../../shared/ipc';
import { App } from '../../App';
import { PreferencesProvider } from '../../lib/preferences';
import { SessionProvider } from '../../lib/session';
import { activeView, fail, installBridge, ok } from '../../test-bridge';

const SETUP: SessionView = {
  status: 'setup',
  setupStep: 'profile',
  user: null,
  workstation: { language: 'fr', theme: 'system' },
};

// Synthetic code in the real format; never a real secret.
const CODE = 'AAAAA0-BBBBB1-CCCCC2-DDDDD3-EEEEE4';

async function renderSetup(view: SessionView = SETUP) {
  const bridge = installBridge(view);
  const i18n = await createI18n(view.workstation.language);
  render(
    <SessionProvider initial={view}>
      <PreferencesProvider i18n={i18n}>
        <App />
      </PreferencesProvider>
    </SessionProvider>,
  );
  return bridge;
}

describe('first-run setup wizard', () => {
  it('runs language → clinic → administrator → recovery code → done', async () => {
    const user = userEvent.setup();
    const bridge = await renderSetup();

    // Step 1: language. Choosing Arabic switches the wizard to right-to-left at once.
    expect(screen.getByText('Étape 1 sur 5')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'العربية' }));
    await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
    expect(bridge.preferences.set).toHaveBeenCalledWith({ language: 'ar' });
    await user.click(screen.getByRole('radio', { name: 'Français' }));
    await waitFor(() => expect(document.documentElement.dir).toBe('ltr'));
    await user.click(screen.getByRole('button', { name: 'Configurer un nouveau cabinet' }));

    // Step 2: clinic profile; a name is required.
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Le nom du cabinet est obligatoire');
    await user.type(screen.getByLabelText('Nom du cabinet (arabe)'), 'عيادة مثال');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(bridge.setup.saveProfile).toHaveBeenCalledWith(
      expect.objectContaining({ nameAr: 'عيادة مثال', nameFr: '' }),
    );

    // Step 3: administrator. The server's policy issues are shown translated.
    expect(await screen.findByText('Étape 3 sur 5')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Nom affiché'), 'Dr Exemple');
    await user.type(screen.getByLabelText('Identifiant'), 'dr.exemple');
    await user.type(screen.getByLabelText('Mot de passe'), 'motdepasse123');
    await user.type(screen.getByLabelText('Confirmer le mot de passe'), 'motdepasse123');
    bridge.setup.createAdministrator = vi.fn(() => fail('password_policy', ['common_password']));
    await user.click(screen.getByRole('button', { name: 'Créer le compte' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ce mot de passe est trop courant.');

    bridge.setup.createAdministrator = vi.fn(() => ok(null));
    const loggedIn: SessionView = {
      ...activeView(['administrator', 'dentist']),
      setupStep: 'recovery',
    };
    bridge.session.state = vi.fn(() => ok(loggedIn));
    await user.click(screen.getByRole('button', { name: 'Créer le compte' }));
    expect(bridge.setup.createAdministrator).toHaveBeenCalledWith({
      displayName: 'Dr Exemple',
      username: 'dr.exemple',
      password: 'motdepasse123',
      alsoDentist: true,
    });

    // Step 4: recovery code, shown once, with custody warnings and a typed confirmation.
    expect(await screen.findByText('Étape 4 sur 5')).toBeInTheDocument();
    bridge.recovery.issue = vi.fn(() =>
      ok({
        keyId: '01900000-0000-7000-8000-0000000000cc',
        code: CODE,
        confirmGroups: [2, 5] as [number, number],
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Générer le code de récupération' }));
    expect(screen.getByTestId('recovery-code')).toHaveTextContent(CODE);
    expect(screen.getByText(/définitivement irrécupérables/)).toBeInTheDocument();
    const next = screen.getByRole('button', { name: 'Continuer' });
    expect(next).toBeDisabled();
    await user.click(screen.getByLabelText(/J'ai recopié le code/));
    await user.click(screen.getByLabelText(/Je comprends que la perte/));
    await user.click(next);
    expect(screen.queryByTestId('recovery-code')).not.toBeInTheDocument();

    bridge.recovery.acknowledge = vi.fn(() => fail('confirmation_mismatch'));
    await user.type(screen.getByLabelText('Groupe n° 2'), 'XXXXXX');
    await user.type(screen.getByLabelText('Groupe n° 5'), 'YYYYYY');
    await user.click(screen.getByRole('button', { name: 'Vérifier et terminer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('ne correspondent pas');

    bridge.recovery.acknowledge = vi.fn(() => ok(null));
    await user.clear(screen.getByLabelText('Groupe n° 2'));
    await user.type(screen.getByLabelText('Groupe n° 2'), 'BBBBB1');
    await user.clear(screen.getByLabelText('Groupe n° 5'));
    await user.type(screen.getByLabelText('Groupe n° 5'), 'EEEEE4');
    await user.click(screen.getByRole('button', { name: 'Vérifier et terminer' }));
    expect(bridge.recovery.acknowledge).toHaveBeenCalledWith(
      '01900000-0000-7000-8000-0000000000cc',
      ['BBBBB1', 'EEEEE4'],
    );
    expect(bridge.setup.complete).toHaveBeenCalled();

    // Step 5: done → dashboard.
    expect(await screen.findByText('Le cabinet est prêt')).toBeInTheDocument();
    bridge.session.state = vi.fn(() => ok(activeView(['administrator', 'dentist'])));
    await user.click(screen.getByRole('button', { name: 'Ouvrir le tableau de bord' }));
    expect(
      await screen.findByRole('navigation', { name: 'Navigation principale' }),
    ).toBeInTheDocument();
  });

  it('resumes at the recovery step when the administrator exists but setup is unfinished', async () => {
    await renderSetup({ ...activeView(['administrator']), setupStep: 'recovery' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Code de récupération');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });
});
