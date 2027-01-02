// @vitest-environment jsdom
/** Patient documents on the patient file (T3.6). Synthetic data only. */
import { createI18n, type Language } from '@dcm/i18n';
import type { Role } from '@dcm/shared';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentView } from '../../shared/documents';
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
const XRAY: DocumentView = {
  id: '01900000-0000-7000-8000-0000000000e1',
  patientId: ID,
  category: 'xray_panoramic',
  title: 'Contrôle inventé',
  capturedOn: '2026-12-01',
  type: 'image/png',
  size: 2 * 1024 * 1024,
  addedAt: AT,
  addedBy: 'Dr Test',
  amendmentId: null,
  amended: null,
  withdrawn: null,
};
const LETTER: DocumentView = {
  ...XRAY,
  id: '01900000-0000-7000-8000-0000000000e2',
  category: 'referral',
  title: null,
  capturedOn: null,
  type: 'application/pdf',
  amendmentId: '01900000-0000-7000-8000-0000000000f1',
  amended: { at: AT, by: 'Dr Test' },
  withdrawn: { at: AT, by: 'Dr Test', reason: 'wrong_patient' },
};

beforeEach(() => {
  document.documentElement.removeAttribute('dir');
  URL.createObjectURL = vi.fn(() => 'blob:test');
  URL.revokeObjectURL = vi.fn();
});

async function open(
  documents: DocumentView[],
  {
    path = '',
    role = 'dentist',
    language = 'en',
  }: { path?: string; role?: Role; language?: Language } = {},
  customise: (bridge: ReturnType<typeof installBridge>) => void = () => {},
) {
  window.location.hash = `#/patients/${ID}${path}`;
  const view = activeView([role], { language, theme: 'light' });
  const bridge = installBridge(view);
  bridge.patients.get = vi.fn(() => ok(PATIENT));
  bridge.documents.list = vi.fn(() => ok(documents));
  bridge.documents.content = vi.fn(() =>
    ok({ type: 'image/png' as const, bytes: new Uint8Array([1]) }),
  );
  customise(bridge);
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

describe('documents on the patient file', () => {
  it('lists them with their category, dates and author, and marks the withdrawn ones', async () => {
    const { user } = await open([XRAY, LETTER]);
    const card = await screen.findByTestId('documents');
    const [xray, letter] = await within(card).findAllByRole('listitem');
    expect(xray).toHaveTextContent('Contrôle inventé');
    expect(xray).toHaveTextContent(/Panoramic X-ray · Dated .*Added on .*Dr Test · 2 MB/);
    expect(letter).toHaveTextContent(/Letter from a colleague/);
    expect(letter).toHaveTextContent(/Withdrawn on .*Wrong patient · Dr Test/);
    // A withdrawn document can still be opened, but not changed.
    expect(within(letter!).getByRole('link')).toBeInTheDocument();
    expect(within(letter!).queryByRole('button')).not.toBeInTheDocument();
    await user.selectOptions(within(card).getByLabelText('Category shown'), 'referral');
    expect(within(card).getAllByRole('listitem')).toHaveLength(1);
  });

  it('is never requested for a role without clinical documents', async () => {
    const { bridge } = await open([XRAY], { role: 'receptionist' });
    await screen.findByTestId('patient-file');
    expect(screen.queryByTestId('documents')).not.toBeInTheDocument();
    expect(bridge.documents.list).not.toHaveBeenCalled();
  });

  it('does not let that role open a document by its address either', async () => {
    const { bridge } = await open([XRAY], {
      role: 'receptionist',
      path: `/documents/${XRAY.id}`,
    });
    await waitFor(() => expect(window.location.hash).toBe('#/patients'));
    expect(bridge.documents.content).not.toHaveBeenCalled();
  });

  it('adds the chosen file once a category is given', async () => {
    const { bridge, user } = await open([]);
    const chosen = { handle: 'a'.repeat(32), fileName: 'radio.png', type: 'image/png', size: 900 };
    bridge.documents.choose = vi.fn(() => ok(chosen as never));
    bridge.documents.add = vi.fn(() => ok(XRAY));
    await user.click(await screen.findByRole('button', { name: 'Add a document' }));
    const form = await screen.findByRole('form', { name: 'Add a document' });
    expect(form).toHaveTextContent('radio.png');
    expect(form).toHaveTextContent(/original file stays where it is, unencrypted/);
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(within(form).getByLabelText('Category')).toBeInvalid();
    expect(bridge.documents.add).not.toHaveBeenCalled();
    await user.selectOptions(within(form).getByLabelText('Category'), 'photo');
    await user.type(within(form).getByLabelText('Title (optional)'), 'Sourire');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(bridge.documents.add).toHaveBeenCalledWith(ID, chosen.handle, {
        category: 'photo',
        title: 'Sourire',
        capturedOn: null,
      }),
    );
    expect(await screen.findByText('Document added.')).toBeInTheDocument();
    await waitFor(() => expect(bridge.documents.list).toHaveBeenCalledTimes(2));
  });

  it('explains why a file was refused', async () => {
    const { bridge, user } = await open([]);
    bridge.documents.choose = vi.fn(() => fail('document_too_large'));
    await user.click(await screen.findByRole('button', { name: 'Add a document' }));
    expect(await screen.findByText(/25 MB at most/)).toBeInTheDocument();
  });

  it('corrects and withdraws from the state on screen', async () => {
    const { bridge, user } = await open([{ ...XRAY, amendmentId: LETTER.amendmentId }]);
    bridge.documents.correct = vi.fn(() => fail('stale_version'));
    bridge.documents.withdraw = vi.fn(() => ok(LETTER));
    await user.click(
      await screen.findByRole('button', { name: 'Correct the description: Contrôle inventé' }),
    );
    const form = screen.getByRole('form');
    await user.clear(within(form).getByLabelText('Title (optional)'));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(bridge.documents.correct).toHaveBeenCalledWith(XRAY.id, LETTER.amendmentId, {
      category: 'xray_panoramic',
      title: null,
      capturedOn: '2026-12-01',
    });
    expect(await within(form).findByRole('alert')).toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: 'Cancel' }));
    await user.click(
      screen.getByRole('button', { name: 'Withdraw the document: Contrôle inventé' }),
    );
    await user.click(screen.getByRole('button', { name: 'Duplicate' }));
    expect(bridge.documents.withdraw).toHaveBeenCalledWith(
      XRAY.id,
      LETTER.amendmentId,
      'duplicate',
    );
  });

  it('shows the current state after a conflict, so that the change can be made again', async () => {
    const { bridge, user } = await open([XRAY]);
    const start = () =>
      user.click(screen.getByRole('button', { name: 'Withdraw the document: Contrôle inventé' }));
    bridge.documents.withdraw = vi.fn(() => fail('stale_version'));
    await screen.findByText('Contrôle inventé');
    await start();
    await user.click(screen.getByRole('button', { name: 'Duplicate' }));
    expect(await screen.findByText(/changed in the meantime/)).toBeInTheDocument();
    // Cancelling, as the message asks, shows the correction another user made.
    bridge.documents.list = vi.fn(() => ok([{ ...XRAY, amendmentId: LETTER.amendmentId }]));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/changed in the meantime/)).not.toBeInTheDocument();
    await waitFor(() => expect(bridge.documents.list).toHaveBeenCalled());
    bridge.documents.withdraw = vi.fn(() => ok(LETTER));
    await start();
    await user.click(screen.getByRole('button', { name: 'Duplicate' }));
    expect(bridge.documents.withdraw).toHaveBeenCalledWith(
      XRAY.id,
      LETTER.amendmentId,
      'duplicate',
    );
  });
});

