// @vitest-environment jsdom
import { createI18n } from '@dcm/i18n';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BackupDestinationView,
  BackupFileSummary,
  BackupRecordView,
  SessionView,
} from '../../shared/ipc';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { RecoveryScreen } from './pages/RecoveryScreen';
import { activeView, DATA_PROTECTION, fail, installBridge, ok } from './test-bridge';

beforeEach(() => {
  window.location.hash = '#/';
  document.documentElement.removeAttribute('dir');
});

const DESTINATION: BackupDestinationView = {
  id: '01900000-0000-7000-8000-0000000000d1',
  label: 'Disque USB',
  path: '/media/usb/dcm',
  createdAt: '2026-12-20T08:00:00Z',
  available: true,
};

const RECORD: BackupRecordView = {
  id: '01900000-0000-7000-8000-0000000000b1',
  destinationId: DESTINATION.id,
  fileName: 'dcm-backup-20261221T120000Z-000000b1.dcmbackup',
  kind: 'manual',
  startedAt: '2026-12-21T12:00:00Z',
  completedAt: '2026-12-21T12:00:05Z',
  status: 'verified',
  size: 204800,
  errorCode: null,
  verifiedAt: '2026-12-21T12:00:05Z',
  missingDocuments: 0,
};

const FOREIGN_SUMMARY: BackupFileSummary = {
  backupId: '01900000-0000-7000-8000-0000000000c1',
  createdAt: '2026-12-19T12:00:00Z',
  appVersion: '0.1.0',
  schemaVersion: '0003_backup',
  compatible: true,
  needsRecoveryCode: true,
  sameClinic: false,
  documents: 'included',
};

const HANDLE = 'a'.repeat(32);

async function renderApp(
  view: SessionView,
  customize?: (bridge: ReturnType<typeof installBridge>) => void,
  restoreNotice: Parameters<typeof App>[0]['restoreNotice'] = null,
) {
  const bridge = installBridge(view);
  customize?.(bridge);
  const prefs = view.user?.preferences ?? view.workstation;
  const i18n = await createI18n(prefs.language);
  render(
    <SessionProvider initial={view}>
      <PreferencesProvider i18n={i18n}>
        <App restoreNotice={restoreNotice} />
      </PreferencesProvider>
    </SessionProvider>,
  );
  return bridge;
}

const admin = () => activeView(['administrator'], { language: 'en', theme: 'light' });

