import i18next, { type i18n } from 'i18next';
import { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES, type Language } from './languages';
import { resources } from './resources';

/**
 * Creates an isolated i18next instance. The renderer wraps it with react-i18next; the main
 * process uses its own instance for native dialogs and generated documents.
 */
export async function createI18n(language: Language = DEFAULT_LANGUAGE): Promise<i18n> {
  const instance = i18next.createInstance();
  await instance.init({
    resources,
    lng: language,
    fallbackLng: DEFAULT_LANGUAGE,
    supportedLngs: [...SUPPORTED_LANGUAGES],
    ns: ['common'],
    defaultNS: 'common',
    interpolation: { escapeValue: false }, // React escapes output
    returnNull: false,
  });
  return instance;
}
