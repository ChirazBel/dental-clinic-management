import { clinicDateKey, formatDate, type Language } from '@dcm/i18n';
import { ageInYears } from '@dcm/shared';
import type { PatientNames } from '../../../shared/patients';

/** Below this age the form suggests recording a guardian. A prompt only, not a legal rule. */
export const GUARDIAN_PROMPT_AGE = 18;

/** Full name in the script of the interface when it was recorded, and the other one if any. */
export function patientNames(
  p: PatientNames,
  language: Language,
): { primary: string; secondary: string | null } {
  const latin = p.lastName && p.firstName ? `${p.lastName} ${p.firstName}` : null;
  const arabic = p.lastNameAr && p.firstNameAr ? `${p.lastNameAr} ${p.firstNameAr}` : null;
  const [first, second] = language === 'ar' ? [arabic, latin] : [latin, arabic];
  return first ? { primary: first, secondary: second } : { primary: second ?? '', secondary: null };
}

/** A calendar date is the same day everywhere: noon UTC avoids any time zone shift. */
export function formatCalendarDate(date: string, language: Language): string {
  return formatDate(new Date(`${date}T12:00:00Z`), language, 'medium');
}

export function currentAge(birthDate: string): number | null {
  return ageInYears(birthDate, clinicDateKey(Date.now()));
}
