import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  CNAM_REGIMES,
  NATIONAL_ID_TYPES,
  PATIENT_SEX,
  PatientInputSchema,
  type PatientInput,
  type PatientView,
  type PossibleDuplicate,
} from '../../../../shared/patients';
import { Button } from '../../components/ui/button';
import { Field, FormAlert, Input } from '../../components/ui/input';
import { cn } from '../../lib/utils';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import {
  currentAge,
  formatCalendarDate,
  GUARDIAN_PROMPT_AGE,
  patientNames,
} from '../../lib/patient-display';
import { usePreferences } from '../../lib/preferences';
import { fieldMessage, validateWith, type FieldErrors } from '../../lib/validation';

type FieldName = keyof PatientInput;
type Values = Record<FieldName, string>;

interface FieldSpec {
  name: FieldName;
  dir: 'ltr' | 'rtl' | 'auto';
  type?: 'tel' | 'email' | 'date' | 'textarea';
  options?: { values: readonly string[]; labels: string };
}

const SECTIONS: { title: string; fields: FieldSpec[] }[] = [
  {
    title: 'identity',
    fields: [
      { name: 'lastName', dir: 'ltr' },
      { name: 'firstName', dir: 'ltr' },
      { name: 'lastNameAr', dir: 'rtl' },
      { name: 'firstNameAr', dir: 'rtl' },
      { name: 'birthDate', dir: 'ltr', type: 'date' },
      { name: 'sex', dir: 'auto', options: { values: PATIENT_SEX, labels: 'sex' } },
      {
        name: 'nationalIdType',
        dir: 'auto',
        options: { values: NATIONAL_ID_TYPES, labels: 'idTypes' },
      },
      { name: 'nationalId', dir: 'ltr' },
      { name: 'fileNumber', dir: 'ltr' },
    ],
  },
  {
    title: 'contact',
    fields: [
      { name: 'phonePrimary', dir: 'ltr', type: 'tel' },
      { name: 'phoneSecondary', dir: 'ltr', type: 'tel' },
      { name: 'email', dir: 'ltr', type: 'email' },
      { name: 'city', dir: 'auto' },
      { name: 'address', dir: 'auto' },
    ],
  },
  {
    title: 'guardian',
    fields: [
      { name: 'guardianName', dir: 'auto' },
      { name: 'guardianPhone', dir: 'ltr', type: 'tel' },
    ],
  },
  {
    title: 'insurance',
    fields: [
      { name: 'cnamRegime', dir: 'auto', options: { values: CNAM_REGIMES, labels: 'cnam' } },
      { name: 'cnamNumber', dir: 'ltr' },
      { name: 'mutualName', dir: 'auto' },
    ],
  },
  { title: 'notes', fields: [{ name: 'notesAdmin', dir: 'auto', type: 'textarea' }] },
];
const ALL_FIELDS = SECTIONS.flatMap((s) => s.fields.map((f) => f.name));

const PHONE_HINT = 'validation.phone';
const FORMAT_HINTS = {
  phonePrimary: PHONE_HINT,
  phoneSecondary: PHONE_HINT,
  guardianPhone: PHONE_HINT,
  fileNumber: 'validation.fileNumber',
  nationalId: 'validation.nationalId',
};

export const controlClass =
  'w-full min-w-0 rounded-md border bg-card px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive';

