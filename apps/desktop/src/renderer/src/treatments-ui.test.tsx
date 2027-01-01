// @vitest-environment jsdom
/** Treatments done, on the patient file (T4.7). Synthetic data only. */
import { clinicDateKey, createI18n } from '@dcm/i18n';
import { fdi, millimes, type Role, type ToothNotation } from '@dcm/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { PatientInputSchema, type PatientView } from '../../shared/patients';
import type { PlanView } from '../../shared/plans';
import type { ProcedureView } from '../../shared/procedures';
import type { TreatmentView } from '../../shared/treatments';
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
const names = { nameFr: 'Couronne', nameAr: 'تاج', nameEn: 'Crown' };
const PROCEDURE: ProcedureView = {
  ...names,
  ...{ id: id('d1'), category: 'prosthetics', code: null, cnamCode: null, version: 1 },
  feeMillimes: millimes(450_000),
};
const item = (last: string, doneOn: string | null) => ({
  ...names,
  ...{ id: id(last), procedureId: id('d2'), phase: 1, tooth: fdi(16), doneOn },
  surfaces: ['M' as const],
  feeMillimes: millimes(400_000),
});
const PLAN: PlanView = {
  ...{ id: id('c1'), title: 'Option A', status: 'accepted', optionGroup: 'g', version: 2 },
  ...{ createdAt: AT, createdBy: null, statusChanged: null },
  accepted: { at: AT, totalMillimes: millimes(800_000) },
  items: [item('e1', null), item('e2', '2026-01-09')],
};
const treatment = (last: number, over: Partial<TreatmentView> = {}): TreatmentView => ({
  ...names,
  ...{ id: id(`f${last}`), tooth: fdi(16), surfaces: ['O'], feeMillimes: millimes(62_500) },
  ...{ performedOn: '2026-01-10', performedBy: 'Dr Test', visitAt: AT, planTitle: 'Option A' },
  ...{ recordedAt: AT, recordedBy: 'Assistant', withdrawn: null },
  ...over,
});
const DENTISTS = [
  { id: id('a1'), displayName: 'Dr One' },
  { id: id('a2'), displayName: 'Dr Two' },
];

async function open(
  treatments: TreatmentView[] | 'error',
  {
    role = 'dentist',
    dentists = DENTISTS,
    toothNotation = 'fdi',
  }: { role?: Role; dentists?: typeof DENTISTS; toothNotation?: ToothNotation } = {},
) {
  window.location.hash = `#/patients/${PATIENT.id}`;
  const view = activeView([role], { language: 'en', theme: 'light', toothNotation });
  const bridge = installBridge(view);
  bridge.patients.get = vi.fn(() => ok(PATIENT));
  bridge.treatments.list = vi.fn(() =>
    treatments === 'error' ? fail('internal') : ok(treatments),
  );
  bridge.treatments.procedures = vi.fn(() => ok([PROCEDURE]));
  bridge.plans.list = vi.fn(() => ok([PLAN]));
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
const openForm = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: 'Record a treatment' }));
  return within(await screen.findByRole('form', { name: 'Record a treatment' }));
};

