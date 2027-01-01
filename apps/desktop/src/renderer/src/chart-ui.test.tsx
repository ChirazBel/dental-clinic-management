// @vitest-environment jsdom
/** Dental chart of a patient (T4.1, T4.3). Synthetic data only. */
import { createI18n } from '@dcm/i18n';
import { fdi, type Role, type ToothNotation } from '@dcm/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FindingView } from '../../shared/chart';
import { PatientInputSchema, type PatientView } from '../../shared/patients';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge, ok } from './test-bridge';

const ID = '01900000-0000-7000-8000-0000000000b1';
const AT = '2026-01-10T09:00:00.000Z';
const LATER = '2026-02-10T09:00:00.000Z';
const PATIENT: PatientView = {
  ...PatientInputSchema.parse({
    lastName: 'Ben Exemple',
    firstName: 'Zoé',
    birthDate: '1990-01-01',
  }),
  id: ID,
  fileNumber: 'A-00001',
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  mergedFiles: [],
};
const finding = (last: number, change: Partial<FindingView>): FindingView => ({
  id: `01900000-0000-7000-8000-0000000000c${last}`,
  tooth: fdi(16),
  condition: 'caries',
  surfaces: ['M', 'O'],
  recordedAt: AT,
  recordedBy: 'Dr Test',
  ended: null,
  version: 1,
  ...change,
});
const CARIES = finding(1, {});
const HISTORY = [
  finding(1, { ended: { at: LATER, by: 'Dr Test', reason: 'replaced' }, version: 2 }),
  finding(2, { condition: 'restoration', recordedAt: LATER }),
];

beforeEach(() => {
  document.documentElement.removeAttribute('dir');
});

async function open(
  findings: FindingView[] | 'error',
  {
    path = '/chart',
    role = 'dentist',
    language = 'en',
    toothNotation = 'fdi',
  }: {
    path?: string;
    role?: Role;
    language?: 'en' | 'ar';
    toothNotation?: ToothNotation;
  } = {},
) {
  window.location.hash = `#/patients/${ID}${path}`;
  const view = activeView([role], { language, theme: 'light', toothNotation });
  const bridge = installBridge(view);
  bridge.patients.get = vi.fn(() => ok(PATIENT));
  bridge.chart.get = vi.fn(() => (findings === 'error' ? fail('internal') : ok(findings)));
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
const teeth = async () => within(await screen.findByTestId('odontogram')).getAllByRole('button');
const tooth = (name: RegExp) => screen.findByRole('button', { name });

describe('chart', () => {
  it('says each tooth and its findings in words, under the allergy banner', async () => {
    await open([CARIES]);
    expect(await teeth()).toHaveLength(32);
    expect(
      await tooth(/^Tooth 16, upper right first molar: Caries \(mesial, occlusal\)$/),
    ).toBeInTheDocument();
    expect(await tooth(/^Tooth 38, .*: no finding recorded$/)).toBeInTheDocument();
    expect(screen.getByTestId('allergy-banner')).toBeInTheDocument();
  });

  it('is one stop of the Tab key, and the arrows move inside it', async () => {
    const { user } = await open([CARIES]);
    const stops = (await teeth()).filter((b) => b.tabIndex === 0);
    expect(stops).toHaveLength(1);
    stops[0]!.focus();
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(await tooth(/^Tooth 16/)).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(await tooth(/^Tooth 46/)).toHaveFocus();
    await user.keyboard('{ArrowUp}{Enter}');
    expect(await tooth(/^Tooth 16/)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('tooth')).toHaveTextContent('Caries (mesial, occlusal)');
  });

  it('keeps the same picture in Arabic, where left stays left', async () => {
    const { user } = await open([], { language: 'ar' });
    expect(await screen.findByTestId('odontogram')).toHaveAttribute('dir', 'ltr');
    (await tooth(/16/)).focus();
    await user.keyboard('{ArrowLeft}');
    expect(await tooth(/17/)).toHaveFocus();
  });

  it('shows the teeth of the age, and never leaves a finding out of sight unsaid', async () => {
    const { user } = await open([finding(1, { tooth: fdi(55) })]);
    // An adult who kept a primary tooth: both dentitions.
    expect(await teeth()).toHaveLength(52);
    await user.click(screen.getByRole('radio', { name: 'Permanent' }));
    expect(await teeth()).toHaveLength(32);
    expect(screen.getByText('1 finding is on a tooth that is not shown.')).toBeInTheDocument();
  });

  it('shows a past day, read only', async () => {
    const { user } = await open(HISTORY);
    await user.click(await tooth(/^Tooth 16, .*: Filling/));
    expect(screen.getByRole('form', { name: 'Record a finding' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Show the chart on'), '2026-01-15');
    expect(await tooth(/^Tooth 16, .*: Caries/)).toBeInTheDocument();
    expect(screen.getByText(/as it was on 15 January 2026/)).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Record a finding' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Close finding/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to today' }));
    expect(await tooth(/^Tooth 16, .*: Filling/)).toBeInTheDocument();
  });

  it('lists the whole history, with who and why', async () => {
    await open(HISTORY);
    const rows = within(await screen.findByTestId('chart-history')).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent('16Filling (mesial, occlusal)');
    expect(rows[1]).toHaveTextContent('Current');
    expect(rows[2]).toHaveTextContent('Replaced by another finding');
    expect(rows[2]).toHaveTextContent('Dr Test');
  });

  it('says when it cannot be loaded, instead of an empty chart', async () => {
    await open('error');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('odontogram')).not.toBeInTheDocument();
  });
});

