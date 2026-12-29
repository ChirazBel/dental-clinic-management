// @vitest-environment jsdom
/** Medical history and allergies on the patient file (T3.4). Synthetic data only. */
import { createI18n } from '@dcm/i18n';
import type { Role } from '@dcm/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AllergyView, MedicalProfileView, MedicalRecordView } from '../../shared/medical';
import { PatientInputSchema, type PatientView } from '../../shared/patients';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge, ok } from './test-bridge';

const ID = '01900000-0000-7000-8000-0000000000b1';
const AT = '2026-12-21T09:00:00.000Z';
const PATIENT: PatientView = {
  ...PatientInputSchema.parse({ lastName: 'Ben Exemple', firstName: 'Zoé', sex: 'female' }),
  id: ID,
  fileNumber: 'A-00001',
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  mergedFiles: [],
};
const ALLERGY: AllergyView = {
  id: '01900000-0000-7000-8000-0000000000c1',
  substance: 'Pénicilline',
  reaction: 'Urticaire',
  severity: 'anaphylaxis',
  recordedAt: AT,
  recordedBy: 'Dr Test',
  ended: null,
  version: 1,
};
const PROFILE: MedicalProfileView = {
  id: '01900000-0000-7000-8000-0000000000d1',
  conditions: { diabetes: 'yes', epilepsy: 'no' },
  conditionDetails: null,
  medications: 'Metformine',
  pregnancy: null,
  smoking: 'never',
  otherNotes: null,
  noKnownAllergies: false,
  recordedAt: AT,
  recordedBy: 'Dr Test',
};
const NOTHING: MedicalRecordView = {
  allergyStatus: 'not_recorded',
  allergies: [],
  profile: null,
  toReview: [],
};
const RECORD: MedicalRecordView = {
  allergyStatus: 'recorded',
  allergies: [ALLERGY],
  profile: PROFILE,
  toReview: [],
};

beforeEach(() => {
  document.documentElement.removeAttribute('dir');
});