describe('backups page', () => {
  it('backs up now and shows the verified result and the history', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/backups';
    const bridge = await renderApp(admin(), (b) => {
      b.backup.destinations = vi.fn(() => ok([DESTINATION]));
      b.backup.runNow = vi.fn(() =>
        ok([
          {
            destinationId: DESTINATION.id,
            backupId: RECORD.id,
            status: 'verified' as const,
            errorCode: null,
            missingDocuments: 0,
          },
        ]),
      );
    });
    expect(await screen.findByTestId('destinations')).toHaveTextContent('Disque USB');
    bridge.backup.history = vi.fn(() => ok([RECORD]));
    await user.click(screen.getByTestId('backup-now'));
    const result = await screen.findByTestId('backup-result');
    expect(result).toHaveAttribute('data-status', 'verified');
    expect(result).toHaveTextContent('Backup verified: Disque USB.');
    const history = await screen.findByTestId('backup-history');
    expect(within(history).getByText('Verified')).toBeInTheDocument();
    expect(within(history).getByText('Manual')).toBeInTheDocument();
  });

  it('reports a failed backup with its translated reason, never a raw error', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/backups';
    await renderApp(admin(), (b) => {
      b.backup.destinations = vi.fn(() => ok([DESTINATION]));
      b.backup.runNow = vi.fn(() =>
        ok([
          {
            destinationId: DESTINATION.id,
            backupId: RECORD.id,
            status: 'failed' as const,
            errorCode: 'destination_unavailable',
            missingDocuments: 0,
          },
        ]),
      );
    });
    const run = await screen.findByTestId('backup-now');
    await waitFor(() => expect(run).toBeEnabled());
    await user.click(run);
    const result = await screen.findByTestId('backup-result');
    expect(result).toHaveAttribute('data-status', 'failed');
    expect(result.textContent).toMatch(/^Failed for Disque USB: /);
    expect(result.textContent).not.toContain('destination_unavailable');
  });

  it('adds a folder through the native dialog with an optional label', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/backups';
    const bridge = await renderApp(admin(), (b) => {
      b.backup.addDestination = vi.fn(() => ok(DESTINATION));
    });
    await user.type(await screen.findByLabelText('Folder name (optional)'), 'Disque USB');
    await user.click(screen.getByTestId('add-destination'));
    expect(bridge.backup.addDestination).toHaveBeenCalledWith('Disque USB');
  });

  it('restores as administrator: code and explicit confirmation are required', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/backups';
    const bridge = await renderApp(admin(), (b) => {
      b.restore.chooseFile = vi.fn(() => ok({ handle: HANDLE, fileName: 'clinic.dcmbackup' }));
      b.restore.inspect = vi.fn(() => ok(FOREIGN_SUMMARY));
      b.restore.start = vi.fn(() => ok({ restartRequired: true as const }));
    });
    await user.click(await screen.findByTestId('restore-choose'));
    expect(bridge.restore.chooseFile).toHaveBeenCalledWith('admin');
    expect(bridge.restore.inspect).toHaveBeenCalledWith('admin', HANDLE);
    expect(await screen.findByTestId('restore-summary')).toHaveTextContent('clinic.dcmbackup');
    expect(screen.getByText(/different clinic/)).toBeInTheDocument();
    const start = screen.getByTestId('restore-start');
    expect(start).toBeDisabled();
    await user.type(screen.getByTestId('restore-code'), 'abcd-efgh');
    expect(start).toBeDisabled();
    await user.click(screen.getByTestId('restore-confirm'));
    expect(start).toBeEnabled();
    await user.click(start);
    expect(bridge.restore.start).toHaveBeenCalledWith('admin', HANDLE, 'abcd-efgh', false);
    expect(await screen.findByTestId('restore-staged')).toBeInTheDocument();
    await user.click(screen.getByTestId('restore-restart'));
    expect(bridge.app.restart).toHaveBeenCalled();
  });

  it('asks before restoring without documents that are not next to the backup', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/backups';
    const bridge = await renderApp(admin(), (b) => {
      b.restore.chooseFile = vi.fn(() => ok({ handle: HANDLE, fileName: 'clinic.dcmbackup' }));
      b.restore.inspect = vi.fn(() =>
        ok({ ...FOREIGN_SUMMARY, documents: 'separate_folder_missing' as const }),
      );
      b.restore.start = vi.fn(() =>
        Promise.resolve({ ok: false as const, error: { code: 'documents_missing' } }),
      );
    });
    await user.click(await screen.findByTestId('restore-choose'));
    expect(await screen.findByTestId('restore-documents-folder')).toHaveTextContent(
      'Copy it to the same place before restoring',
    );
    expect(screen.queryByTestId('restore-accept-missing')).not.toBeInTheDocument();
    await user.type(screen.getByTestId('restore-code'), 'abcd');
    await user.click(screen.getByTestId('restore-confirm'));
    await user.click(screen.getByTestId('restore-start'));
    expect(bridge.restore.start).toHaveBeenLastCalledWith('admin', HANDLE, 'abcd', false);
    expect(await screen.findByText(/missing or damaged in the/)).toBeInTheDocument();

    // The right code does not have to be typed again.
    await user.click(await screen.findByTestId('restore-accept-missing'));
    bridge.restore.start = vi.fn(() => ok({ restartRequired: true as const }));
    await user.click(screen.getByTestId('restore-start'));
    expect(bridge.restore.start).toHaveBeenLastCalledWith('admin', HANDLE, 'abcd', true);
    expect(await screen.findByTestId('restore-staged')).toBeInTheDocument();
  });

  it('brings lost documents back, and offers another file for those not found', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/backups';
    const result = { checked: 9, missing: 3, recovered: 1 };
    await renderApp(admin(), (b) => {
      b.backup.recoverDocuments = vi.fn(() =>
        ok({ ...result, unavailableFolders: 1, unreadableBackups: 2 }),
      );
      b.backup.recoverDocumentsFromFile = vi
        .fn()
        .mockImplementationOnce(() => ok(null))
        .mockImplementationOnce(() => fail('backup_not_ours'))
        .mockImplementationOnce(() =>
          ok({ checked: 9, missing: 2, recovered: 2, unavailableFolders: 0, unreadableBackups: 0 }),
        );
    });
    const card = within(await screen.findByTestId('lost-documents'));
    expect(card.queryByRole('button', { name: /another backup file/ })).toBeNull();
    await user.click(card.getByRole('button', { name: 'Check and bring back' }));
    expect(await card.findByText(/damaged: 3\. Brought back: 1\./)).toBeTruthy();
    for (const text of [/not found in the backups: 2/, /cannot be reached: 1/, /passed over: 2/])
      expect(card.getByText(text)).toBeTruthy();

    const other = () => card.getByRole('button', { name: /another backup file/ });
    await user.click(other()); // cancelled: the result stays
    expect(await card.findByText(/Brought back: 1\./)).toBeTruthy();
    await user.click(other());
    expect(await card.findByText(/comes from another clinic/)).toBeTruthy();
    await user.click(other());
    expect(await card.findByText(/damaged: 2\. Brought back: 2\./)).toBeTruthy();
    expect(card.queryByRole('button', { name: /another backup file/ })).toBeNull();
  });

  it('says that documents next to a backup are missing, not that its file is', async () => {
    window.location.hash = '#/backups';
    await renderApp(admin(), (b) => {
      b.backup.destinations = vi.fn(() => ok([DESTINATION]));
      b.backup.history = vi.fn(() =>
        ok([
          {
            ...RECORD,
            kind: 'scheduled' as const,
            status: 'missing' as const,
            errorCode: 'documents_missing',
          },
        ]),
      );
    });
    const history = await screen.findByTestId('backup-history');
    expect(within(history).getByText('Documents missing')).toBeInTheDocument();
    expect(within(history).queryByText('File not found')).not.toBeInTheDocument();
  });

  it('refuses a backup from a newer version and shows a wrong code as a message', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/backups';
    const bridge = await renderApp(admin(), (b) => {
      b.restore.chooseFile = vi.fn(() => ok({ handle: HANDLE, fileName: 'new.dcmbackup' }));
      b.restore.inspect = vi.fn(() => ok({ ...FOREIGN_SUMMARY, compatible: false }));
    });
    await user.click(await screen.findByTestId('restore-choose'));
    expect(await screen.findByText(/newer version/)).toBeInTheDocument();
    await user.type(screen.getByTestId('restore-code'), 'abcd');
    await user.click(screen.getByTestId('restore-confirm'));
    expect(screen.getByTestId('restore-start')).toBeDisabled();
    expect(bridge.restore.start).not.toHaveBeenCalled();
  });

  it('keeps the page out of reach of a receptionist (redirected to the dashboard)', async () => {
    window.location.hash = '#/backups';
    const bridge = await renderApp(
      activeView(['receptionist'], { language: 'en', theme: 'light' }),
    );
    await waitFor(() => expect(window.location.hash).toBe('#/'));
    expect(screen.queryByTestId('backup-now')).not.toBeInTheDocument();
    expect(bridge.backup.destinations).not.toHaveBeenCalled();
  });

  it('is fully translated and right-to-left in Arabic', async () => {
    window.location.hash = '#/backups';
    await renderApp(activeView(['administrator'], { language: 'ar', theme: 'light' }));
    await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
    expect(await screen.findByTestId('backup-now')).not.toHaveTextContent(/[A-Za-z]{3,}/);
  });
});