describe('recording', () => {
  const form = () => within(screen.getByRole('form', { name: 'Record a finding' }));

  it('asks for the faces, and closes the caries that was treated', async () => {
    const { bridge, user } = await open([CARIES]);
    bridge.chart.record = vi.fn(() => ok(HISTORY));
    await user.click(await tooth(/^Tooth 16/));
    await user.click(form().getByRole('button', { name: 'Save' }));
    expect(form().getByRole('alert')).toHaveTextContent('Choose a finding.');
    await user.selectOptions(form().getByLabelText('Finding'), 'restoration');
    await user.click(form().getByRole('button', { name: 'Save' }));
    expect(form().getByRole('alert')).toHaveTextContent('Choose at least one surface.');
    expect(bridge.chart.record).not.toHaveBeenCalled();
    await user.click(form().getByLabelText('occlusal'));
    await user.click(form().getByLabelText('mesial'));
    await user.click(form().getByLabelText('Caries (mesial, occlusal)'));
    await user.click(form().getByRole('button', { name: 'Save' }));
    expect(bridge.chart.record).toHaveBeenCalledWith(ID, {
      tooth: 16,
      condition: 'restoration',
      surfaces: ['M', 'O'],
      replaces: [{ id: CARIES.id, version: 1 }],
    });
    await waitFor(() => expect(bridge.chart.get).toHaveBeenCalledTimes(2));
  });

  it('says beforehand which findings a missing tooth closes', async () => {
    const { bridge, user } = await open([CARIES]);
    bridge.chart.record = vi.fn(() => fail('stale_version'));
    await user.click(await tooth(/^Tooth 16/));
    await user.selectOptions(form().getByLabelText('Finding'), 'missing');
    const closing = form().getByRole('checkbox', { name: /Caries.*will be closed/ });
    expect(closing).toBeChecked();
    expect(closing).toBeDisabled();
    await user.click(form().getByRole('button', { name: 'Save' }));
    expect(bridge.chart.record).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ surfaces: [], replaces: [{ id: CARIES.id, version: 1 }] }),
    );
    expect(await form().findByRole('alert')).toBeInTheDocument();
    // The tooth is read again, to show what changed.
    await waitFor(() => expect(bridge.chart.get).toHaveBeenCalledTimes(2));
  });

  it('closes a finding with a reason', async () => {
    const { bridge, user } = await open([CARIES]);
    bridge.chart.end = vi.fn(() => ok([]));
    await user.click(await tooth(/^Tooth 16/));
    await user.click(screen.getByRole('button', { name: /^Close finding: Caries/ }));
    await user.click(screen.getByRole('button', { name: 'Recorded by mistake' }));
    expect(bridge.chart.end).toHaveBeenCalledWith(CARIES.id, 1, 'entered_in_error');
  });

  it('says why a finding could not be closed, and reads the tooth again', async () => {
    const { bridge, user } = await open([CARIES]);
    bridge.chart.end = vi.fn(() => fail('stale_version'));
    await user.click(await tooth(/^Tooth 16/));
    bridge.chart.get = vi.fn(() => ok([]));
    await user.click(screen.getByRole('button', { name: /^Close finding: Caries/ }));
    await user.click(screen.getByRole('button', { name: 'No longer present' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(await tooth(/^Tooth 16, .*: no finding recorded$/)).toBeInTheDocument();
  });
});

describe('access', () => {
  it('is read-only for an assistant without the option', async () => {
    const { user } = await open([CARIES], { role: 'assistant' });
    await user.click(await tooth(/^Tooth 16/));
    expect(screen.getByTestId('tooth')).toHaveTextContent('Caries');
    expect(screen.queryByRole('form', { name: 'Record a finding' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Close finding/ })).not.toBeInTheDocument();
  });

  it.each(['', '/chart'])('is never requested for a receptionist (view "%s")', async (path) => {
    const { bridge } = await open([CARIES], { role: 'receptionist', path });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument());
    expect(screen.queryByTestId('chart-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('odontogram')).not.toBeInTheDocument();
    expect(bridge.chart.get).not.toHaveBeenCalled();
  });

  it('is summed up on the patient file', async () => {
    await open([...HISTORY, finding(3, { condition: 'crown', surfaces: [] })], { path: '' });
    const card = await screen.findByTestId('chart-card');
    await waitFor(() => expect(card).toHaveTextContent('1 tooth with a current finding.'));
    expect(within(card).getByRole('link', { name: 'Open the chart' })).toHaveAttribute(
      'href',
      `#/patients/${ID}/chart`,
    );
  });

  it.each([
    ['universal', 'Universal (American) numbering', '3', '1'],
    ['palmer', 'Palmer numbering', 'UR6', 'UR8'],
  ] as const)('numbers teeth in the %s notation', async (toothNotation, name, number, first) => {
    const { bridge, user } = await open([CARIES], { toothNotation });
    bridge.chart.record = vi.fn(() => ok([CARIES]));
    expect((await teeth())[0]).toHaveTextContent(new RegExp(`^${first}$`));
    expect(screen.getByText(new RegExp(name.replace(/[()]/g, '\\$&')))).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', {
        name: `Tooth ${number}, upper right first molar: Caries (mesial, occlusal)`,
      }),
    );
    expect(within(screen.getByTestId('tooth')).getByText(`Tooth ${number}`)).toBeInTheDocument();
    expect(
      within(screen.getByTestId('chart-history')).getByRole('rowheader', { name: number }),
    ).toBeInTheDocument();
    // What is sent stays an FDI code.
    await user.selectOptions(screen.getByLabelText('Finding'), 'Crown');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(bridge.chart.record).toHaveBeenCalledWith(ID, expect.objectContaining({ tooth: 16 })),
    );
  });
});
