import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { loadInitialState, PreferencesProvider } from './lib/preferences';

const { preferences, i18n } = await loadInitialState();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PreferencesProvider initial={preferences} i18n={i18n}>
      <App />
    </PreferencesProvider>
  </StrictMode>,
);
