// @vitest-environment jsdom
/** Patient register screens (T3.2, T3.3). Synthetic data only. */
import { createI18n } from '@dcm/i18n';
import type { Role } from '@dcm/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcResult } from '../../shared/ipc';
import type {
  PatientSearchQuery,
  PatientSearchResult,
  PatientSummary,
  PatientView,
} from '../../shared/patients';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge, ok } from './test-bridge';

const ID = '01900000-0000-7000-8000-0000000000b1';
const SUMMARY: PatientSummary = {
  id: ID,
  fileNumber: 'A-00001',
  lastName: 'Ben Salah',
  firstName: 'Zoé',
  lastNameAr: 'بن صالح',
  firstNameAr: 'زوي',
  birthDate: '1990-05-01',
  phonePrimary: '98 123 456',
};
const PATIENT: PatientView = {
  ...SUMMARY,
  sex: 'female',
  phoneSecondary: null,
  email: null,
  address: null,
  city: 'Sousse',
  nationalIdType: 'cin',
  nationalId: '01234567',
  cnamRegime: 'private',
  cnamNumber: null,
  mutualName: null,
  guardianName: null,
  guardianPhone: null,
  notesAdmin: null,
  version: 3,
  createdAt: '2026-12-21T09:00:00.000Z',
  updatedAt: '2026-12-21T09:00:00.000Z',
  mergedFiles: [],
};

beforeEach(() => {
  document.documentElement.removeAttribute('dir');
});

