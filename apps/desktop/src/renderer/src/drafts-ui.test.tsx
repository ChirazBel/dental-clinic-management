// @vitest-environment jsdom
/** Drafts of notes and examinations (T4.9). Synthetic data only. */
import { createI18n } from '@dcm/i18n';
import type { Role } from '@dcm/shared';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { DraftView } from '../../shared/drafts';
import type { ExamView } from '../../shared/exams';
import type { NoteView } from '../../shared/notes';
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
const note = (last: string): NoteView => ({
  ...{ id: id(last), body: `Note ${last}`, writtenAt: AT, writtenBy: 'Dr One' },
  ...{ visitAt: null, amendments: [], withdrawn: false },
});
const EXAM: ExamView = {
  id: id('e1'),
  current: {
    ...{ id: id('e2'), complaint: 'Invented pain', extraoral: null, softTissues: null },
    ...{ periodontal: null, occlusion: null, conclusion: null, hygiene: null },
    ...{ examinedOn: '2026-01-10', examinedBy: DENTIST, visitAt: null },
    ...{ recordedAt: AT, recordedBy: 'Dr One' },
  },
  ...{ earlier: [], withdrawn: null },
};
const NOTE_DRAFT: DraftView = {
  ...{ form: 'note', targetId: PATIENT.id, body: 'Half a note', appointmentId: null, savedAt: AT },
};
const TYPED = {
  ...{ complaint: 'Other pain', extraoral: '', softTissues: '', periodontal: '', occlusion: '' },
  ...{ conclusion: '', hygiene: 'fair' as const, examinedOn: '2026-01-09', examinedBy: DENTIST.id },
};

