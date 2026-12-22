// @vitest-environment jsdom
/**
 * PR 2c renderer: toasts and translated validation (T2.12), the audit log viewer (T2.10) and the
 * read-only security overview (T2.27), in fr/ar/en. Synthetic data only.
 */
import { createI18n, SUPPORTED_LANGUAGES } from '@dcm/i18n';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIT_ACTION_GROUPS,
  AUDIT_ACTIONS,
  AUDIT_DATA_OPERATIONS,
  AUDIT_DETAIL_FIELDS,
} from '../../shared/audit-actions';
import {
  ClinicProfileSchema,
  type AuditEntryView,
  type AuditIntegrityProblem,
  type AuditVerificationView,
  type OsKeyStore,
  type SecurityStatusView,
  type SessionView,
} from '../../shared/ipc';
import { App } from './App';
import { TOAST_LIMIT, TOAST_SUCCESS_MS, ToastProvider, useToast } from './components/ui/toast';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { fieldMessage, issueMessage, validateWith } from './lib/validation';
import { AUDIT_ENTITY_TYPES } from './pages/AuditLogPage';
import { activeView, DATA_PROTECTION, fail, installBridge, ok, STATUS } from './test-bridge';

const ADMIN_ID = '01900000-0000-7000-8000-0000000000aa';
const OTHER_DEVICE = '01900000-0000-7000-8000-0000000000d9';

beforeEach(() => {
  document.documentElement.removeAttribute('dir');
});
afterEach(() => {
  vi.useRealTimers();
});

async function renderApp(view: SessionView, hash: string, language: 'fr' | 'ar' | 'en' = 'en') {
  window.location.hash = hash;
  const bridge = installBridge(view);
  const i18n = await createI18n(language);
  render(
    <SessionProvider initial={view}>
      <PreferencesProvider i18n={i18n}>
        <App />
      </PreferencesProvider>
    </SessionProvider>,
  );
  return { bridge, i18n };
}

const admin = (language: 'fr' | 'ar' | 'en' = 'en') =>
  activeView(['administrator'], { language, theme: 'light' });

// --- Toasts -----------------------------------------------------------------------------------

function ToastButtons() {
  const toast = useToast();
  return (
    <>
      <button onClick={() => toast.success('Saved fine')}>ok</button>
      <button onClick={() => toast.error('Went wrong')}>ko</button>
    </>
  );
}

async function renderToasts(language: 'fr' | 'ar' | 'en' = 'en') {
  const i18n = await createI18n(language);
  render(
    <I18nextProvider i18n={i18n}>
      <ToastProvider>
        <ToastButtons />
      </ToastProvider>
    </I18nextProvider>,
  );
}

