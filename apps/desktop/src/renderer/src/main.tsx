import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { App } from './App';
import {
  loadAppMode,
  loadInitialState,
  loadRecoveryState,
  PreferencesProvider,
} from './lib/preferences';
import { SessionProvider } from './lib/session';
import { RecoveryScreen } from './pages/RecoveryScreen';

const root = createRoot(document.getElementById('root')!);
const mode = await loadAppMode();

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
} else {
  // Recovery mode or a staged restore: no session exists, only the recovery screen.
  const { i18n } = await loadRecoveryState();
  root.render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <RecoveryScreen mode={mode} />
      </I18nextProvider>
    </StrictMode>,
  );
}