async function open(
  drafts: DraftView[] | 'error',
  { notes = [], exams = [], role = 'dentist' as Role }: Partial<Options> = {},
) {
  window.location.hash = `#/patients/${PATIENT.id}`;
  const view = activeView([role], { language: 'en', theme: 'light' });
  const bridge = installBridge(view);
  bridge.patients.get = vi.fn(() => ok(PATIENT));
  bridge.notes.list = vi.fn(() => ok(notes));
  bridge.exams.list = vi.fn(() => ok(exams));
  bridge.drafts.list = vi.fn(() => (drafts === 'error' ? fail('internal') : ok(drafts)));
  bridge.appointments.practitioners = vi.fn(() => ok([DENTIST]));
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
interface Options {
  notes: NoteView[];
  exams: ExamView[];
  role: Role;
}
const newNote = async () => within(await screen.findByRole('form', { name: 'New note' }));

describe('drafts', () => {
  it('are kept while typing and when the page goes away, and erased with the text', async () => {
    const { bridge, user } = await open([]);
    await user.click(await screen.findByRole('button', { name: 'New note' }));
    const text = (await newNote()).getByLabelText('Text');
    expect(bridge.drafts.save).not.toHaveBeenCalled();
    await user.type(text, 'Half');
    const kept = { form: 'note', targetId: PATIENT.id, appointmentId: null };
    // The timer alone, without leaving the field.
    await waitFor(
      () => expect(bridge.drafts.save).toHaveBeenLastCalledWith({ ...kept, body: 'Half' }),
      { timeout: 5000 },
    );
    await user.clear(text);
    await user.tab();
    await waitFor(() =>
      expect(bridge.drafts.discard).toHaveBeenCalledWith({ form: 'note', targetId: PATIENT.id }),
    );
    await user.type(text, 'Again');
    // What a lock does: the page is taken away.
    cleanup();
    await waitFor(() =>
      expect(bridge.drafts.save).toHaveBeenLastCalledWith({ ...kept, body: 'Again' }),
    );
  });

  it('fill in the form again, and give way to the saved note', async () => {
    const { bridge, user } = await open([NOTE_DRAFT]);
    const form = await newNote();
    expect(form.getByLabelText('Text')).toHaveValue('Half a note');
    expect(form.getByTestId('draft-notice')).toHaveTextContent(/^Draft of 10 Jan 2026.*restored/);
    bridge.notes.add = vi
      .fn()
      .mockImplementationOnce(() => fail('internal'))
      .mockImplementation(() => ok([note('c1')]));
    await user.type(form.getByLabelText('Text'), ' more');
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(await form.findByText('An unexpected error occurred.')).toBeInTheDocument();
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(await screen.findByTestId('note')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'New note' })).toBeNull();
    // Nothing is kept after the note: the main process erased the draft with it.
    const calls = vi.mocked(bridge.drafts.save).mock.invocationCallOrder;
    const added = vi.mocked(bridge.notes.add).mock.invocationCallOrder.at(-1)!;
    expect(calls.every((order) => order < added)).toBe(true);
    await user.click(screen.getByRole('button', { name: 'New note' }));
    expect((await newNote()).getByLabelText('Text')).toHaveValue('');
  });

  it('are erased by Cancel', async () => {
    const { bridge, user } = await open([NOTE_DRAFT]);
    await user.click((await newNote()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('form', { name: 'New note' })).toBeNull();
    await waitFor(() =>
      expect(bridge.drafts.discard).toHaveBeenCalledExactlyOnceWith({
        ...{ form: 'note', targetId: PATIENT.id },
      }),
    );
    expect(bridge.drafts.save).not.toHaveBeenCalled();
  });

  it('of an amendment open at their note, even an older one', async () => {
    const notes = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'].map(note);
    const draft = { form: 'amendment', targetId: id('c7'), body: 'Wrong', kind: 'correction' };
    await open([{ ...draft, savedAt: AT } as DraftView], { notes });
    const items = await screen.findAllByTestId('note');
    expect(items).toHaveLength(6);
    const last = within(items.at(-1)!);
    expect(last.getByText('Note c7')).toBeInTheDocument();
    expect(last.getByRole('radio', { name: 'Correction' })).toBeChecked();
    expect(last.getByLabelText('Text')).toHaveValue('Wrong');
  });

  it('of an examination restore every field', async () => {
    await open([{ form: 'exam', targetId: PATIENT.id, ...TYPED, savedAt: AT }]);
    const form = within(await screen.findByRole('form', { name: 'New examination' }));
    expect(form.getByLabelText('Reason for the visit')).toHaveValue('Other pain');
    expect(form.getByLabelText('Oral hygiene')).toHaveValue('fair');
    expect(form.getByLabelText('Date of the examination')).toHaveValue('2026-01-09');
    await waitFor(() => expect(form.getByLabelText('Dentist')).toHaveDisplayValue('Dr One'));
  });

  it('of a correction stay that of the version that was read', async () => {
    const draft: DraftView = {
      ...{ form: 'correction', targetId: EXAM.id, baseId: id('e1') },
      ...{ ...TYPED, savedAt: AT },
    };
    const { bridge, user } = await open([draft], { exams: [EXAM] });
    bridge.exams.correct = vi.fn(() => fail('stale_version'));
    const form = within(await screen.findByRole('form', { name: /^Correct the examination/ }));
    const button = form.getByRole('button', { name: 'Save' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(await form.findByText(/changed in the meantime/)).toBeInTheDocument();
    expect(bridge.exams.correct).toHaveBeenCalledWith(EXAM.id, id('e1'), expect.anything());
    expect(form.getByLabelText('Reason for the visit')).toHaveValue('Other pain');
  });

  it('say when the text is not being kept', async () => {
    const { bridge, user } = await open([]);
    bridge.drafts.save = vi.fn(() => fail('internal'));
    await user.click(await screen.findByRole('button', { name: 'New note' }));
    const form = await newNote();
    await user.type(form.getByLabelText('Text'), 'Half');
    await user.tab();
    expect(await form.findByText(/could not be kept as a draft/)).toBeInTheDocument();
  });

  it('do not hide the notes when they cannot be loaded', async () => {
    await open('error', { notes: [note('c1')] });
    expect(await screen.findByText('Note c1')).toBeInTheDocument();
    const card = within(screen.getByTestId('notes'));
    expect(card.getByText('Your drafts could not be loaded.')).toBeInTheDocument();
  });

  it('are not asked for by those who may only read', async () => {
    const { bridge } = await open([NOTE_DRAFT], { notes: [note('c1')], role: 'assistant' });
    expect(await screen.findByText('Note c1')).toBeInTheDocument();
    expect(bridge.drafts.list).not.toHaveBeenCalled();
    expect(screen.queryByRole('form', { name: 'New note' })).toBeNull();
  });
});