async function open(
  hash: string,
  language: 'fr' | 'ar' | 'en' = 'en',
  role: Role = 'receptionist',
) {
  window.location.hash = hash;
  const view = activeView([role], { language, theme: 'light' });
  const bridge = installBridge(view);
  bridge.patients.search = vi.fn(() => ok({ patients: [SUMMARY], hasMore: false }));
  bridge.patients.get = vi.fn(() => ok(PATIENT));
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

describe('patient list', () => {
  it('lists recent files, then searches what was typed and keeps it out of the URL', async () => {
    const { bridge, user } = await open('#/patients');
    const list = await screen.findByTestId('patient-list');
    expect(within(list).getByRole('link', { name: 'Ben Salah Zoé' })).toBeInTheDocument();
    expect(bridge.patients.search).toHaveBeenLastCalledWith({ text: '', offset: 0 });
    expect(screen.getByTestId('synthetic-only')).toBeInTheDocument();

    bridge.patients.search = vi.fn(() => ok({ patients: [], hasMore: false }));
    await user.type(screen.getByLabelText('Search for a patient'), 'zzz');
    expect(await screen.findByText('No patient matches this search.')).toBeInTheDocument();
    expect(bridge.patients.search).toHaveBeenLastCalledWith({ text: 'zzz', offset: 0 });
    expect(window.location.hash).toBe('#/patients');
  });

  it('ignores an answer that arrives after a newer search', async () => {
    const { bridge, user } = await open('#/patients');
    await screen.findByTestId('patient-list');
    let answerSlow: (() => void) | undefined;
    bridge.patients.search = vi.fn(({ text }: PatientSearchQuery) =>
      text === 'a'
        ? new Promise<IpcResult<PatientSearchResult>>((resolve) => {
            answerSlow = () =>
              resolve({ ok: true, value: { patients: [SUMMARY], hasMore: false } });
          })
        : ok({ patients: [], hasMore: false }),
    );
    const input = screen.getByLabelText('Search for a patient');
    await user.type(input, 'a');
    await waitFor(() => expect(answerSlow).toBeDefined());
    await user.type(input, 'b');
    expect(await screen.findByText('No patient matches this search.')).toBeInTheDocument();
    answerSlow!();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId('patient-list')).not.toBeInTheDocument();
  });

  it('loads the next page after the patients already shown', async () => {
    const { bridge, user } = await open('#/patients');
    await screen.findByTestId('patient-list');
    bridge.patients.search = vi.fn(({ offset }) =>
      ok(
        offset
          ? {
              patients: [{ ...SUMMARY, id: ID.replace('b1', 'b2'), lastName: 'Page2' }],
              hasMore: false,
            }
          : { patients: [SUMMARY], hasMore: true },
      ),
    );
    await user.type(screen.getByLabelText('Search for a patient'), 'b');
    await user.click(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('link', { name: 'Page2 Zoé' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ben Salah Zoé' })).toBeInTheDocument();
    expect(bridge.patients.search).toHaveBeenLastCalledWith({ text: 'b', offset: 1 });
  });

  it('shows Arabic names first in the Arabic interface, right to left', async () => {
    await open('#/patients', 'ar');
    expect(await screen.findByRole('link', { name: 'بن صالح زوي' })).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByText('Ben Salah Zoé')).toBeInTheDocument();
  });
});

describe('access', () => {
  it('lets the assistant read but not register or edit', async () => {
    await open('#/patients', 'en', 'assistant');
    await screen.findByTestId('patient-list');
    expect(screen.queryByRole('link', { name: 'New patient' })).not.toBeInTheDocument();
  });

  it('sends the assistant back from the edit address', async () => {
    await open(`#/patients/${ID}/edit`, 'en', 'assistant');
    await waitFor(() => expect(window.location.hash).toBe('#/patients'));
  });

  it('is closed to an administrator without a clinic role', async () => {
    const { bridge } = await open('#/patients', 'en', 'administrator');
    await waitFor(() => expect(window.location.hash).toBe('#/'));
    expect(bridge.patients.search).not.toHaveBeenCalled();
  });
});

describe('registration', () => {
  it('points at the first field to correct and sends nothing', async () => {
    const { bridge, user } = await open('#/patients/new');
    await user.type(await screen.findByLabelText('Phone'), '12');
    await user.click(screen.getByRole('button', { name: 'Register the patient' }));
    const lastName = screen.getByLabelText('Last name');
    expect(lastName).toHaveAccessibleDescription(
      'Last and first name are required in French or in Arabic.',
    );
    expect(lastName).toHaveFocus();
    expect(screen.getByLabelText('Phone')).toHaveAccessibleDescription(
      'Incomplete number: at least 8 digits.',
    );
    expect(bridge.patients.create).not.toHaveBeenCalled();
  });

  it('shows possible duplicates and registers only after confirmation', async () => {
    const { bridge, user } = await open('#/patients/new');
    bridge.patients.create = vi.fn((_input, { confirmedNew }) =>
      confirmedNew
        ? ok({ status: 'created' as const, patient: PATIENT })
        : ok({
            status: 'possible_duplicates' as const,
            duplicates: [{ ...SUMMARY, reasons: ['name_birth_date' as const, 'phone' as const] }],
          }),
    );
    await user.type(await screen.findByLabelText('Last name'), 'Ben Salah');
    await user.type(screen.getByLabelText('First name'), 'Zoé');
    await user.click(screen.getByRole('button', { name: 'Register the patient' }));
    const warning = await screen.findByTestId('possible-duplicates');
    expect(warning).toHaveTextContent('same name and date of birth · same phone');
    expect(within(warning).getByRole('link', { name: 'Open this file' })).toHaveAttribute(
      'href',
      `#/patients/${ID}`,
    );
    // Correcting the form withdraws the warning: it must be checked again.
    await user.type(screen.getByLabelText('First name'), 'e');
    expect(screen.queryByTestId('possible-duplicates')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Register the patient' }));
    await user.click(
      await screen.findByRole('button', { name: 'This is another person: register' }),
    );
    expect(await screen.findByTestId('patient-file')).toBeInTheDocument();
    expect(bridge.patients.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ lastName: 'Ben Salah', firstName: 'Zoée' }),
      { confirmedNew: true },
    );
    expect(screen.getByText('Patient registered, file A-00001.')).toBeInTheDocument();
  });

  it('suggests a guardian for a minor without requiring one', async () => {
    const { user } = await open('#/patients/new');
    const birth = await screen.findByLabelText('Date of birth');
    expect(screen.queryByTestId('guardian-prompt')).not.toBeInTheDocument();
    await user.type(birth, `${new Date().getFullYear() - 5}-01-01`);
    expect(screen.getByTestId('guardian-prompt')).toBeInTheDocument();
    await user.type(screen.getByLabelText("Responsible person's name"), 'Parent');
    expect(screen.queryByTestId('guardian-prompt')).not.toBeInTheDocument();
  });
});

describe('patient file', () => {
  it('shows the file and saves an edit based on the version that was read', async () => {
    const { bridge, user } = await open(`#/patients/${ID}`);
    const file = await screen.findByTestId('patient-file');
    expect(file).toHaveTextContent('CIN 01234567');
    expect(file).toHaveTextContent('Private scheme');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Patients');

    await user.click(screen.getByRole('link', { name: 'Edit' }));
    const city = await screen.findByLabelText('City');
    expect(city).toHaveValue('Sousse');
    await user.clear(city);
    await user.type(city, 'Sfax');
    bridge.patients.update = vi.fn(() => fail('stale_version'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/changed in the meantime/)).toHaveAttribute('role', 'alert');
    expect(city).toHaveValue('Sfax');

    bridge.patients.update = vi.fn(() => ok({ ...PATIENT, city: 'Sfax', version: 4 }));
    bridge.patients.get = vi.fn(() => ok({ ...PATIENT, city: 'Sfax', version: 4 }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByTestId('patient-file')).toHaveTextContent('Sfax'));
    expect(bridge.patients.update).toHaveBeenCalledWith(
      ID,
      3,
      expect.objectContaining({ city: 'Sfax', fileNumber: 'A-00001' }),
    );
  });

  it('explains when the patient does not exist', async () => {
    const { bridge } = await open('#/patients');
    await screen.findByTestId('patient-list');
    bridge.patients.get = vi.fn(() => fail('patient_not_found'));
    window.location.hash = `#/patients/${ID}`;
    const alert = await screen.findByText('This patient cannot be found.');
    expect(alert).toHaveAttribute('role', 'alert');
  });
});
