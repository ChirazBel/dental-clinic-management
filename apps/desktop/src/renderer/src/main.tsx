import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import './styles.css';
import { StrictMode } from 'react';
import { z } from 'zod';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import type { AppModeView } from '../../shared/ipc';
import { App } from './App';
import {
  loadAppMode,
  loadInitialState,
  loadRecoveryState,
  PreferencesProvider,
} from './lib/preferences';
import { SessionProvider } from './lib/session';
import { FirstRunScreen } from './pages/FirstRunScreen';
import { RecoveryScreen } from './pages/RecoveryScreen';

// The renderer's CSP forbids eval: zod must not try to compile validators with `new Function`.
z.config({ jitless: true });

const root = createRoot(document.getElementById('root')!);

async function render(mode: AppModeView): Promise<void> {
  if (mode.mode === 'normal') {
    const { session, i18n } = await loadInitialState();
    root.render(
      <StrictMode>
        <SessionProvider initial={session}>
          <PreferencesProvider i18n={i18n}>
            <App restoreNotice={mode.restore} />
          </PreferencesProvider>
        </SessionProvider>
      </StrictMode>,
    );
    return;
  }
  // No session exists in the other modes: workstation defaults only.
  const { i18n } = await loadRecoveryState();
  root.render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        {mode.mode === 'preparing' || mode.mode === 'first_run_failed' ? (
          // First start: setup is only offered once the database key is verified (T2.32).
          <FirstRunScreen mode={mode} onModeChange={(next) => void render(next)} />
        ) : (
          <RecoveryScreen mode={mode} />
        )}
      </I18nextProvider>
    </StrictMode>,
  );
}

await render(await loadAppMode());
