import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PatientNames, PatientSummary } from '../../../../shared/patients';
import { Button } from '../../components/ui/button';
import { Field, FormAlert, Input } from '../../components/ui/input';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { formatCalendarDate, patientNames } from '../../lib/patient-display';
import { usePreferences } from '../../lib/preferences';

export type ChosenPatient = PatientNames & { id: string; fileNumber: string };

const SEARCH_DELAY_MS = 150;
const MAX_SUGGESTIONS = 8;

/** Finds a patient of the register. Search text stays in this component. */
export function PatientPicker({
  patient,
  fixed,
  error,
  onChange,
}: {
  patient: ChosenPatient | null;
  /** The patient of something already saved cannot be replaced by another one. */
  fixed: boolean;
  error: string | null;
  onChange(patient: ChosenPatient | null): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const language = preferences.language;
  const [text, setText] = useState('');
  const [results, setResults] = useState<PatientSummary[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const search = useCallback(
    async (query: string, isCurrent: () => boolean) => {
      try {
        const found = await call(window.dcm.patients.search({ text: query }));
        if (!isCurrent()) return;
        setResults(found.patients.slice(0, MAX_SUGGESTIONS));
        setFailure(null);
      } catch (e) {
        if (!isCurrent()) return;
        setResults(null);
        setFailure(errorMessage(t, e));
      }
    },
    [t],
  );
  useEffect(() => {
    if (patient || text.trim() === '') return;
    let current = true;
    const timer = setTimeout(() => void search(text, () => current), SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [patient, text, search]);

  if (patient) {
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm" data-testid="chosen-patient">
        <span className="font-medium">{t('appointments.fields.patient')}</span>
        <span>
          <bdi>{patientNames(patient, language).primary}</bdi>{' '}
          <span className="ltr-isolate text-muted-foreground">{patient.fileNumber}</span>
        </span>
        {!fixed && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setText('');
              setResults(null);
              onChange(null);
            }}
          >
            {t('appointments.changePatient')}
          </Button>
        )}
      </div>
    );
  }
  const shown = text.trim() === '' ? null : results;
  return (
    <div className="flex flex-col gap-2">
      <Field label={t('appointments.fields.patient')} hint={t('patients.searchHint')} error={error}>
        {(props) => (
          <Input
            {...props}
            type="search"
            dir="auto"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            value={text}
            onChange={(e) => setText(e.target.value)}
            // Enter in the search must not submit an unfinished form.
            onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
          />
        )}
      </Field>
      {failure && <FormAlert>{failure}</FormAlert>}
      <p role="status" className="text-sm text-muted-foreground">
        {shown?.length === 0 && t('patients.noMatch')}
      </p>
      {shown && shown.length > 0 && (
        <ul className="divide-y rounded-lg border" data-testid="patient-suggestions">
          {shown.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="flex w-full flex-wrap items-center gap-x-3 px-3 py-2 text-start text-sm outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
                onClick={() => onChange(p)}
              >
                <bdi className="font-medium">{patientNames(p, language).primary}</bdi>
                <span className="ltr-isolate text-muted-foreground">{p.fileNumber}</span>
                {p.birthDate && (
                  <span className="text-muted-foreground">
                    {formatCalendarDate(p.birthDate, language)}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
