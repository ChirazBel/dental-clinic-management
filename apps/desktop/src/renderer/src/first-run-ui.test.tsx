// @vitest-environment jsdom
import { createI18n } from '@dcm/i18n';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppModeView } from '../../shared/ipc';
import { FIRST_RUN_POLL_MS, FirstRunScreen } from './pages/FirstRunScreen';
import { activeView, fail, installBridge, ok } from './test-bridge';

afterEach(() => {
  vi.useRealTimers();
});

async function renderScreen(
  mode: Extract<AppModeView, { mode: 'preparing' } | { mode: 'first_run_failed' }>,
  language: 'fr' | 'ar' | 'en' = 'en',
) {
  const bridge = installBridge(activeView([]));
  const i18n = await createI18n(language);
  const onModeChange = vi.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <FirstRunScreen mode={mode} onModeChange={onModeChange} />
    </I18nextProvider>,
  );
  return { bridge, onModeChange };
}

describe('first start screens (T2.32)', () => {
  it('shows "securing the key" and no setup until the main process leaves the preparing state', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { bridge, onModeChange } = await renderScreen({ mode: 'preparing' });
    expect(screen.getByTestId('first-run-preparing')).toHaveTextContent(/encryption key/);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();

    // Still preparing, then the routes switch (a failed call in between), then normal.
    vi.mocked(bridge.app.mode)
      .mockImplementationOnce(() => ok({ mode: 'preparing' }))
      .mockImplementationOnce(() => fail('internal'))
      .mockImplementationOnce(() => ok({ mode: 'normal', restore: null }));
    for (let i = 0; i < 3; i += 1) {
      await act(() => vi.advanceTimersByTimeAsync(FIRST_RUN_POLL_MS));
    }
    expect(onModeChange).toHaveBeenCalledTimes(1);
    expect(onModeChange).toHaveBeenCalledWith({ mode: 'normal', restore: null });
  });

  it.each(['key_not_persisted', 'key_verification_failed'] as const)(
    'blocks setup with an actionable error (%s) and a retry that restarts',
    async (reason) => {
      const user = userEvent.setup();
      const { bridge } = await renderScreen({ mode: 'first_run_failed', reason });
      const panel = screen.getByTestId('first-run-failed');
      expect(panel).toHaveAttribute('data-reason', reason);
      expect(screen.getByRole('alert')).toHaveTextContent(reason);
      expect(panel).toHaveTextContent(/Windows/);
      expect(panel).toHaveTextContent(/macOS/);
      expect(panel).toHaveTextContent(/nothing is lost/);
      await user.click(screen.getByTestId('first-run-retry'));
      expect(bridge.app.restart).toHaveBeenCalledTimes(1);
    },
  );

  it('is translated in French and Arabic', async () => {
    await renderScreen({ mode: 'first_run_failed', reason: 'key_not_persisted' }, 'fr');
    expect(screen.getByTestId('first-run-retry')).toHaveTextContent('Réessayer');
    document.body.innerHTML = '';
    await renderScreen({ mode: 'preparing' }, 'ar');
    expect(screen.getByTestId('first-run-preparing')).toHaveTextContent(
      'مفتاح تشفير قاعدة البيانات',
    );
  });
});
