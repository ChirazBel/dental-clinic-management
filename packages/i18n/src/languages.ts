export const SUPPORTED_LANGUAGES = ['fr', 'ar', 'en'] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE: Language = 'fr';

/** The clinic's legal timezone. All dates are displayed in it regardless of the OS setting. */
export const CLINIC_TIME_ZONE = 'Africa/Tunis';

export interface LanguageMeta {
  /** Name of the language written in that language (shown in the language picker). */
  nativeName: string;
  dir: 'ltr' | 'rtl';
  /** BCP 47 tag used for Intl formatting. Tunisian Arabic uses Latin digits (CLDR ar-TN). */
  intlLocale: string;
}

export const LANGUAGES: Record<Language, LanguageMeta> = {
  fr: { nativeName: 'Français', dir: 'ltr', intlLocale: 'fr-TN' },
  ar: { nativeName: 'العربية', dir: 'rtl', intlLocale: 'ar-TN' },
  // en-GB: day/month/year order and 24-hour clock, as used in Tunisia.
  en: { nativeName: 'English', dir: 'ltr', intlLocale: 'en-GB' },
};

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (SUPPORTED_LANGUAGES as readonly string[]).includes(value);
}

export function directionOf(language: Language): 'ltr' | 'rtl' {
  return LANGUAGES[language].dir;
}
