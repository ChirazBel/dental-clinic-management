// @vitest-environment jsdom
/** Merging two files of a patient, on screen (T3.10). Synthetic data only. */
import { createI18n } from '@dcm/i18n';
import type { Role } from '@dcm/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MedicalProfileView, MedicalRecordView } from '../../shared/medical';
import { PatientInputSchema, type MergedFile, type PatientView } from '../../shared/patients';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge, ok } from './test-bridge';

const AT = '2026-12-21T09:00:00.000Z';
const id = (n: number) => `01900000-0000-7000-8000-0000000000b${n}`;
const file = (n: number, input: Record<string, unknown>): PatientView => ({
  ...PatientInputSchema.parse({ lastName: 'Ben Exemple', firstName: 'Zoé', ...input }),
  id: id(n),
  fileNumber: `A-0000${n}`,
  version: n,
  createdAt: AT,
  updatedAt: AT,
  mergedFiles: [],
});
const FIRST = file(1, { birthDate: '1990-05-01', phonePrimary: '00 000 001', city: 'Tunis' });
const SECOND = file(2, { birthDate: '1990-05-01', phonePrimary: '00 000 002' });
const { mergedFiles: _none, ...SECOND_FIELDS } = SECOND;
const MERGED: MergedFile = { ...SECOND_FIELDS, mergedAt: AT, mergedBy: 'Dr Test' };
const PROFILE: MedicalProfileView = {
  id: id(9),
  conditions: { diabetes: 'yes' },
  conditionDetails: null,
  medications: 'Metformine',
  pregnancy: null,
  smoking: null,
  otherNotes: null,
  noKnownAllergies: false,
  recordedAt: AT,
  recordedBy: 'Dr Test',
};

beforeEach(() => {
  document.documentElement.removeAttribute('dir');
});