async function open(
  record: MedicalRecordView | 'error',
  { path = '', role = 'dentist' }: { path?: string; role?: Role } = {},
) {
  window.location.hash = `#/patients/${ID}${path}`;
  const view = activeView([role], { language: 'en', theme: 'light' });
  const bridge = installBridge(view);
  bridge.patients.get = vi.fn(() => ok(PATIENT));
  bridge.medical.get = vi.fn(() => (record === 'error' ? fail('internal') : ok(record)));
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

describe('allergy banner', () => {
  it.each(['', '/edit', '/medical'])('stays above the file (view "%s")', async (path) => {
    await open(RECORD, { path });
    const banner = await screen.findByTestId('allergy-banner');
    expect(banner).toHaveTextContent('Pénicilline · Anaphylaxis · Urticaire');
  });

  it('tells "none known" from "not recorded"', async () => {
    await open(NOTHING);
    expect(await screen.findByTestId('allergy-banner')).toHaveTextContent(
      'Allergies not recorded: ask the patient.',
    );
  });

  it('does not list a withdrawn allergy, which stays in the record', async () => {
    const ended = { at: AT, by: 'Dr Test', reason: 'ruled_out' as const };
    await open({ ...NOTHING, allergies: [{ ...ALLERGY, ended }] });
    expect(await screen.findByTestId('allergy-banner')).not.toHaveTextContent('Pénicilline');
    expect(screen.getByTestId('allergies')).toHaveTextContent('Ruled out after checking');
  });

  it('warns when allergies cannot be loaded', async () => {
    await open('error');
    expect(await screen.findByText(/Allergies could not be loaded/)).toBeInTheDocument();
    expect(screen.queryByTestId('allergy-banner')).not.toBeInTheDocument();
    expect(screen.queryByTestId('medical-history')).not.toBeInTheDocument();
  });
});

describe('access', () => {
  it('never requests clinical data for a receptionist', async () => {
    const { bridge } = await open(RECORD, { role: 'receptionist' });
    expect(await screen.findByTestId('patient-file')).toBeInTheDocument();
    expect(screen.queryByTestId('allergy-banner')).not.toBeInTheDocument();
    expect(screen.queryByTestId('medical-history')).not.toBeInTheDocument();
    expect(bridge.medical.get).not.toHaveBeenCalled();
  });

  it('is read-only for an assistant without the option', async () => {
    await open(RECORD, { role: 'assistant' });
    expect(await screen.findByTestId('medical-history')).toHaveTextContent('Diabetes');
    expect(screen.queryByRole('button', { name: /Withdraw/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add an allergy' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Update' })).not.toBeInTheDocument();
  });
});

describe('allergies', () => {
  it('adds one after checking the form, then refreshes the banner', async () => {
    const { bridge, user } = await open(NOTHING);
    await user.click(await screen.findByRole('button', { name: 'Add an allergy' }));
    const form = screen.getByRole('form', { name: 'Add an allergy' });
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(within(form).getAllByText('This field is required.')).toHaveLength(2);

    bridge.medical.addAllergy = vi.fn(() => ok(RECORD));
    bridge.medical.get = vi.fn(() => ok(RECORD));
    await user.type(within(form).getByLabelText('Substance'), 'Pénicilline');
    await user.selectOptions(within(form).getByLabelText('Severity'), 'anaphylaxis');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(bridge.medical.addAllergy).toHaveBeenCalledWith(ID, {
      substance: 'Pénicilline',
      reaction: '',
      severity: 'anaphylaxis',
    });
    await waitFor(() =>
      expect(screen.getByTestId('allergy-banner')).toHaveTextContent('Pénicilline'),
    );
  });

  it('withdraws one only with a reason', async () => {
    const { bridge, user } = await open(RECORD);
    bridge.medical.endAllergy = vi.fn(() => ok(NOTHING));
    await user.click(await screen.findByRole('button', { name: 'Withdraw allergy: Pénicilline' }));
    expect(bridge.medical.endAllergy).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Recorded by mistake' }));
    expect(bridge.medical.endAllergy).toHaveBeenCalledWith(ALLERGY.id, 1, 'entered_in_error');
  });
});

describe('medical questionnaire', () => {
  it('starts from the latest answers and saves a version based on it', async () => {
    const { bridge, user } = await open(RECORD, { path: '/medical' });
    const diabetes = await screen.findByRole('group', { name: 'Diabetes' });
    expect(within(diabetes).getByRole('radio', { name: 'Yes' })).toBeChecked();
    await user.click(within(diabetes).getByRole('radio', { name: 'Not asked' }));
    const pacemaker = screen.getByRole('group', { name: 'Pacemaker or defibrillator' });
    expect(within(pacemaker).getByRole('radio', { name: 'Not asked' })).toBeChecked();
    await user.click(within(pacemaker).getByRole('radio', { name: 'Yes' }));
    // Allergies are on file: "none known" cannot be ticked.
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    const saved: MedicalRecordView = {
      ...RECORD,
      profile: { ...PROFILE, id: ID, medications: 'Nouveau traitement' },
    };
    bridge.medical.save = vi.fn(() => ok(saved));
    bridge.medical.get = vi.fn(() => ok(saved));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(bridge.medical.save).toHaveBeenCalledWith(
      ID,
      PROFILE.id,
      expect.objectContaining({
        conditions: { epilepsy: 'no', pacemaker: 'yes' },
        medications: 'Metformine',
        noKnownAllergies: false,
      }),
    );
    // The file shows what was just saved, not what was loaded before.
    await waitFor(() =>
      expect(screen.getByTestId('medical-history')).toHaveTextContent('Nouveau traitement'),
    );
  });

  const RETIRED = 'Blood-borne infection (hepatitis B or C, HIV)';
  const HEPATITIS = 'Hepatitis B or C, or another blood-borne infection (other than HIV)';

  it('asks about HIV on its own, and no longer the question that mixed it with hepatitis', async () => {
    const { bridge, user } = await open(NOTHING, { path: '/medical' });
    const hiv = await screen.findByRole('group', { name: 'HIV (AIDS)' });
    expect(within(hiv).getByRole('radio', { name: 'Not asked' })).toBeChecked();
    expect(screen.getByRole('group', { name: HEPATITIS })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: RETIRED })).not.toBeInTheDocument();
    await user.click(within(hiv).getByRole('radio', { name: 'No' }));
    bridge.medical.save = vi.fn(() => ok(RECORD));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(bridge.medical.save).toHaveBeenCalledWith(
      ID,
      null,
      expect.objectContaining({ conditions: { hiv: 'no' } }),
    );
  });

  it('still shows an earlier answer to the retired question, which can be corrected', async () => {
    const { bridge, user } = await open(
      { ...RECORD, profile: { ...PROFILE, conditions: { blood_borne_infection: 'yes' } } },
      { path: '/medical' },
    );
    const retired = await screen.findByRole('group', { name: RETIRED });
    expect(within(retired).getByRole('radio', { name: 'Yes' })).toBeChecked();
    const hiv = screen.getByRole('group', { name: 'HIV (AIDS)' });
    expect(within(hiv).getByRole('radio', { name: 'Not asked' })).toBeChecked();
    await user.click(within(retired).getByRole('radio', { name: 'Not asked' }));
    expect(retired).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    const history = await screen.findByTestId('medical-history');
    expect(history).toHaveTextContent(RETIRED);
    expect(history).toHaveTextContent('HIV (AIDS)');
    expect(bridge.medical.save).not.toHaveBeenCalled();
  });

  it('reloads the record when leaving without saving, e.g. after it changed meanwhile', async () => {
    const { bridge, user } = await open(NOTHING, { path: '/medical' });
    await screen.findByRole('button', { name: 'Save' });
    bridge.medical.get = vi.fn(() => ok(RECORD));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.getByTestId('allergy-banner')).toHaveTextContent('Pénicilline'),
    );
  });

  it('refuses an empty questionnaire and shows a refusal without losing the answers', async () => {
    const { bridge, user } = await open(NOTHING, { path: '/medical' });
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(screen.getByText('Answer at least one question before saving.')).toBeInTheDocument();
    expect(bridge.medical.save).not.toHaveBeenCalled();
    await user.click(screen.getByRole('checkbox'));
    bridge.medical.save = vi.fn(() => fail('stale_version'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/changed in the meantime|has changed|modified/i)).toBeVisible();
    expect(screen.getByRole('checkbox')).toBeChecked();
  });

  it('shows the earlier versions on request', async () => {
    const { bridge, user } = await open(RECORD);
    const earlier = { ...PROFILE, id: ID, medications: 'Ancien traitement' };
    bridge.medical.versions = vi.fn(() => ok([PROFILE, earlier]));
    await user.click(await screen.findByRole('button', { name: 'Earlier versions' }));
    const versions = await screen.findByTestId('medical-versions');
    expect(within(versions).getByText('Ancien traitement')).toBeInTheDocument();
    expect(within(versions).queryByText('Metformine')).not.toBeInTheDocument();
  });
});