describe('toasts', () => {
  it('announces successes politely and dismisses them after a delay', async () => {
    vi.useFakeTimers();
    await renderToasts();
    fireEvent.click(screen.getByRole('button', { name: 'ok' }));
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(within(status).getByText('Saved fine')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(TOAST_SUCCESS_MS + 10));
    expect(screen.queryByText('Saved fine')).not.toBeInTheDocument();
  });

  it('announces errors assertively and keeps them until dismissed', async () => {
    vi.useFakeTimers();
    await renderToasts();
    fireEvent.click(screen.getByRole('button', { name: 'ko' }));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    act(() => vi.advanceTimersByTime(TOAST_SUCCESS_MS * 10));
    expect(within(alert).getByText('Went wrong')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByText('Went wrong')).not.toBeInTheDocument();
  });

  it('labels the region and the close button in Arabic', async () => {
    await renderToasts('ar');
    fireEvent.click(screen.getByRole('button', { name: 'ko' }));
    expect(screen.getByRole('region', { name: 'الإشعارات' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'إغلاق الإشعار' })).toBeInTheDocument();
  });

  it('keeps only the latest few confirmations, and never pushes an error out (L2)', async () => {
    await renderToasts();
    fireEvent.click(screen.getByRole('button', { name: 'ko' }));
    for (let i = 0; i < 6; i += 1) fireEvent.click(screen.getByRole('button', { name: 'ok' }));
    expect(screen.getAllByTestId('toast-success')).toHaveLength(TOAST_LIMIT);
    expect(screen.getAllByTestId('toast-error')).toHaveLength(1);
    expect(screen.getByText('Went wrong')).toBeInTheDocument();
    // The same error again is not stacked as a second copy.
    fireEvent.click(screen.getByRole('button', { name: 'ko' }));
    expect(screen.getAllByTestId('toast-error')).toHaveLength(1);
  });

  it('pauses the countdown while the pointer or focus is on the notifications (L2)', async () => {
    vi.useFakeTimers();
    await renderToasts();
    fireEvent.click(screen.getByRole('button', { name: 'ok' }));
    const region = screen.getByRole('region', { name: 'Notifications' });
    act(() => vi.advanceTimersByTime(TOAST_SUCCESS_MS - 1000));
    fireEvent.mouseEnter(region);
    act(() => vi.advanceTimersByTime(TOAST_SUCCESS_MS * 4));
    expect(screen.getByText('Saved fine')).toBeInTheDocument();
    fireEvent.mouseLeave(region);
    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByText('Saved fine')).toBeInTheDocument();
    // Keyboard: focus on the close button pauses too.
    fireEvent.focus(screen.getByRole('button', { name: 'Dismiss notification' }));
    act(() => vi.advanceTimersByTime(TOAST_SUCCESS_MS * 4));
    expect(screen.getByText('Saved fine')).toBeInTheDocument();
    fireEvent.blur(screen.getByRole('button', { name: 'Dismiss notification' }));
    act(() => vi.advanceTimersByTime(600));
    expect(screen.queryByText('Saved fine')).not.toBeInTheDocument();
  });
});

// --- Validation messages -----------------------------------------------------------------------

