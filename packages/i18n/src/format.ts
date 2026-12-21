import { CLINIC_TIME_ZONE, LANGUAGES, type Language } from './languages';

/**
 * Locale-aware formatting. Every date shown to users goes through these helpers so that
 * it is rendered in the clinic timezone (Africa/Tunis) with a 24-hour clock, whatever the
 * operating system's settings are.
 */

const cache = new Map<string, Intl.DateTimeFormat>();

function dateFormatter(
  language: Language,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${language}|${JSON.stringify(options)}`;
  let formatter = cache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(LANGUAGES[language].intlLocale, {
      timeZone: CLINIC_TIME_ZONE,
      ...options,
    });
    cache.set(key, formatter);
  }
  return formatter;
}

export function formatDate(
  value: Date | number,
  language: Language,
  style: 'short' | 'medium' | 'long' | 'full' = 'medium',
): string {
  return dateFormatter(language, { dateStyle: style }).format(value);
}

export function formatTime(value: Date | number, language: Language): string {
  return dateFormatter(language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(
    value,
  );
}

export function formatDateTime(value: Date | number, language: Language): string {
  return `${formatDate(value, language, 'medium')} ${formatTime(value, language)}`;
}

export function formatNumber(
  value: number,
  language: Language,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(LANGUAGES[language].intlLocale, options).format(value);
}

/** Calendar date (YYYY-MM-DD) of an instant in the clinic timezone. */
export function clinicDateKey(value: Date | number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: CLINIC_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}
