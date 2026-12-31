// @vitest-environment jsdom
/** Treatment plans of a patient (T4.5). Synthetic data only. */
import { createI18n } from '@dcm/i18n';
import { fdi, millimes, type Role } from '@dcm/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { PatientInputSchema, type PatientView } from '../../shared/patients';
import type { PlanItemView, PlanView } from '../../shared/plans';
import type { ProcedureView } from '../../shared/procedures';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge, ok } from './test-bridge';

const ID = '01900000-0000-7000-8000-0000000000b1';
const AT = '2026-01-10T09:00:00.000Z';
const PATIENT: PatientView = {
  ...PatientInputSchema.parse({ lastName: 'Ben Exemple', firstName: 'Zoé' }),
  id: ID,
  fileNumber: 'A-00001',
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  mergedFiles: [],
};
const PROCEDURE: ProcedureView = {
  id: '01900000-0000-7000-8000-0000000000d1',
  nameFr: 'Couronne',
  nameAr: 'تاج',
  nameEn: 'Crown',
  category: 'prosthetics',
  code: null,
  cnamCode: null,
  feeMillimes: millimes(450_000),
  version: 1,
};
const item = (last: number, over: Partial<PlanItemView> = {}): PlanItemView => ({
  id: `01900000-0000-7000-8000-0000000000e${last}`,
  procedureId: PROCEDURE.id,
  nameFr: 'Couronne',
  nameAr: 'تاج',
  nameEn: 'Crown',
  phase: 1,
  tooth: null,
  surfaces: [],
  feeMillimes: millimes(62_500),
  doneOn: null,
  ...over,
});
const plan = (last: number, over: Partial<PlanView> = {}): PlanView => ({
  id: `01900000-0000-7000-8000-0000000000c${last}`,
  title: `Plan ${last}`,
  status: 'draft',
  optionGroup: 'group',
  items: [item(1)],
  createdAt: AT,
  createdBy: 'Dr Test',
  statusChanged: null,
  accepted: null,
  version: 3,
  ...over,
});