describe('treatments done', () => {
  it('say what, where, when, by whom and for how much', async () => {
    await open([treatment(1)]);
    const row = await screen.findByTestId('treatment');
    expect(row).toHaveTextContent('Crown');
    expect(row).toHaveTextContent('Tooth 16, upper right first molar (occlusal)');
    expect(row).toHaveTextContent('By Dr Test · recorded by Assistant');
    expect(row).toHaveTextContent('plan "Option A"');
    expect(row).toHaveTextContent('62.500');
  });

  it('take over what the accepted plan says, and offer only what is not done', async () => {
    const { bridge, user } = await open([]);
    bridge.treatments.record = vi.fn(() => ok([treatment(1)]));
    const form = await openForm(user);
    const planned = within(form.getByRole('group', { name: 'Accepted plan: Option A' }));
    expect(planned.getAllByRole('option')).toHaveLength(1);
    await user.selectOptions(form.getByLabelText('Procedure'), id('e1'));
    expect(form.getByLabelText('Fee')).toHaveValue('400,000');
    expect(form.getByLabelText('mesial')).toBeChecked();

    // Two dentists: one has to be chosen.
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(await form.findByText('This field is required.')).toBeInTheDocument();
    expect(bridge.treatments.record).not.toHaveBeenCalled();
    await user.selectOptions(form.getByLabelText('Dentist'), 'Dr Two');
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(await screen.findByTestId('treatment')).toBeInTheDocument();
    expect(bridge.treatments.record).toHaveBeenCalledExactlyOnceWith(PATIENT.id, {
      procedureId: id('d2'),
      planItemId: id('e1'),
      tooth: 16,
      surfaces: ['M'],
      feeMillimes: 400_000,
      performedOn: clinicDateKey(new Date()),
      performedBy: id('a2'),
    });
    // The list comes from the write.
    expect(bridge.treatments.list).toHaveBeenCalledTimes(1);
  });

  it('number the teeth as the user wants, in the order of the notation', async () => {
    const { user } = await open([treatment(1)], { toothNotation: 'universal' });
    expect(await screen.findByTestId('treatment')).toHaveTextContent('Tooth 3, upper right first');
    const form = await openForm(user);
    const group = within(form.getByLabelText('Tooth')).getByRole('group', { name: /permanent/i });
    const teeth = within(group).getAllByRole<HTMLOptionElement>('option');
    expect(teeth.map((o) => o.text.split(' ')[0])).toEqual(
      Array.from({ length: 32 }, (_, i) => String(i + 1)),
    );
    // The value stays an FDI code.
    expect(teeth[2]!.value).toBe('16');
  });

  it('take the usual fee of a procedure outside the plan, and the only dentist', async () => {
    const { bridge, user } = await open([], { dentists: DENTISTS.slice(0, 1) });
    bridge.treatments.record = vi.fn(() => fail('performer_unavailable'));
    const form = await openForm(user);
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(form.getByLabelText('Procedure')).toBeInvalid();
    await user.selectOptions(form.getByLabelText('Procedure'), id('d1'));
    expect(form.getByLabelText('Fee')).toHaveValue('450,000');
    await user.clear(form.getByLabelText('Fee'));
    await user.type(form.getByLabelText('Fee'), '4x');
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(form.getByLabelText('Fee')).toBeInvalid();
    expect(bridge.treatments.record).not.toHaveBeenCalled();
    await user.clear(form.getByLabelText('Fee'));
    await user.click(form.getByRole('button', { name: 'Save' }));
    // Refused: the form stays, with the reason.
    expect(await form.findByText(/no longer has an active account/)).toBeInTheDocument();
    const [, input] = vi.mocked(bridge.treatments.record).mock.calls[0]!;
    expect(input).toMatchObject({
      procedureId: id('d1'),
      planItemId: null,
      feeMillimes: null,
      performedBy: id('a1'),
    });
  });

  it('are cancelled with a reason, and stay in the list', async () => {
    const { bridge, user } = await open([treatment(1)]);
    bridge.treatments.withdraw = vi.fn(() =>
      ok([treatment(1, { withdrawn: { at: AT, by: 'Dr Test', reason: 'Wrong file' } })]),
    );
    await user.click(await screen.findByRole('button', { name: /^Cancel the treatment: Crown/ }));
    const form = within(screen.getByRole('form', { name: /^Cancel the treatment/ }));
    await user.click(form.getByRole('button', { name: 'Cancel this treatment' }));
    expect(form.getByLabelText('Reason for cancelling')).toBeInvalid();
    expect(bridge.treatments.withdraw).not.toHaveBeenCalled();
    await user.type(form.getByLabelText('Reason for cancelling'), 'Wrong file');
    await user.click(form.getByRole('button', { name: 'Cancel this treatment' }));
    expect(await screen.findByText(/Cancelled on .*: Wrong file/)).toBeInTheDocument();
    expect(bridge.treatments.withdraw).toHaveBeenCalledExactlyOnceWith(id('f1'), 'Wrong file');
    expect(screen.queryByRole('button', { name: /^Cancel the treatment/ })).toBeNull();
  });

  it('show the last five until the older ones are asked for', async () => {
    const { user } = await open([1, 2, 3, 4, 5, 6, 7].map((n) => treatment(n)));
    expect(await screen.findAllByTestId('treatment')).toHaveLength(5);
    await user.click(screen.getByRole('button', { name: 'Show 2 older treatments' }));
    expect(screen.getAllByTestId('treatment')).toHaveLength(7);
  });

  it('are read only for an assistant without the option', async () => {
    await open([treatment(1)], { role: 'assistant' });
    const card = await screen.findByTestId('treatments');
    await within(card).findByTestId('treatment');
    expect(within(card).queryAllByRole('button')).toEqual([]);
  });

  it('are not loaded for reception', async () => {
    const { bridge } = await open([treatment(1)], { role: 'receptionist' });
    await screen.findByTestId('patient-file');
    await waitFor(() => expect(bridge.appointments.ofPatient).toHaveBeenCalled());
    expect(screen.queryByTestId('treatments')).toBeNull();
    expect(bridge.treatments.list).not.toHaveBeenCalled();
  });

  it('say when they cannot be loaded', async () => {
    await open('error');
    const card = await screen.findByTestId('treatments');
    expect(await within(card).findByText('An unexpected error occurred.')).toBeInTheDocument();
    expect(within(card).queryByRole('button')).toBeNull();
  });
});
