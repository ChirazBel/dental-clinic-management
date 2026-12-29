/** The administrative details of a file, as rows: on the file itself, and to compare two files. */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { PatientFields } from '../../../../shared/patients';
import { currentAge, formatCalendarDate } from '../../lib/patient-display';
import { usePreferences } from '../../lib/preferences';

export const DETAILS = [
  'fileNumber',
  'sex',
  'birthDate',
  'phonePrimary',
  'phoneSecondary',
  'email',
  'address',
  'city',
  'nationalId',
  'cnamRegime',
  'cnamNumber',
  'mutualName',
  'guardianName',
  'guardianPhone',
  'notesAdmin',
] as const satisfies readonly (keyof PatientFields)[];
export type Detail = (typeof DETAILS)[number];

const FREE_TEXT: readonly Detail[] = [
  'address',
  'city',
  'mutualName',
  'guardianName',
  'notesAdmin',
];

/** Null when the detail is not recorded. */
export function useDetail(): (patient: PatientFields, detail: Detail) => ReactNode {
  const { t } = useTranslation();
  return (p, detail) => {
    const value = p[detail];
    if (!value) return null;
    if (detail === 'sex') return t(`patients.sex.${value}`);
    if (detail === 'cnamRegime') return t(`patients.cnam.${value}`);
    if (detail === 'birthDate') return <BirthDate date={value} />;
    if (FREE_TEXT.includes(detail)) return <bdi className="whitespace-pre-wrap">{value}</bdi>;
    return (
      <>
        {detail === 'nationalId' && `${t(`patients.idTypes.${p.nationalIdType}`)} `}
        <span className="ltr-isolate">{value}</span>
      </>
    );
  };
}

export function BirthDate({ date }: { date: string }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const age = currentAge(date);
  return (
    <>
      {formatCalendarDate(date, preferences.language)}
      {age !== null && (
        <span className="text-muted-foreground"> {t('patients.age', { count: age })}</span>
      )}
    </>
  );
}