async function open(
  plans: PlanView[] | 'error',
  {
    path = '/plans',
    role = 'dentist',
    language = 'en',
  }: { path?: string; role?: Role; language?: 'en' | 'ar' } = {},
) {
  window.location.hash = `#/patients/${ID}${path}`;
  const view = activeView([role], { language, theme: 'light' });
  const bridge = installBridge(view);
  bridge.patients.get = vi.fn(() => ok(PATIENT));
  bridge.plans.list = vi.fn(() => (plans === 'error' ? fail('internal') : ok(plans)));
  bridge.plans.procedures = vi.fn(() => ok([PROCEDURE]));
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
const card = (name: string) => screen.findByRole('group', { name });

describe('treatment plans', () => {
  it('show phases, teeth in words, subtotals and the estimate', async () => {
    await open([
      plan(1, {
        items: [
          item(1, { tooth: fdi(16), surfaces: ['M', 'O'] }),
          item(2, { phase: 3, feeMillimes: millimes(100) }),
        ],
      }),
    ]);
    const shown = await card('Plan 1');
    expect(shown).toHaveTextContent('Tooth 16, upper right first molar (mesial, occlusal)');
    expect(within(shown).getByRole('region', { name: 'Phase 1' })).toHaveTextContent('62.500');
    expect(within(shown).getByRole('region', { name: 'Phase 3' })).toHaveTextContent('0.100');
    expect(within(shown).getByTestId('plan-total')).toHaveTextContent('62.600');
    expect(screen.getByTestId('allergy-banner')).toBeInTheDocument();
  });

  it('write a new plan with the usual fee, a tooth and its surfaces', async () => {
    const { bridge, user } = await open([]);
    bridge.plans.create = vi.fn(() => ok([plan(1, { title: 'Bridge' })]));
    await user.click(await screen.findByRole('button', { name: 'New plan' }));
    const form = screen.getByRole('form', { name: 'New plan' });
    await user.selectOptions(await within(form).findByLabelText('Procedure'), 'Crown');
    await user.click(within(form).getByRole('button', { name: 'Add to the plan' }));
    const row = within(within(form).getByRole('group', { name: 'Crown' }));
    await user.selectOptions(row.getByLabelText('Tooth'), '16');
    await user.click(row.getByLabelText('occlusal'));
    await user.click(row.getByLabelText('mesial'));
    // An incisor has no occlusal surface.
    await user.selectOptions(row.getByLabelText('Tooth'), '11');
    await user.selectOptions(row.getByLabelText('Phase'), '2');
    expect(within(form).getByTestId('form-total')).toHaveTextContent('450.000');

    // Nothing is sent without a title, or with an amount that cannot be read.
    await user.clear(row.getByLabelText('Fee'));
    await user.type(row.getByLabelText('Fee'), '4x');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByText('This field is required.')).toBeInTheDocument();
    expect(row.getByLabelText('Fee')).toBeInvalid();
    await user.clear(row.getByLabelText('Fee'));
    await user.type(row.getByLabelText('Fee'), '400,5');
    await user.type(within(form).getByLabelText('Title of the plan'), 'Bridge');
    expect(bridge.plans.create).not.toHaveBeenCalled();
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await card('Bridge')).toBeInTheDocument();
    expect(bridge.plans.create).toHaveBeenCalledExactlyOnceWith(
      ID,
      {
        title: 'Bridge',
        items: [
          {
            id: null,
            procedureId: PROCEDURE.id,
            phase: 2,
            tooth: 11,
            surfaces: ['M'],
            feeMillimes: 400_500,
          },
        ],
      },
      null,
    );
    // The list comes from the write.
    expect(bridge.plans.list).toHaveBeenCalledTimes(1);
  });

  it('copy a plan into another option, and edit a draft in place', async () => {
    const { bridge, user } = await open([plan(1)]);
    const answer = [plan(2, { title: 'Other' }), plan(1)];
    bridge.plans.create = vi.fn(() => ok(answer));
    bridge.plans.update = vi.fn(() => ok(answer));
    await user.click(
      await screen.findByRole('button', { name: 'Propose another option than: Plan 1' }),
    );
    await user.type(screen.getByLabelText('Title of the plan'), 'Other');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByRole('region', { name: '2 options to choose from' }),
    ).toBeInTheDocument();
    const [patient, input, optionOf] = vi.mocked(bridge.plans.create).mock.calls[0]!;
    expect([patient, optionOf, input.items[0]!.id]).toEqual([ID, plan(1).id, null]);

    await user.click(screen.getByRole('button', { name: 'Edit the plan: Plan 1' }));
    await user.click(screen.getByRole('button', { name: 'Remove from the plan: Crown' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(bridge.plans.update).toHaveBeenCalledExactlyOnceWith(plan(1).id, 3, {
        title: 'Plan 1',
        items: [],
      }),
    );
  });

  it('ask before recording what the patient accepts, then show the date and amount', async () => {
    const { bridge, user } = await open([plan(1), plan(2)]);
    bridge.plans.setStatus = vi.fn(() =>
      ok([
        plan(1, {
          status: 'accepted',
          statusChanged: { at: AT, by: 'Dr Test' },
          accepted: { at: AT, totalMillimes: millimes(62_500) },
        }),
        plan(2, { status: 'declined', statusChanged: { at: AT, by: 'Dr Test' } }),
      ]),
    );
    const first = within(await card('Plan 1'));
    await user.click(first.getByRole('button', { name: 'The patient accepts' }));
    expect(bridge.plans.setStatus).not.toHaveBeenCalled();
    expect(first.getByText(/other options that are still drafts/)).toBeInTheDocument();
    await user.click(first.getByRole('button', { name: 'Record acceptance' }));
    expect(await first.findByText(/Accepted by the patient on .*62\.500/)).toBeInTheDocument();
    expect(bridge.plans.setStatus).toHaveBeenCalledExactlyOnceWith(plan(1).id, 3, 'accepted');
    expect(first.queryByRole('button', { name: /^Edit/ })).toBeNull();
    expect(await card('Plan 2')).toHaveTextContent('Declined');
  });

  it('cannot be accepted while a fee is open, and say why', async () => {
    await open([plan(1, { items: [item(1, { feeMillimes: null })] })]);
    const shown = within(await card('Plan 1'));
    expect(shown.getByText(/1 procedure has no fee yet/)).toBeInTheDocument();
    expect(shown.queryByRole('button', { name: 'The patient accepts' })).toBeNull();
    expect(shown.getByRole('button', { name: 'Not chosen' })).toBeEnabled();
  });

  it('show a refusal, and load the plans again', async () => {
    const { bridge, user } = await open([plan(1)]);
    bridge.plans.setStatus = vi.fn(() => fail('stale_version'));
    await user.click(await screen.findByRole('button', { name: 'Not chosen' }));
    expect(await screen.findByText(/changed in the meantime/)).toBeInTheDocument();
    await waitFor(() => expect(bridge.plans.list).toHaveBeenCalledTimes(2));
  });

  it('are read only for an assistant, without any button', async () => {
    await open([plan(1)], { role: 'assistant' });
    const shown = await card('Plan 1');
    expect(within(shown).queryAllByRole('button')).toEqual([]);
    expect(screen.queryByRole('button', { name: 'New plan' })).toBeNull();
  });

  it('are out of reach for reception', async () => {
    const { bridge } = await open([plan(1)], { role: 'receptionist' });
    await waitFor(() => expect(window.location.hash).toBe('#/patients'));
    expect(bridge.plans.list).not.toHaveBeenCalled();
  });

  it('are summed up on the patient file, in Arabic too', async () => {
    await open([plan(1, { status: 'accepted' }), plan(2)], { path: '', language: 'ar' });
    const summary = await screen.findByTestId('plans-card');
    await waitFor(() => expect(summary).toHaveTextContent('خطتان.'));
    expect(summary).toHaveTextContent('الخطة المقبولة: Plan 1');
  });

  it('say when they cannot be loaded', async () => {
    await open('error');
    expect(await screen.findByText('An unexpected error occurred.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New plan' })).toBeNull();
  });
});
