// @vitest-environment jsdom
/** Clinical notes on the patient file (T4.4). Synthetic data only. */
import { createI18n } from '@dcm/i18n';
import type { Role } from '@dcm/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AppointmentView } from '../../shared/appointments';
import type { NoteView } from '../../shared/notes';
import { PatientInputSchema, type PatientView } from '../../shared/patients';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge, ok } from './test-bridge';

const ID = '01900000-0000-7000-8000-0000000000b1';
const AT = '2026-12-21T09:00:00.000Z';
const PATIENT: PatientView = {
  ...PatientInputSchema.parse({ lastName: 'Ben Exemple', firstName: 'Zoé' }),
  id: ID,
  fileNumber: 'A-00001',
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  mergedFiles: [],
};
const NOTE: NoteView = {
  id: '01900000-0000-7000-8000-0000000000c1',
  body: 'Soin de la dent 16',
  writtenAt: AT,
  writtenBy: 'Dr Test',
  visitAt: AT,
  amendments: [],
  withdrawn: false,
};
const visit = (last: number, startsAt: string, status: AppointmentView['status']) =>
  ({
    id: `01900000-0000-7000-8000-0000000000d${last}`,
    patient: PATIENT,
    practitioner: { id: ID, displayName: 'Dr Test' },
    type: null,
    startsAt,
    endsAt: startsAt,
    status,
    cancelReason: null,
    notes: null,
    version: 1,
  }) as unknown as AppointmentView;