async function open(
  path: string,
  {
    role = 'dentist',
    files = [FIRST, SECOND],
    record,
    language = 'en',
  }: {
    role?: Role;
    files?: PatientView[];
    record?: MedicalRecordView;
    language?: 'en' | 'ar';
  } = {},
) {
  window.location.hash = `#/patients/${id(1)}${path}`;
  const view = activeView([role], { language, theme: 'light' });
  const bridge = installBridge(view);
  bridge.patients.get = vi.fn((wanted: string) => {
    const found = files.find((f) => f.id === wanted);
    return found ? ok(found) : fail('patient_not_found');
  });
  bridge.patients.duplicates = vi.fn(() =>
    ok([{ ...SECOND, reasons: ['name_birth_date' as const] }]),
  );
  if (record) bridge.medical.get = vi.fn(() => ok(record));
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

describe('merging two files', () => {
  it('compares a similar file, then merges it into the one that is kept', async () => {
    const { bridge, user } = await open('');
    await user.click(await screen.findByRole('link', { name: 'Merge a duplicate' }));
    await user.click(await screen.findByRole('button', { name: 'Compare with file A-00002' }));

    const table = await screen.findByTestId('comparison');
    expect(within(table).getByRole('row', { name: /^Phone Different/ })).toHaveTextContent(
      /00 000 001.*00 000 002/,
    );
    expect(within(table).getByRole('row', { name: /^City/ })).toHaveTextContent(
      'TunisNot recorded',
    );
    expect(screen.queryByText(/two different people/)).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Keep A-00001' })).toBeChecked();
    expect(bridge.patients.merge).not.toHaveBeenCalled();

    // The other one can be kept instead.
    await user.click(screen.getByRole('radio', { name: 'Keep A-00002' }));
    const merged = { ...SECOND, mergedFiles: [] };
    bridge.patients.merge = vi.fn(() => ok(merged));
    await user.click(screen.getByRole('button', { name: 'Merge A-00001 into A-00002' }));
    expect(bridge.patients.merge).toHaveBeenCalledExactlyOnceWith({
      kept: { id: id(2), version: 2 },
      duplicate: { id: id(1), version: 1 },
    });
    expect(await screen.findByTestId('patient-file')).toHaveTextContent('A-00002');
    expect(window.location.hash).toBe(`#/patients/${id(2)}`);
  });

  it('warns when the two files may be different people, and shows a refusal', async () => {
    const other = { ...SECOND, birthDate: '1961-02-03' };
    const { bridge, user } = await open('/merge', { files: [FIRST, other] });
    await user.click(await screen.findByRole('button', { name: 'Compare with file A-00002' }));
    expect(await screen.findByText(/may be two different people/)).toHaveRole('alert');
    bridge.patients.merge = vi.fn(() => fail('stale_version'));
    await user.click(screen.getByRole('button', { name: 'Merge A-00002 into A-00001' }));
    expect(await screen.findByText(/changed in the meantime/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Merge A-00002 into A-00001' })).toBeEnabled();
  });

  it('finds another file by search, but not the same one', async () => {
    const { bridge, user } = await open('/merge');
    bridge.patients.search = vi.fn(() => ok({ patients: [FIRST, SECOND], hasMore: false }));
    await user.type(await screen.findByRole('searchbox'), 'zoe');
    const list = await screen.findByTestId('patient-suggestions');
    await user.click(within(list).getByRole('button', { name: /A-00001/ }));
    expect(screen.getByText(/This is the same file/)).toHaveRole('alert');
    await user.click(within(list).getByRole('button', { name: /A-00002/ }));
    expect(await screen.findByTestId('comparison')).toBeInTheDocument();
  });

  it('proposes to keep the file that already has merged files', async () => {
    const { user } = await open('/merge', {
      files: [FIRST, { ...SECOND, mergedFiles: [{ ...MERGED, id: id(3) }] }],
    });
    await user.click(await screen.findByRole('button', { name: 'Compare with file A-00002' }));
    expect(await screen.findByRole('radio', { name: 'Keep A-00002' })).toBeChecked();
  });

  it('is proposed to dentists only', async () => {
    const { bridge } = await open('/merge', { role: 'receptionist' });
    expect(await screen.findByLabelText('Search for a patient')).toBeInTheDocument();
    expect(bridge.patients.duplicates).not.toHaveBeenCalled();
  });
});

describe('a file with merged files', () => {
  const KEPT = { ...FIRST, mergedFiles: [MERGED] };

  it('shows the details that differ, and separates the file after a question', async () => {
    const { bridge, user } = await open('', { files: [KEPT] });
    const card = await screen.findByTestId('merged-files');
    expect(card).toHaveTextContent('A-00002');
    expect(card).toHaveTextContent('00 000 002');
    // The same date of birth is not repeated.
    expect(card).not.toHaveTextContent('1990');

    bridge.patients.separate = vi.fn(() => ok(FIRST));
    await user.click(within(card).getByRole('button', { name: 'Separate file A-00002' }));
    expect(card).toHaveTextContent('will stay in A-00001');
    expect(bridge.patients.separate).not.toHaveBeenCalled();
    bridge.patients.get = vi.fn(() => ok(FIRST));
    await user.click(within(card).getByRole('button', { name: 'Separate the files' }));
    expect(bridge.patients.separate).toHaveBeenCalledExactlyOnceWith(id(2), 2);
    expect(await screen.findByText('File A-00002 is separate again.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('merged-files')).not.toBeInTheDocument());
  });

  it('shows them to reception, which cannot merge or separate', async () => {
    await open('', { files: [KEPT], role: 'receptionist' });
    expect(await screen.findByTestId('merged-files')).toHaveTextContent('00 000 002');
    expect(screen.queryByRole('button', { name: /Separate/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Merge a duplicate' })).not.toBeInTheDocument();
  });

  it('asks to review the medical answers of the other file, on the file and in the form', async () => {
    const record: MedicalRecordView = {
      allergyStatus: 'not_recorded',
      allergies: [],
      profile: { ...PROFILE, id: id(8), conditions: { diabetes: 'no' }, medications: null },
      toReview: [PROFILE],
    };
    const { user } = await open('', { files: [KEPT], record });
    expect(await screen.findByTestId('answers-to-review')).toHaveTextContent('Metformine');
    await user.click(screen.getByRole('link', { name: 'Update' }));
    expect(await screen.findByRole('form', { name: 'Medical history' })).toContainElement(
      screen.getByTestId('answers-to-review'),
    );
  });

  it('is complete in Arabic', async () => {
    await open('', { files: [KEPT], language: 'ar' });
    expect(await screen.findByTestId('merged-files')).toHaveTextContent('الملفات المدمجة');
  });
});
