// @vitest-environment jsdom
/** Clinical examinations on the patient file (T4.6). Synthetic data only. */
import { clinicDateKey, createI18n } from '@dcm/i18n';
import type { Role } from '@dcm/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ExamVersion, ExamView } from '../../shared/exams';
import { PatientInputSchema, type PatientView } from '../../shared/patients';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge, ok } from './test-bridge';

const id = (last: string) => `01900000-0000-7000-8000-0000000000${last}`;
const AT = '2026-01-10T09:00:00.000Z';
const PATIENT: PatientView = {
  ...PatientInputSchema.parse({ lastName: 'Ben Exemple', firstName: 'Zoé' }),
  ...{ id: id('b1'), fileNumber: 'A-00001', version: 1 },
  ...{ createdAt: AT, updatedAt: AT, mergedFiles: [] },
};
const DENTIST = { id: id('a1'), displayName: 'Dr One' };
const version = (last: string, over: Partial<ExamVersion> = {}): ExamVersion => ({
  ...{ id: id(last), complaint: 'Invented pain', extraoral: null, softTissues: null },
  ...{ periodontal: 'Line 1\nLine 2', occlusion: null, conclusion: null, hygiene: 'fair' },
  ...{ examinedOn: '2026-01-10', examinedBy: DENTIST, visitAt: AT },
  ...{ recordedAt: AT, recordedBy: 'Assistant' },
  ...over,
});
const exam = (last: string, over: Partial<ExamView> = {}): ExamView => ({
  ...{ id: id(last), current: version(last), earlier: [], withdrawn: null },
  ...over,
});

async function open(exams: ExamView[] | 'error', role: Role = 'dentist', dentists = [DENTIST]) {
  window.location.hash = `#/patients/${PATIENT.id}`;
  const view = activeView([role], { language: 'en', theme: 'light' });
  const bridge = installBridge(view);
  bridge.patients.get = vi.fn(() => ok(PATIENT));
  bridge.exams.list = vi.fn(() => (exams === 'error' ? fail('internal') : ok(exams)));
  bridge.appointments.practitioners = vi.fn(() => ok(dentists));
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
const save = async () => {
  const button = screen.getByRole('button', { name: 'Save' });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
};

describe('clinical examinations', () => {
  it('show what was filled in, by whom and at which visit', async () => {
    await open([exam('e1')]);
    const shown = await screen.findByTestId('exam');
    expect(shown).toHaveTextContent('Examination of 10 Jan 2026');
    expect(shown).toHaveTextContent('By Dr One · recorded by Assistant · appointment at');
    expect(within(shown).getByText('Reason for the visit')).toBeInTheDocument();
    expect(within(shown).getByText('Fair')).toBeInTheDocument();
    expect(within(shown).queryByText('Conclusion')).toBeNull();
  });

  it('are recorded with at least one section, for today and the only dentist', async () => {
    const { bridge, user } = await open([]);
    bridge.exams.record = vi.fn(() => ok([exam('e1')]));
    await user.click(await screen.findByRole('button', { name: 'New examination' }));
    await user.click(await save());
    expect(await screen.findByText('Fill in at least one section.')).toBeInTheDocument();
    expect(bridge.exams.record).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Reason for the visit'), 'Invented pain');
    await user.selectOptions(screen.getByLabelText('Oral hygiene'), 'Poor');
    await user.click(await save());
    expect(await screen.findByTestId('exam')).toBeInTheDocument();
    expect(bridge.exams.record).toHaveBeenCalledExactlyOnceWith(PATIENT.id, {
      ...{ complaint: 'Invented pain', extraoral: '', softTissues: '', periodontal: '' },
      ...{ occlusion: '', conclusion: '', hygiene: 'poor' },
      examinedOn: clinicDateKey(new Date()),
      examinedBy: DENTIST.id,
    });
    // The list comes from the write.
    expect(bridge.exams.list).toHaveBeenCalledTimes(1);
  });

  it('are corrected from what was written, by a dentist who may have left', async () => {
    const { bridge, user } = await open([exam('e1')], 'dentist', []);
    const corrected = exam('e1', {
      current: version('e2', { complaint: 'Other pain' }),
      earlier: [version('e1')],
    });
    bridge.exams.correct = vi
      .fn()
      .mockImplementationOnce(() => fail('stale_version'))
      .mockImplementation(() => ok([corrected]));
    await user.click(
      await screen.findByRole('button', { name: 'Correct the examination of 10 Jan 2026' }),
    );
    expect(screen.getByLabelText('Dentist')).toHaveDisplayValue('Dr One');
    const complaint = screen.getByLabelText('Reason for the visit');
    expect(complaint).toHaveValue('Invented pain');
    await user.clear(complaint);
    await user.type(complaint, 'Other pain');
    await user.click(await save());
    // Refused: the text stays in the form.
    expect(await screen.findByText(/changed in the meantime/)).toBeInTheDocument();
    expect(complaint).toHaveValue('Other pain');
    await user.click(await save());
    const shown = await screen.findByTestId('exam');
    expect(bridge.exams.correct).toHaveBeenLastCalledWith(
      id('e1'),
      id('e1'),
      expect.objectContaining({ complaint: 'Other pain', periodontal: 'Line 1\nLine 2' }),
    );
    expect(shown).toHaveTextContent('Corrected on');
    expect(within(shown).getByText('Invented pain')).not.toBeVisible();
    await user.click(within(shown).getByText('Show the previous version'));
    expect(within(shown).getByText('Invented pain')).toBeVisible();
  });

  it('are cancelled with a reason, then hidden but readable', async () => {
    const { bridge, user } = await open([exam('e1')]);
    bridge.exams.withdraw = vi.fn(() =>
      ok([exam('e1', { withdrawn: { at: AT, by: null, reason: 'Wrong file' } })]),
    );
    await user.click(await screen.findByRole('button', { name: /^Cancel the examination/ }));
    await user.type(screen.getByLabelText('Reason for cancelling'), 'Wrong file');
    await user.click(screen.getByRole('button', { name: 'Cancel this examination' }));
    expect(await screen.findByText(/^Cancelled on .*: Wrong file$/)).toBeInTheDocument();
    expect(bridge.exams.withdraw).toHaveBeenCalledExactlyOnceWith(id('e1'), 'Wrong file');
    expect(screen.getByText('Invented pain')).not.toBeVisible();
    expect(screen.queryByRole('button', { name: /^Correct the examination/ })).toBeNull();
  });

  it('show the last two until the older ones are asked for', async () => {
    const { user } = await open(['e1', 'e2', 'e3'].map((last) => exam(last)));
    expect(await screen.findAllByTestId('exam')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Show 1 older examination' }));
    expect(screen.getAllByTestId('exam')).toHaveLength(3);
  });

  it('are read only for an assistant without the option', async () => {
    await open([exam('e1')], 'assistant');
    const card = await screen.findByTestId('exams');
    await within(card).findByTestId('exam');
    expect(within(card).queryAllByRole('button')).toEqual([]);
  });

  it('are not loaded for reception', async () => {
    const { bridge } = await open([exam('e1')], 'receptionist');
    await screen.findByTestId('patient-file');
    await waitFor(() => expect(bridge.appointments.ofPatient).toHaveBeenCalled());
    expect(screen.queryByTestId('exams')).toBeNull();
    expect(bridge.exams.list).not.toHaveBeenCalled();
  });

  it('say when they cannot be loaded', async () => {
    await open('error');
    const card = await screen.findByTestId('exams');
    expect(await within(card).findByText('An unexpected error occurred.')).toBeInTheDocument();
    expect(within(card).queryByRole('button')).toBeNull();
  });
});
