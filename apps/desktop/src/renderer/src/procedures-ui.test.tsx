// @vitest-environment jsdom
/** Procedures of the clinic in the administration page (T4.2). Synthetic data only. */
import { createI18n, type Language } from '@dcm/i18n';
import { millimes, type Role } from '@dcm/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { DcmBridge } from '../../shared/ipc';
import type { ProcedureView } from '../../shared/procedures';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge, ok } from './test-bridge';

const SCALING: ProcedureView = {
  id: '01900000-0000-7000-8000-0000000000f1',
  nameFr: 'Détartrage',
  nameAr: 'تنظيف',
  nameEn: null,
  category: 'prevention',
  code: 'D1',
  feeMillimes: millimes(1_062_500),
  cnamCode: null,
  version: 3,
};

async function open(
  prepare: (bridge: DcmBridge) => void,
  { role = 'administrator', language = 'en' }: { role?: Role; language?: Language } = {},
) {
  window.location.hash = '#/administration';
  const view = activeView([role], { language, theme: 'light' });
  const bridge = installBridge(view);
  prepare(bridge);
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
const section = async () => within(await screen.findByTestId('procedures'));

describe('procedures of the clinic', () => {
  it('are added with a fee in dinars, shown as it was understood', async () => {
    const { bridge, user } = await open((b) => {
      b.procedures.add = vi.fn(() => ok([SCALING]));
    });
    await user.click(await screen.findByRole('button', { name: 'Add a procedure' }));
    const form = within(screen.getByRole('form', { name: 'Add a procedure' }));
    const name = form.getByLabelText('Name in French');
    expect(name).toHaveFocus();
    const fee = form.getByLabelText('Usual fee');
    await user.type(fee, 'abc');
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(name).toBeInvalid();
    expect(fee).toBeInvalid();
    expect(bridge.procedures.add).not.toHaveBeenCalled();

    await user.type(name, 'Détartrage');
    await user.selectOptions(form.getByLabelText('Category'), 'Prevention');
    await user.clear(fee);
    await user.type(fee, '1.500');
    expect(fee).toHaveAccessibleDescription(/Amount understood: TND.1\.500/);
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(bridge.procedures.add).toHaveBeenCalledWith({
      nameFr: 'Détartrage',
      nameAr: null,
      nameEn: null,
      category: 'prevention',
      code: null,
      feeMillimes: 1500,
      cnamCode: null,
    });
    // The list that the write returned, without loading it again.
    expect(await (await section()).findByText(/TND.1,062\.500/)).toBeInTheDocument();
    expect(bridge.procedures.list).toHaveBeenCalledTimes(1);
  });

  it.each(['-5', '1,2,3', '12.3456', '100001'])('refuse the fee %s', async (typed) => {
    const { bridge, user } = await open(() => undefined);
    await user.click(await screen.findByRole('button', { name: 'Add a procedure' }));
    const form = within(screen.getByRole('form', { name: 'Add a procedure' }));
    await user.type(form.getByLabelText('Name in French'), 'Acte');
    await user.type(form.getByLabelText('Usual fee'), typed);
    await user.click(form.getByRole('button', { name: 'Save' }));
    expect(form.getByLabelText('Usual fee')).toBeInvalid();
    expect(bridge.procedures.add).not.toHaveBeenCalled();
  });

  it('keep their fee to the millime when something else changes', async () => {
    const { bridge, user } = await open((b) => {
      b.procedures.list = vi.fn(() => ok([SCALING]));
      b.procedures.update = vi.fn(() => fail('procedure_code_exists'));
    });
    await user.click(await screen.findByRole('button', { name: 'Edit the procedure: Détartrage' }));
    const form = within(screen.getByRole('form', { name: 'Edit the procedure: Détartrage' }));
    expect(screen.getByRole('button', { name: /^Remove the procedure/ })).toBeDisabled();
    await user.clear(form.getByLabelText('Clinic code'));
    await user.type(form.getByLabelText('Clinic code'), 'D2');
    await user.click(form.getByRole('button', { name: 'Save' }));
    const { id, version, ...values } = SCALING;
    expect(bridge.procedures.update).toHaveBeenCalledWith(id, version, { ...values, code: 'D2' });
    // Refused: what was typed stays.
    expect(await form.findByRole('alert')).toHaveTextContent('already has this code');
    expect(form.getByLabelText('Clinic code')).toHaveValue('D2');
  });

  it('are removed, or the page says why not', async () => {
    const { bridge, user } = await open((b) => {
      b.procedures.list = vi.fn(() => ok([SCALING]));
      b.procedures.remove = vi
        .fn()
        .mockImplementationOnce(() => fail('procedure_not_found'))
        .mockImplementation(() => ok([]));
    });
    const button = await screen.findByRole('button', { name: /^Remove the procedure/ });
    await user.click(button);
    expect(await (await section()).findByRole('alert')).toHaveTextContent('already been removed');
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(bridge.procedures.remove).toHaveBeenLastCalledWith(SCALING.id, 3);
    expect(await screen.findByText('No procedures yet.')).toBeInTheDocument();
  });

  it('are named in the language of the interface, and say when there is no usual fee', async () => {
    await open(
      (b) => {
        b.procedures.list = vi.fn(() => ok([{ ...SCALING, feeMillimes: null }]));
      },
      { language: 'ar' },
    );
    const row = await (await section()).findByRole('listitem');
    expect(row).toHaveTextContent('تنظيف');
    expect(row).toHaveTextContent('بدون أتعاب معتادة');
  });

  it('are never requested for another role', async () => {
    const { bridge } = await open(() => undefined, { role: 'receptionist' });
    await waitFor(() => expect(screen.getByRole('main')).not.toBeEmptyDOMElement());
    expect(screen.queryByTestId('procedures')).not.toBeInTheDocument();
    expect(bridge.procedures.list).not.toHaveBeenCalled();
  });
});