describe('data protection card', () => {
  it('flags an old backup as needing attention, with its date', async () => {
    await renderApp(admin(), (b) => {
      b.dataProtection.status = vi.fn(() =>
        ok({
          ...DATA_PROTECTION,
          backup: {
            ...DATA_PROTECTION.backup,
            state: 'attention' as const,
            reason: 'stale' as const,
            configured: true,
            lastSuccessAt: '2026-12-19T12:00:00Z',
            destinations: 1,
            availableDestinations: 1,
          },
        }),
      );
    });
    const indicator = await screen.findByTestId('backup-indicator');
    expect(indicator).toHaveAttribute('data-state', 'attention');
    expect(indicator).toHaveTextContent('Backups need attention');
    expect(indicator).toHaveTextContent(/2026/);
  });

  it('is ok after a recent verified backup', async () => {
    await renderApp(admin(), (b) => {
      b.dataProtection.status = vi.fn(() =>
        ok({
          ...DATA_PROTECTION,
          backup: {
            ...DATA_PROTECTION.backup,
            state: 'ok' as const,
            reason: 'none' as const,
            configured: true,
            lastSuccessAt: '2026-12-21T12:00:00Z',
            destinations: 1,
            availableDestinations: 1,
          },
        }),
      );
    });
    expect(await screen.findByTestId('backup-indicator')).toHaveAttribute('data-state', 'ok');
  });
});

