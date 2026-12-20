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
import type { ThemePreference, UiPreferences } from '../../../shared/ipc';
import { call } from './bridge';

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

export function PreferencesProvider({
  initial,
  i18n,
  children,
}: {
  initial: UiPreferences;
  i18n: I18nInstance;
  children: ReactNode;
}) {
  const [preferences, setPreferences] = useState(initial);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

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

  const save = useCallback(async (patch: Partial<UiPreferences>) => {
    try {
      const saved = await call(window.dcm.preferences.set(patch));
      setSaveError(null);
      return saved;
    } catch (error) {
      setSaveError(error instanceof Error && 'code' in error ? String(error.code) : 'internal');
      return null;
    }
  }, []);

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

/** Loads persisted preferences and a ready i18n instance before the first render. */
export async function loadInitialState(): Promise<{
  preferences: UiPreferences;
  i18n: I18nInstance;
}> {
  let preferences: UiPreferences = { language: 'fr', theme: 'system' };
  try {
    preferences = await call(window.dcm.preferences.get());
  } catch {
    // Fall back to defaults; the dashboard reports database problems.
  }
  const i18n = await createI18n(preferences.language);
  applyDocumentPreferences(preferences, systemPrefersDark());
  return { preferences, i18n };
}

export function intlLocale(language: Language): string {
  return LANGUAGES[language].intlLocale;
}