describe('document viewer', () => {
  it('never puts the image on screen without its picture', async () => {
    const sources: (string | null)[] = [];
    const observer = new MutationObserver(() => {
      const image = document.querySelector('[data-testid="document-viewer"] img');
      if (image) sources.push(image.getAttribute('src'));
    });
    observer.observe(document.body, { childList: true, subtree: true });
    await open([XRAY], { path: `/documents/${XRAY.id}` });
    await waitFor(() => expect(sources.length).toBeGreaterThan(0));
    observer.disconnect();
    expect(sources).not.toContain(null);
  });

  it('shows an image under the allergy banner, zooms, and frees it on leaving', async () => {
    const { user } = await open([XRAY], { path: `/documents/${XRAY.id}` });
    const image = await screen.findByRole('img', { name: 'Contrôle inventé' });
    expect(screen.getByTestId('allergy-banner')).toBeInTheDocument();
    expect(screen.getByText('Ben Exemple', { exact: false })).toBeInTheDocument();
    expect(image).toHaveAttribute('src', 'blob:test');
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(image).toHaveStyle({ width: '150%' });
    await user.click(screen.getByRole('link', { name: 'Back to the file' }));
    await screen.findByTestId('patient-file');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test');
  });

  it('refuses a document of another patient', async () => {
    await open([LETTER], { path: `/documents/${XRAY.id}` });
    expect(await screen.findByText('Document not found.')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Contrôle inventé' })).not.toBeInTheDocument();
  });

  it('searches the backups for a lost file, then shows it', async () => {
    const { bridge, user } = await open([XRAY], { path: `/documents/${XRAY.id}` });
    await screen.findByRole('img', { name: 'Contrôle inventé' });
    expect(screen.queryByRole('button', { name: 'Search the backups' })).toBeNull();
    cleanup();

    const counts = { checked: 1, missing: 1, recovered: 0, unavailableFolders: 1 };
    const { bridge: lost } = await open([XRAY], { path: `/documents/${XRAY.id}` }, (b) => {
      b.documents.content = vi.fn(() => fail('document_missing'));
      b.documents.recover = vi.fn(() => ok({ ...counts, unreadableBackups: 0 }));
    });
    await user.click(await screen.findByRole('button', { name: 'Search the backups' }));
    expect(await screen.findByText(/in none of the backups/)).toBeTruthy();
    expect(screen.getByText(/cannot be reached: 1/)).toBeTruthy();

    lost.documents.recover = vi.fn(() =>
      ok({ ...counts, recovered: 1, unavailableFolders: 0, unreadableBackups: 0 }),
    );
    lost.documents.content = bridge.documents.content;
    await user.click(screen.getByRole('button', { name: 'Search the backups' }));
    expect(await screen.findByRole('img', { name: 'Contrôle inventé' })).toBeTruthy();
    expect(lost.documents.recover).toHaveBeenCalledWith(XRAY.id);
  });

  it('offers no search when the file cannot be read for another reason', async () => {
    await open([XRAY], { path: `/documents/${XRAY.id}` }, (b) => {
      b.documents.content = vi.fn(() => fail('document_unreadable'));
    });
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: 'Search the backups' })).toBeNull();
  });

  it('says when the file is damaged, in Arabic too', async () => {
    const { bridge } = await open([], { language: 'ar' });
    bridge.documents.list = vi.fn(() => ok([XRAY]));
    bridge.documents.content = vi.fn(() => fail('document_damaged'));
    window.location.hash = `#/patients/${ID}/documents/${XRAY.id}`;
    expect(await screen.findByText(/ملف هذا المستند تالف/)).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute('dir', 'rtl');
  });
});