describe('translated validation', () => {
  it('maps schema issues to message keys that never echo the input', () => {
    const checked = validateWith(
      ClinicProfileSchema,
      { nameFr: 'Cabinet', email: 'pas-une-adresse', phone: 'abc<script>', city: 'x'.repeat(81) },
      { phone: 'validation.phone' },
    );
    expect(checked.ok).toBe(false);
    if (checked.ok) return;
    expect(checked.errors.email).toEqual({ key: 'validation.email' });
    expect(checked.errors.phone).toEqual({ key: 'validation.phone' });
    expect(checked.errors.city).toEqual({ key: 'validation.tooLong', values: { max: 80 } });
    expect(JSON.stringify(checked.errors)).not.toMatch(/pas-une-adresse|script/);
  });

  it('accepts what the main process accepts', () => {
    expect(validateWith(ClinicProfileSchema, { nameAr: 'عيادة', email: '' }).ok).toBe(true);
  });

  it('maps the shared refine code for a missing name', () => {
    const checked = validateWith(ClinicProfileSchema, {});
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.errors.nameFr).toEqual({ key: 'setup.nameRequired' });
    expect(issueMessage({ code: 'custom', message: 'unknown', path: [], input: 1 })).toEqual({
      key: 'validation.invalid',
    });
  });

  it.each(SUPPORTED_LANGUAGES)('has every validation message in %s', async (language) => {
    const i18n = await createI18n(language);
    for (const key of ['required', 'tooLong', 'tooShort', 'email', 'phone', 'format', 'date']) {
      const text = fieldMessage(i18n.t, { key: `validation.${key}`, values: { max: 5, min: 2 } });
      expect(text).not.toBe(`validation.${key}`);
      expect(text).not.toMatch(/\{\{/);
    }
  });
});

// --- Clinic profile editing ----------------------------------------------------------------------

describe('clinic profile editing', () => {
  it('shows field errors before saving and announces the save', async () => {
    const user = userEvent.setup();
    const { bridge } = await renderApp(admin(), '#/administration');
    bridge.clinic.saveProfile = vi.fn((p) =>
      ok({ ...p, nameAr: null, addressFr: null, addressAr: null, city: null, taxId: null }),
    ) as typeof bridge.clinic.saveProfile;

    const name = await screen.findByLabelText('Clinic name (French)');
    await user.type(name, 'Cabinet Exemple');
    const email = screen.getByLabelText('Email address');
    await user.type(email, 'not-an-address');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Invalid e-mail address.')).toBeInTheDocument();
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(bridge.clinic.saveProfile).not.toHaveBeenCalled();

    await user.clear(email);
    await user.type(email, 'contact@example.test');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(bridge.clinic.saveProfile).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Clinic information saved.')).toBeInTheDocument();
  });

  it('shows a server refusal as an error', async () => {
    const user = userEvent.setup();
    const { bridge } = await renderApp(admin(), '#/administration');
    bridge.clinic.saveProfile = vi.fn(() => fail('validation_failed'));
    await user.type(await screen.findByLabelText('Clinic name (French)'), 'Cabinet Exemple');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const form = screen.getByRole('button', { name: 'Save' }).closest('form')!;
    expect(await within(form).findByRole('alert')).toHaveTextContent(/\S/);
    expect(screen.queryByText('Clinic information saved.')).not.toBeInTheDocument();
  });
});

// --- Audit log viewer ------------------------------------------------------------------------------

const ENTRIES: AuditEntryView[] = [
  {
    seq: 12,
    occurredAt: '2026-12-22T09:30:00Z',
    deviceId: STATUS.deviceId,
    user: { id: ADMIN_ID, username: 'test.user', displayName: 'Utilisateur Test' },
    action: 'clinic_profile.update',
    entityType: 'clinic_profile',
    entityId: '01900000-0000-7000-8000-0000000000c1',
    details: { fields: ['email', 'phone'] },
    withheld: 0,
  },
  {
    seq: 11,
    occurredAt: '2026-12-22T09:00:00Z',
    deviceId: OTHER_DEVICE,
    user: null,
    action: 'auth.login_failed',
    entityType: null,
    entityId: null,
    details: { reason: 'invalid_credentials', known_user: true },
    withheld: 2,
  },
];

const INTACT: AuditVerificationView = {
  status: 'intact',
  problem: null,
  deviceId: null,
  brokenAt: null,
  unconfirmedReason: null,
  entries: 12,
  devices: 1,
  anchors: 2,
  attention: [],
  files: { checked: 2, confirmed: 2, damaged: 0, missing: 0, ignored: 0 },
  folders: { reachable: 1, unreachable: 0 },
  newestRecordedAt: '2026-12-21T12:00:00Z',
  confirmedUpTo: '2026-12-21T12:00:00Z',
  checkedAt: '2026-12-22T10:00:00Z',
};

async function renderAudit(language: 'fr' | 'ar' | 'en' = 'en') {
  const view = admin(language);
  window.location.hash = '#/audit';
  const bridge = installBridge(view);
  bridge.audit.list = vi.fn(() => ok({ entries: ENTRIES, nextBefore: 11 }));
  bridge.audit.filters = vi.fn(() =>
    ok({
      users: [{ id: ADMIN_ID, username: 'test.user', displayName: 'Utilisateur Test' }],
      devices: [STATUS.deviceId, OTHER_DEVICE],
      currentDeviceId: STATUS.deviceId,
    }),
  );
  const i18n = await createI18n(language);
  render(
    <SessionProvider initial={view}>
      <PreferencesProvider i18n={i18n}>
        <App />
      </PreferencesProvider>
    </SessionProvider>,
  );
  return bridge;
}

describe('audit log viewer', () => {
  it('lists entries with translated labels, field names only and withheld details', async () => {
    await renderAudit();
    const rows = await screen.findAllByTestId('audit-entry');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('Clinic information: changed')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('email, phone')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('This computer')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Failed login')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('System')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Details not shown: 2')).toBeInTheDocument();
    expect(within(rows[1]!).getByText(/Other computer \(000000d9\)/)).toBeInTheDocument();
  });

  it('pages with "show older entries" and filters by action type', async () => {
    const user = userEvent.setup();
    const bridge = await renderAudit();
    await screen.findAllByTestId('audit-entry');
    bridge.audit.list = vi.fn(() => ok({ entries: [], nextBefore: null }));
    await user.click(screen.getByRole('button', { name: 'Show older entries' }));
    expect(bridge.audit.list).toHaveBeenLastCalledWith({ limit: 50, before: 11 });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Show older entries' })).not.toBeInTheDocument(),
    );

    await user.selectOptions(screen.getByLabelText('Action type'), 'backup');
    await waitFor(() =>
      expect(bridge.audit.list).toHaveBeenLastCalledWith({ limit: 50, group: 'backup' }),
    );
    expect(await screen.findByText('No entry matches these filters.')).toBeInTheDocument();
  });

  it('does not query an inverted date range', async () => {
    const user = userEvent.setup();
    const bridge = await renderAudit();
    await screen.findAllByTestId('audit-entry');
    const calls = vi.mocked(bridge.audit.list).mock.calls.length;
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-20' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-01' } });
    expect(await screen.findByText('The end date is before the start date.')).toBeInTheDocument();
    // Only the "from" change queried; the inverted range did not.
    expect(vi.mocked(bridge.audit.list).mock.calls.length).toBe(calls + 1);
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(bridge.audit.list).toHaveBeenLastCalledWith({ limit: 50 }));
  });

  it('verifies on request only, and shows a confirmed result', async () => {
    const user = userEvent.setup();
    const bridge = await renderAudit();
    await screen.findAllByTestId('audit-entry');
    expect(bridge.audit.verify).not.toHaveBeenCalled();
    bridge.audit.verify = vi.fn(() => ok(INTACT));
    await user.click(screen.getByTestId('audit-verify'));
    const result = await screen.findByTestId('audit-result');
    expect(result).toHaveAttribute('data-status', 'intact');
    expect(result).toHaveTextContent(
      'No alteration found: the log matches the backups that were read',
    );
    expect(result).toHaveTextContent('Matches 2 backup file(s) read and authenticated');
    expect(result).toHaveTextContent(
      'does not protect against someone who controls the operating system',
    );
    expect(result).toHaveTextContent('Entries made after the latest backup');
    expect(bridge.audit.verify).toHaveBeenCalledTimes(1);
  });

  it('explains an unconfirmed result', async () => {
    const user = userEvent.setup();
    const bridge = await renderAudit();
    bridge.audit.verify = vi.fn(() =>
      ok({ ...INTACT, status: 'intact_unconfirmed', unconfirmedReason: 'files_unavailable' }),
    ) as typeof bridge.audit.verify;
    await user.click(await screen.findByTestId('audit-verify'));
    expect(await screen.findByTestId('audit-result')).toHaveTextContent(
      'Plug in the backup disk and verify again.',
    );
  });

  it('reports damaged and missing backups as needing attention, never as intact (H2)', async () => {
    const user = userEvent.setup();
    const bridge = await renderAudit();
    bridge.audit.verify = vi.fn(() =>
      ok<AuditVerificationView>({
        ...INTACT,
        status: 'attention',
        attention: ['damaged_files', 'missing_files'],
        files: { checked: 3, confirmed: 1, damaged: 1, missing: 1, ignored: 0 },
        folders: { reachable: 1, unreachable: 1 },
        newestRecordedAt: '2026-12-22T08:00:00Z',
        confirmedUpTo: '2026-12-20T08:00:00Z',
      }),
    ) as typeof bridge.audit.verify;
    await user.click(await screen.findByTestId('audit-verify'));
    const result = await screen.findByTestId('audit-result');
    expect(result).toHaveAttribute('data-status', 'attention');
    expect(result).toHaveTextContent('Needs attention: recent backups are damaged or missing');
    expect(result).not.toHaveTextContent('No alteration found');
    expect(screen.getByTestId('audit-damaged')).toHaveTextContent(
      'Recent backup files damaged or not authenticated: 1',
    );
    expect(screen.getByTestId('audit-missing')).toHaveTextContent(
      'Recent backups recorded but missing from a connected folder: 1',
    );
    // The newest backup on record and the newest one actually read are shown apart.
    expect(screen.getByTestId('audit-newest-recorded')).toHaveTextContent(
      'Latest backup recorded in the log:',
    );
    expect(screen.getByTestId('audit-newest-confirmed')).toHaveTextContent(
      'Latest backup confirmed by reading its file:',
    );
    expect(result).toHaveTextContent('Backup folder(s) out of reach: 1');
    expect(
      within(screen.getByRole('alert')).getByText(
        'Verification finished: some backups need attention.',
      ),
    ).toBeInTheDocument();
  });

  it('says no backup was confirmed when none could be read', async () => {
    const user = userEvent.setup();
    const bridge = await renderAudit();
    bridge.audit.verify = vi.fn(() =>
      ok<AuditVerificationView>({
        ...INTACT,
        status: 'intact_unconfirmed',
        unconfirmedReason: 'files_unavailable',
        files: { checked: 0, confirmed: 0, damaged: 0, missing: 0, ignored: 0 },
        folders: { reachable: 0, unreachable: 1 },
        confirmedUpTo: null,
      }),
    ) as typeof bridge.audit.verify;
    await user.click(await screen.findByTestId('audit-verify'));
    expect(await screen.findByTestId('audit-newest-confirmed')).toHaveTextContent(
      'No backup could be confirmed by reading its file.',
    );
  });

  it('reports tampering with the problem, the date and an alert', async () => {
    const user = userEvent.setup();
    const bridge = await renderAudit();
    bridge.audit.verify = vi.fn(() =>
      ok({
        ...INTACT,
        status: 'broken',
        problem: 'anchor_missing',
        brokenAt: { seq: 7, occurredAt: '2026-12-20T08:00:00Z' },
        confirmedUpTo: null,
      }),
    ) as typeof bridge.audit.verify;
    await user.click(await screen.findByTestId('audit-verify'));
    const result = await screen.findByTestId('audit-result');
    expect(result).toHaveAttribute('data-status', 'broken');
    expect(result).toHaveTextContent('the log was cut off or replaced');
    expect(result).toHaveTextContent('First entry affected');
    expect(screen.getByRole('alert')).toHaveTextContent('Tampering with the log detected.');
  });

  it('shows a refusal as a persistent error', async () => {
    const user = userEvent.setup();
    const bridge = await renderAudit();
    bridge.audit.verify = vi.fn(() => fail('busy'));
    await user.click(await screen.findByTestId('audit-verify'));
    expect(await screen.findByTestId('toast-error')).toBeInTheDocument();
    expect(screen.queryByTestId('audit-result')).not.toBeInTheDocument();
  });

  it('renders in Arabic, right to left', async () => {
    await renderAudit('ar');
    const rows = await screen.findAllByTestId('audit-entry');
    await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
    expect(within(rows[1]!).getByText('فشل تسجيل الدخول')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /تحقق الآن/ })).toBeInTheDocument();
  });

  it('is not reachable without admin.audit', async () => {
    await renderApp(activeView(['dentist']), '#/audit');
    await waitFor(() => expect(window.location.hash).toBe('#/'));
    expect(screen.queryByRole('link', { name: /Audit log|Journal d'audit/ })).toBeNull();
  });
});

// --- Read-only security overview -----------------------------------------------------------------

const SECURITY: SecurityStatusView = {
  policy: {
    passwordMinLength: 12,
    passwordMaxLength: 128,
    passwordHashing: { algorithm: 'argon2id', memoryKiB: 65536, iterations: 3, parallelism: 1 },
    lockout: { failedAttempts: 5, firstLockMinutes: 1, maxLockMinutes: 30 },
    idleLockMinutes: 5,
    maxSessionHours: 12,
    reauthWindowMinutes: 5,
  },
  database: { cipher: 'sqlcipher', atRest: { encrypted: true, wal: 'present' } },
  keyProtection: {
    mode: 'os',
    store: 'windows_dpapi',
    check: { usable: true },
    checkedAt: '2026-12-22T10:00:00Z',
  },
  launchGuard: { enforced: true },
  recovery: DATA_PROTECTION.recovery,
  accounts: { active: 3, administrators: 1, locked: 0, mustChangePassword: 1 },
  lastAuditVerification: {
    at: '2026-12-22T09:00:00Z',
    result: 'intact',
    by: { username: 'test.user', displayName: 'Utilisateur Test' },
  },
};

describe('security overview', () => {
  it('shows the configuration reported by the main process, read-only', async () => {
    const { bridge } = await renderApp(admin(), '#/security');
    bridge.security.status = vi.fn(() => ok(SECURITY));
    // The route renders before the override above: reload through the refresh button.
    await userEvent.setup().click(await screen.findByRole('button', { name: /Check again|Retry/ }));
    const page = await screen.findByTestId('security-page');
    expect(within(page).getByText('Windows (DPAPI, user account)')).toBeInTheDocument();
    expect(within(page).getByText('Protection in effect')).toBeInTheDocument();
    expect(within(page).getByText('sqlcipher')).toBeInTheDocument();
    expect(within(page).getByText('Checked on the file')).toBeInTheDocument();
    expect(within(page).getByTestId('security-os-limit')).toHaveTextContent(
      'They cannot detect a compromised operating system',
    );
    // The last verification is a past, recorded result (L5).
    expect(within(page).getByTestId('security-last-verification')).toHaveTextContent(
      'not a current state',
    );
    expect(within(page).getByText('12 to 128 characters')).toBeInTheDocument();
    expect(within(page).getByText('Argon2id, 64 MiB, 3 passes')).toBeInTheDocument();
    expect(within(page).getByText('Set up and confirmed')).toBeInTheDocument();
    // Nothing on the page can change a setting.
    expect(within(page).queryAllByRole('textbox')).toHaveLength(0);
    expect(within(page).queryAllByRole('checkbox')).toHaveLength(0);
    expect(within(page).queryAllByRole('combobox')).toHaveLength(0);
    expect(within(page).queryAllByRole('spinbutton')).toHaveLength(0);
    expect(
      within(page)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Check again']);
  });

  it('reports a failed key-protection check with its reason', async () => {
    const view = admin();
    window.location.hash = '#/security';
    const bridge = installBridge(view);
    bridge.security.status = vi.fn(() =>
      ok<SecurityStatusView>({
        ...SECURITY,
        keyProtection: {
          ...SECURITY.keyProtection,
          store: 'linux_other',
          check: { usable: false, reason: 'weak_format' },
        },
        launchGuard: { enforced: false },
        lastAuditVerification: null,
      }),
    );
    const i18n = await createI18n('en');
    render(
      <SessionProvider initial={view}>
        <PreferencesProvider i18n={i18n}>
          <App />
        </PreferencesProvider>
      </SessionProvider>,
    );
    const check = await screen.findByTestId('security-key-check');
    expect(check).toHaveTextContent('Protection insufficient');
    expect(check).toHaveTextContent('The system uses a fixed fallback key.');
    expect(screen.getByText('Off (development build)')).toBeInTheDocument();
    expect(screen.getByTestId('security-last-verification')).toHaveTextContent('Never verified');
  });

  it('never shows a plaintext database as protected, whatever the cipher setting (M1)', async () => {
    const view = admin();
    window.location.hash = '#/security';
    const bridge = installBridge(view);
    bridge.security.status = vi.fn(() =>
      ok<SecurityStatusView>({
        ...SECURITY,
        database: {
          cipher: 'sqlcipher',
          atRest: { encrypted: false, problem: 'plaintext_database' },
        },
      }),
    );
    const i18n = await createI18n('en');
    render(
      <SessionProvider initial={view}>
        <PreferencesProvider i18n={i18n}>
          <App />
        </PreferencesProvider>
      </SessionProvider>,
    );
    const row = await screen.findByTestId('security-cipher');
    expect(row).toHaveTextContent('Not encrypted on disk');
    expect(row).toHaveTextContent('The database file is readable in plain text.');
    expect(row).not.toHaveTextContent('On');
    expect(row).not.toHaveTextContent('sqlcipher');
  });

  it('renders in Arabic and is hidden from non-administrators', async () => {
    const view = admin('ar');
    window.location.hash = '#/security';
    const bridge = installBridge(view);
    bridge.security.status = vi.fn(() => ok(SECURITY));
    const i18n = await createI18n('ar');
    const { unmount } = render(
      <SessionProvider initial={view}>
        <PreferencesProvider i18n={i18n}>
          <App />
        </PreferencesProvider>
      </SessionProvider>,
    );
    expect(await screen.findByText('الحماية فعّالة')).toBeInTheDocument();
    await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
    unmount();

    await renderApp(activeView(['receptionist']), '#/security');
    await waitFor(() => expect(window.location.hash).toBe('#/'));
  });
});

// --- Catalogue coverage --------------------------------------------------------------------------

describe('audit and security labels', () => {
  const PROBLEMS: AuditIntegrityProblem[] = [
    'broken_link',
    'hash_mismatch',
    'anchor_missing',
    'anchor_record_invalid',
    'anchor_record_mismatch',
    'backup_record_missing',
    'backup_entry_missing',
  ];
  const STORES: OsKeyStore[] = [
    'windows_dpapi',
    'macos_keychain',
    'linux_secret_service',
    'linux_kwallet',
    'linux_other',
    'development_file',
  ];
  const KEY_REASONS = [
    'encryption_unavailable',
    'basic_text_backend',
    'roundtrip_failed',
    'weak_format',
    'public_key',
    'insecure_development_key',
  ];

  it.each(SUPPORTED_LANGUAGES)('labels every action, field and code in %s', async (language) => {
    const i18n = await createI18n(language);
    const keys = [
      ...AUDIT_ACTIONS.map((a) => `audit.actions.${a}`),
      ...AUDIT_ACTION_GROUPS.map((g) => `audit.groups.${g}`),
      ...AUDIT_DATA_OPERATIONS.map((o) => `audit.operations.${o}`),
      ...AUDIT_ENTITY_TYPES.map((e) => `audit.entities.${e}`),
      ...Object.keys(AUDIT_DETAIL_FIELDS).map((f) => `audit.details.${f}`),
      ...PROBLEMS.map((p) => `audit.problems.${p}`),
      ...STORES.map((s) => `security.stores.${s}`),
      ...KEY_REASONS.map((r) => `security.keyReasons.${r}`),
      ...['intact', 'attention', 'intact_unconfirmed', 'broken'].map((v) => `audit.values.${v}`),
      ...['damaged_files', 'missing_files'].map((v) => `audit.values.${v}`),
      ...['damaged_files', 'missing_files'].map((v) => `audit.verify.attentionReasons.${v}`),
      ...['plaintext_database', 'plaintext_wal', 'readable_without_key', 'unreadable_database'].map(
        (p) => `security.protection.atRest.${p}`,
      ),
    ];
    const missing = keys.filter((k) => !i18n.exists(k) || typeof i18n.t(k) !== 'string');
    expect(missing).toEqual([]);
  });
});