export function PatientForm({
  patient,
  onCancel,
  onSaved,
}: {
  /** The file being edited; null to register a new patient. */
  patient: PatientView | null;
  onCancel(): void;
  onSaved(patient: PatientView): void;
}) {
  const { t } = useTranslation();
  const [values, setValues] = useState<Values>(
    () => Object.fromEntries(ALL_FIELDS.map((f) => [f, patient?.[f] ?? ''])) as Values,
  );
  const [errors, setErrors] = useState<FieldErrors<FieldName | '_form'>>({});
  const [error, setError] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<PossibleDuplicate[] | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  // Move to the first field to correct, in the order of the form.
  useEffect(() => {
    if (Object.keys(errors).length > 0) {
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [errors]);

  const set = (name: FieldName, value: string) => {
    setValues((v) => ({ ...v, [name]: value }));
    // The answer about duplicates concerned the previous values.
    setDuplicates(null);
  };

  const save = async (confirmedNew: boolean) => {
    const checked = validateWith(PatientInputSchema, values, FORMAT_HINTS);
    const found: FieldErrors<FieldName | '_form'> = checked.ok ? {} : checked.errors;
    if (checked.ok && patient && !checked.data.fileNumber) {
      found.fileNumber = { key: 'validation.required' };
    }
    setErrors(found);
    setError(null);
    if (Object.keys(found).length > 0) return;
    // The main process validates and normalises the text again.
    const input = values as PatientInput;
    setBusy(true);
    try {
      if (patient) {
        onSaved(await call(window.dcm.patients.update(patient.id, patient.version, input)));
        return;
      }
      const result = await call(window.dcm.patients.create(input, { confirmedNew }));
      if (result.status === 'created') {
        onSaved(result.patient);
        return;
      }
      setDuplicates(result.duplicates);
    } catch (e) {
      setError(errorMessage(t, e));
    }
    setBusy(false);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy) void save(false);
  };

  const age = values.birthDate ? currentAge(values.birthDate) : null;
  const suggestGuardian =
    age !== null && age < GUARDIAN_PROMPT_AGE && values.guardianName.trim() === '';

  return (
    <form
      ref={form}
      className="flex flex-col gap-6"
      onSubmit={submit}
      noValidate
      aria-label={t(patient ? 'patients.edit' : 'patients.new')}
    >
      {SECTIONS.map((section) => (
        <fieldset key={section.title} className="flex flex-col gap-3">
          <legend className="mb-3 text-sm font-semibold">
            {t(`patients.sections.${section.title}`)}
          </legend>
          {section.title === 'identity' && (
            <p className="text-xs text-muted-foreground">{t('patients.nameHint')}</p>
          )}
          {section.title === 'guardian' && suggestGuardian && (
            <p role="status" className="text-sm font-medium" data-testid="guardian-prompt">
              {t('patients.guardianPrompt')}
            </p>
          )}
          <div className={cn('grid gap-4', section.title !== 'notes' && 'sm:grid-cols-2')}>
            {section.fields.map((spec) => (
              <PatientField
                key={spec.name}
                spec={spec}
                value={values[spec.name]}
                hint={
                  spec.name === 'notesAdmin'
                    ? t('patients.notesHint')
                    : spec.name === 'fileNumber' && !patient
                      ? t('patients.fileNumberHint')
                      : undefined
                }
                error={fieldMessage(t, errors[spec.name])}
                onChange={(value) => set(spec.name, value)}
              />
            ))}
          </div>
        </fieldset>
      ))}
      {errors._form && <FormAlert>{fieldMessage(t, errors._form)}</FormAlert>}
      {error && <FormAlert>{error}</FormAlert>}
      {duplicates && (
        <DuplicateWarning duplicates={duplicates} busy={busy} onConfirm={() => void save(true)} />
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('actions.cancel')}
        </Button>
        {!duplicates && (
          <Button type="submit" disabled={busy}>
            {t(patient ? 'actions.save' : 'patients.register')}
          </Button>
        )}
      </div>
    </form>
  );
}

function PatientField({
  spec,
  value,
  hint,
  error,
  onChange,
}: {
  spec: FieldSpec;
  value: string;
  hint: string | undefined;
  error: string | null;
  onChange(value: string): void;
}) {
  const { t } = useTranslation();
  return (
    <Field label={t(`patients.fields.${spec.name}`)} hint={hint} error={error}>
      {(props) => {
        if (spec.options) {
          const { values, labels } = spec.options;
          return (
            <select
              {...props}
              className={cn(controlClass, 'h-9')}
              value={value}
              onChange={(e) => onChange(e.target.value)}
            >
              <option value="">{t('patients.notRecorded')}</option>
              {values.map((v) => (
                <option key={v} value={v}>
                  {t(`patients.${labels}.${v}`)}
                </option>
              ))}
            </select>
          );
        }
        if (spec.type === 'textarea') {
          return (
            <textarea
              {...props}
              className={cn(controlClass, 'min-h-20 py-2')}
              dir={spec.dir}
              value={value}
              onChange={(e) => onChange(e.target.value)}
            />
          );
        }
        return (
          <Input
            {...props}
            dir={spec.dir}
            type={spec.type ?? 'text'}
            autoComplete="off"
            spellCheck={false}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
        );
      }}
    </Field>
  );
}

function DuplicateWarning({
  duplicates,
  busy,
  onConfirm,
}: {
  duplicates: PossibleDuplicate[];
  busy: boolean;
  onConfirm(): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const language = preferences.language;
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-lg border border-warning bg-warning/10 p-4"
      data-testid="possible-duplicates"
    >
      <p className="text-sm font-semibold">{t('patients.duplicates.title')}</p>
      <p className="text-sm">{t('patients.duplicates.description')}</p>
      <ul className="divide-y rounded-lg border bg-card">
        {duplicates.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
            <div className="min-w-0 flex-1">
              <p className="font-medium">
                <bdi>{patientNames(d, language).primary}</bdi>{' '}
                <span className="ltr-isolate text-muted-foreground">{d.fileNumber}</span>
              </p>
              <p className="text-xs text-muted-foreground">
                {d.birthDate && `${formatCalendarDate(d.birthDate, language)} · `}
                {d.reasons.map((r) => t(`patients.duplicates.reasons.${r}`)).join(' · ')}
              </p>
            </div>
            <Button size="sm" variant="outline" asChild>
              <Link to={`/patients/${d.id}`}>{t('patients.duplicates.open')}</Link>
            </Button>
          </li>
        ))}
      </ul>
      <div>
        <Button type="button" disabled={busy} onClick={onConfirm}>
          {t('patients.duplicates.confirm')}
        </Button>
      </div>
    </div>
  );
}