async function open(notes: NoteView[] | 'error', role: Role = 'dentist') {
  window.location.hash = `#/patients/${ID}`;
  const view = activeView([role], { language: 'en', theme: 'light' });
  const bridge = installBridge(view);
  bridge.patients.get = vi.fn(() => ok(PATIENT));
  bridge.notes.list = vi.fn(() => (notes === 'error' ? fail('internal') : ok(notes)));
  const today = new Date();
  today.setUTCHours(10, 0, 0, 0);
  const days = (n: number) => new Date(today.getTime() + n * 86_400_000).toISOString();
  bridge.appointments.ofPatient = vi.fn(() =>
    ok({
      upcoming: [visit(1, days(0), 'arrived'), visit(2, days(3), 'scheduled')],
      history: [visit(3, days(-7), 'completed'), visit(4, days(-9), 'no_show')],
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
  return { bridge, user: userEvent.setup() };
}
const card = async () => within(await screen.findByTestId('notes'));

describe('clinical notes', () => {
  it('are shown with author, visit and corrections, below the note', async () => {
    const correction = {
      id: '01900000-0000-7000-8000-0000000000c2',
      kind: 'correction' as const,
      body: 'Dent 26',
      writtenAt: AT,
      writtenBy: 'Dr Autre',
    };
    await open([{ ...NOTE, amendments: [correction] }]);
    const note = await screen.findByTestId('note');
    expect(note).toHaveTextContent(
      /Dr Test.*Visit of.*Soin de la dent 16.*Correction.*Dr Autre.*Dent 26/,
    );
  });

  it('are written about the visit of today, or another one that took place', async () => {
    const { bridge, user } = await open([]);
    bridge.notes.add = vi.fn(() => ok([NOTE]));
    await user.click(await (await card()).findByRole('button', { name: 'New note' }));
    const form = within(screen.getByRole('form', { name: 'New note' }));
    const select = await form.findByLabelText('Visit');
    expect(select).toHaveValue('01900000-0000-7000-8000-0000000000d1');
    expect(within(select).getAllByRole('option')).toHaveLength(3);

    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(form.getByLabelText('Text')).toHaveAttribute('aria-invalid', 'true');
    expect(bridge.notes.add).not.toHaveBeenCalled();

    await user.type(form.getByLabelText('Text'), 'Bilan');
    await user.selectOptions(select, '');
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(bridge.notes.add).toHaveBeenCalledWith(ID, { body: 'Bilan', appointmentId: null });
    await waitFor(() =>
      expect(screen.queryByRole('form', { name: 'New note' })).not.toBeInTheDocument(),
    );
  });

  // On a slower computer, a withdrawal sent just after a new note reached the note before it.
  it('are up to date as soon as the form closes', async () => {
    const { bridge, user } = await open([NOTE]);
    const added = { ...NOTE, id: '01900000-0000-7000-8000-0000000000c3', body: 'Bilan' };
    bridge.notes.add = vi.fn(() => ok([added, NOTE]));
    bridge.notes.amend = vi.fn(() => ok([{ ...added, withdrawn: true }, NOTE]));
    await user.click(await (await card()).findByRole('button', { name: 'New note' }));
    // Any reload would be late.
    bridge.notes.list = vi.fn(() => new Promise<never>(() => undefined));
    await user.type(await screen.findByLabelText('Text'), 'Bilan');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('form')).not.toBeInTheDocument());
    expect(screen.getAllByTestId('note')[0]).toHaveTextContent('Bilan');

    await user.click(screen.getAllByRole('button', { name: /^Add to or correct/ })[0]!);
    await user.type(screen.getByLabelText('Text'), 'Mauvais dossier');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('form')).not.toBeInTheDocument());
    expect(bridge.notes.amend).toHaveBeenCalledWith(added.id, expect.anything());
    expect(screen.getAllByTestId('note')[0]).toHaveTextContent('Note withdrawn');
  });

  it('keeps what was typed when saving fails', async () => {
    const { bridge, user } = await open([]);
    bridge.notes.add = vi.fn(() => fail('visit_unavailable'));
    await user.click(await (await card()).findByRole('button', { name: 'New note' }));
    const form = within(screen.getByRole('form', { name: 'New note' }));
    await user.type(form.getByLabelText('Text'), 'Bilan');
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(await form.findByRole('alert')).toHaveTextContent('This visit is no longer available');
    expect(form.getByLabelText('Text')).toHaveValue('Bilan');
  });

  it('are corrected or withdrawn, never edited', async () => {
    const { bridge, user } = await open([NOTE]);
    bridge.notes.amend = vi.fn(() => ok([NOTE]));
    await user.click(await screen.findByRole('button', { name: /^Add to or correct the note of/ }));
    const form = within(screen.getByRole('form', { name: /^Add to or correct/ }));
    expect(form.getByLabelText('Text')).toHaveValue('');
    await user.click(form.getByRole('radio', { name: 'Withdrawal of the note' }));
    await user.type(form.getByLabelText('Reason for the withdrawal'), 'Mauvais dossier');
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(bridge.notes.amend).toHaveBeenCalledWith(NOTE.id, {
      kind: 'withdrawal',
      body: 'Mauvais dossier',
    });
  });

  it('hides the text of a withdrawn note until it is asked for', async () => {
    await open([{ ...NOTE, withdrawn: true }]);
    expect(await screen.findByText('Note withdrawn')).toBeInTheDocument();
    expect(screen.getByText(NOTE.body)).not.toBeVisible();
    expect(screen.queryByRole('button', { name: /^Add to or correct/ })).not.toBeInTheDocument();
  });

  it('shows the last ones first, the others on request', async () => {
    const { user } = await open(
      Array.from({ length: 7 }, (_, i) => ({
        ...NOTE,
        id: `01900000-0000-7000-8000-0000000000e${i}`,
      })),
    );
    expect(await screen.findAllByTestId('note')).toHaveLength(5);
    await user.click(screen.getByRole('button', { name: 'Show 2 older notes' }));
    expect(screen.getAllByTestId('note')).toHaveLength(7);
  });

  it('never says there is no note when they cannot be loaded', async () => {
    await open('error');
    const notes = await card();
    expect(await notes.findByRole('alert')).toBeInTheDocument();
    expect(notes.queryByText('No note.')).not.toBeInTheDocument();
    expect(notes.queryByRole('button', { name: 'New note' })).not.toBeInTheDocument();
  });

  it('are read-only for an assistant without the option', async () => {
    await open([NOTE], 'assistant');
    expect(await screen.findByTestId('note')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New note' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Add to or correct/ })).not.toBeInTheDocument();
  });

  it('are never requested for a receptionist', async () => {
    const { bridge } = await open([NOTE], 'receptionist');
    expect(await screen.findByTestId('patient-file')).toBeInTheDocument();
    expect(screen.queryByTestId('notes')).not.toBeInTheDocument();
    expect(bridge.notes.list).not.toHaveBeenCalled();
  });
});
