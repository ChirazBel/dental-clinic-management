import { createI18n, directionOf, LANGUAGES, type Language } from '@dcm/i18n';
import type { i18n as I18nInstance } from 'i18next';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { I18nextProvider } from 'react-i18next';
import type { AppModeView, SessionView, ThemePreference, UiPreferences } from '../../../shared/ipc';
import { call } from './bridge';
import { useSession } from './session';

interface PreferencesContextValue {
  preferences: UiPreferences;
  setLanguage(language: Language): Promise<void>;
  setTheme(theme: ThemePreference): Promise<void>;
  /** Whether the dark theme is currently displayed (explicit choice or system setting). */
  isDark: boolean;
  /** Code of the last failed save, if any. */
  saveError: string | null;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

export function usePreferences(): PreferencesContextValue {
  const value = useContext(PreferencesContext);
  if (!value) throw new Error('usePreferences must be used inside <PreferencesProvider>');
  return value;
}

/** Applies language direction and theme to the document root. */
export function applyDocumentPreferences(preferences: UiPreferences, prefersDark: boolean): void {
  const root = document.documentElement;
  root.lang = preferences.language;
  root.dir = directionOf(preferences.language);
  const dark = preferences.theme === 'dark' || (preferences.theme === 'system' && prefersDark);
  root.classList.toggle('dark', dark);
}

function systemPrefersDark(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );
}

/**
 * Language and theme. Before login (setup, login and lock screens) these are the workstation
 * defaults; once a user is logged in, that user's own preferences, which follow them to other
 * workstations. Must be inside <SessionProvider>.
 */
export function PreferencesProvider({
  i18n,
  children,
}: {
  i18n: I18nInstance;
  children: ReactNode;
}) {
  const { view, refresh } = useSession();
  const loggedIn = view.status === 'active' && view.user !== null;
  const effective = view.user?.preferences ?? view.workstation;
  const [preferences, setPreferences] = useState(effective);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

  // Follow the session: logging in applies the user's preferences, logging out the defaults.
  // (State adjusted during render when the session's preferences change, not in an effect.)
  const effectiveKey = `${view.user?.id ?? '-'}|${effective.language}|${effective.theme}`;
  const [appliedKey, setAppliedKey] = useState(effectiveKey);
  if (appliedKey !== effectiveKey) {
    setAppliedKey(effectiveKey);
    setPreferences(effective);
  }
  useEffect(() => {
    if (i18n.language !== preferences.language) void i18n.changeLanguage(preferences.language);
  }, [preferences.language, i18n]);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemDark(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    applyDocumentPreferences(preferences, systemDark);
    document.title = i18n.t('app.name');
  }, [preferences, systemDark, i18n]);

  const isDark = preferences.theme === 'dark' || (preferences.theme === 'system' && systemDark);

  const save = useCallback(
    async (patch: Partial<UiPreferences>) => {
      try {
        const saved = await call(
          loggedIn ? window.dcm.session.setPreferences(patch) : window.dcm.preferences.set(patch),
        );
        setSaveError(null);
        if (loggedIn) void refresh();
        return saved;
      } catch (error) {
        setSaveError(error instanceof Error && 'code' in error ? String(error.code) : 'internal');
        return null;
      }
    },
    [loggedIn, refresh],
  );

  const setLanguage = useCallback(
    async (language: Language) => {
      // Switch immediately for responsiveness; persistence happens in the background.
      await i18n.changeLanguage(language);
      setPreferences((p) => ({ ...p, language }));
      await save({ language });
    },
    [i18n, save],
  );

  const setTheme = useCallback(
    async (theme: ThemePreference) => {
      setPreferences((p) => ({ ...p, theme }));
      await save({ theme });
    },
    [save],
  );

  const value = useMemo(
    () => ({ preferences, setLanguage, setTheme, isDark, saveError }),
    [preferences, setLanguage, setTheme, isDark, saveError],
  );

  return (
    <I18nextProvider i18n={i18n}>
      <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>
    </I18nextProvider>
  );
}

/** Loads the session (with its preferences) and a ready i18n instance before the first render. */
export async function loadInitialState(): Promise<{
  session: SessionView;
  i18n: I18nInstance;
}> {
  let session: SessionView = {
    status: 'setup',
    setupStep: 'profile',
    user: null,
    workstation: { language: 'fr', theme: 'system' },
  };
  try {
    session = await call(window.dcm.session.state());
  } catch {
    // Fall back to defaults; the main process reports database problems at startup.
  }
  const preferences = session.user?.preferences ?? session.workstation;
  const i18n = await createI18n(preferences.language);
  applyDocumentPreferences(preferences, systemPrefersDark());
  return { session, i18n };
}

/** The application mode (normal, recovery, restart required) decides what is rendered. */
export async function loadAppMode(): Promise<AppModeView> {
  try {
    return await call(window.dcm.app.mode());
  } catch {
    return { mode: 'normal', restore: null };
  }
}

/** i18n for the recovery screen: workstation defaults only (no database may be readable). */
export async function loadRecoveryState(): Promise<{ i18n: I18nInstance }> {
  let preferences: UiPreferences = { language: 'fr', theme: 'system' };
  try {
    preferences = await call(window.dcm.preferences.get());
  } catch {
    // defaults
  }
  const i18n = await createI18n(preferences.language);
  applyDocumentPreferences(preferences, systemPrefersDark());
  document.title = i18n.t('app.name');
  return { i18n };
}

export function intlLocale(language: Language): string {
  return LANGUAGES[language].intlLocale;
}