describe('restore notice after restart', () => {
  it('tells the user once that the restore was applied', async () => {
    const user = userEvent.setup();
    await renderApp(admin(), undefined, { outcome: 'applied', backupId: RECORD.id });
    const notice = await screen.findByTestId('restore-notice');
    expect(notice).toHaveAttribute('data-outcome', 'applied');
    await user.click(within(notice).getByRole('button'));
    expect(screen.queryByTestId('restore-notice')).not.toBeInTheDocument();
  });
});

describe('setup wizard', () => {
  it('offers to restore an existing backup before any account exists', async () => {
    const user = userEvent.setup();
    const bridge = await renderApp(
      {
        status: 'setup',
        setupStep: 'profile',
        user: null,
        workstation: { language: 'en', theme: 'light' },
      },
      (b) => {
        b.restore.chooseFile = vi.fn(() => ok({ handle: HANDLE, fileName: 'clinic.dcmbackup' }));
        b.restore.inspect = vi.fn(() => ok(FOREIGN_SUMMARY));
      },
    );
    await user.click(await screen.findByTestId('setup-restore'));
    await user.click(await screen.findByTestId('restore-choose'));
    expect(bridge.restore.chooseFile).toHaveBeenCalledWith('setup');
    expect(await screen.findByTestId('restore-code')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByTestId('setup-restore')).toBeInTheDocument();
  });
});

describe('recovery screen', () => {
  async function renderRecovery(mode: Parameters<typeof RecoveryScreen>[0]['mode']) {
    const bridge = installBridge(admin());
    bridge.restore.chooseFile = vi.fn(() => ok(null));
    const i18n = await createI18n('en');
    render(
      <I18nextProvider i18n={i18n}>
        <RecoveryScreen mode={mode} />
      </I18nextProvider>,
    );
    return bridge;
  }

  it('explains why and offers only a restore with the recovery code', async () => {
    const user = userEvent.setup();
    const bridge = await renderRecovery({ mode: 'recovery', reason: 'database_unreadable' });
    const screenEl = screen.getByTestId('recovery-screen');
    expect(screenEl).toHaveAttribute('data-reason', 'database_unreadable');
    expect(screenEl).toHaveTextContent('unreadable or damaged');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('restore-choose'));
    expect(bridge.restore.chooseFile).toHaveBeenCalledWith('recovery');
    expect(bridge.session.state).not.toHaveBeenCalled();
  });

  it('asks for a restart once a restore is staged', async () => {
    const user = userEvent.setup();
    const bridge = await renderRecovery({ mode: 'restart_required' });
    await user.click(screen.getByRole('button', { name: 'Restart now' }));
    expect(bridge.app.restart).toHaveBeenCalled();
  });
});
