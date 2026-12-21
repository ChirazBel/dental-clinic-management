import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { loadInitialState, PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';

const { session, i18n } = await loadInitialState();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SessionProvider initial={session}>
      <PreferencesProvider i18n={i18n}>
        <App />
      </PreferencesProvider>
    </SessionProvider>
  </StrictMode>,
);
