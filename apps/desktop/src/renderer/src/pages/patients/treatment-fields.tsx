/** What the forms of plans, treatments done and examinations have in common. */
import { clinicDateKey, LANGUAGES } from '@dcm/i18n';
import {
  type FdiCode,
  formatMoney,
  type Millimes,
  PERMANENT_TEETH,
  PRIMARY_TEETH,
} from '@dcm/shared';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { PractitionerView } from '../../../../shared/appointments';
import { surfacesOf, type Surface } from '../../../../shared/chart';
import {
  PROCEDURE_CATEGORIES,
  procedureName,
  type ProcedureView,
} from '../../../../shared/procedures';
import type { IpcResult } from '../../../../shared/ipc';
import { WithdrawalReasonInput } from '../../../../shared/treatments';
import { Button } from '../../components/ui/button';
import { Checkbox, Field, FormAlert, Input } from '../../components/ui/input';
import { useToast } from '../../components/ui/toast';
import { call } from '../../lib/bridge';
import { useDentalWords } from '../../lib/dental-words';
import { errorMessage } from '../../lib/errors';
import { usePreferences } from '../../lib/preferences';
import { cn } from '../../lib/utils';
import { fieldMessage, issueMessage } from '../../lib/validation';
import { controlClass } from './PatientForm';

export interface Place {
  tooth: FdiCode | null;
  surfaces: Surface[];
}
interface PlaceFieldProps {
  value: Place;
  onChange(changes: Partial<Place>): void;
}

export function useMoney() {
  const { preferences } = usePreferences();
  return (amount: Millimes) => formatMoney(amount, LANGUAGES[preferences.language].intlLocale);
}

/** The tooth and its faces in words, under the name of a procedure. */
export function ToothWords({ item: { tooth, surfaces } }: { item: Place }) {
  const { t } = useTranslation();
  const { toothNumber, toothName, surfaceName } = useDentalWords();
  if (tooth === null) return null;
  return (
    <span className="block text-xs text-muted-foreground">
      {t('plans.onTooth', { tooth: toothNumber(tooth), name: toothName(tooth) })}
      {surfaces.length > 0 &&
        ` (${surfaces.map((s) => surfaceName(tooth, s)).join(t('chart.separator'))})`}
    </span>
  );
}

/** Options of a select: the procedures of the clinic by category. */
export function ProcedureOptions({ procedures }: { procedures: readonly ProcedureView[] }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  return PROCEDURE_CATEGORIES.map((category) => {
    const offered = procedures.filter((p) => p.category === category);
    return offered.length === 0 ? null : (
      <optgroup key={category} label={t(`procedures.categories.${category}`)}>
        {offered.map((p) => (
          <option key={p.id} value={p.id}>
            {procedureName(p, preferences.language)}
          </option>
        ))}
      </optgroup>
    );
  });
}

export function ToothField({ value: { tooth, surfaces }, onChange }: PlaceFieldProps) {
  const { t } = useTranslation();
  const { toothNumber, toothName } = useDentalWords();
  const { toothNotation } = usePreferences().preferences;
  // Universal numbers run through the whole mouth; the others start again in each quadrant.
  const ordered = (codes: readonly FdiCode[]) =>
    toothNotation === 'universal'
      ? codes.toSorted((a, b) =>
          toothNumber(a).localeCompare(toothNumber(b), 'en', { numeric: true }),
        )
      : codes;
  const teeth = (codes: readonly FdiCode[]) =>
    ordered(codes).map((code) => (
      <option key={code} value={code}>
        {toothNumber(code)} · {toothName(code)}
      </option>
    ));
  return (
    <Field label={t('plans.fields.tooth')}>
      {(props) => (
        <select
          {...props}
          className={cn(controlClass, 'h-9')}
          value={tooth ?? ''}
          onChange={(e) => {
            const all = [...PERMANENT_TEETH, ...PRIMARY_TEETH];
            const next = all.find((code) => String(code) === e.target.value) ?? null;
            // Front teeth have a cutting edge where the others have a chewing face.
            const possible = next === null ? [] : surfacesOf(next);
            onChange({ tooth: next, surfaces: surfaces.filter((s) => possible.includes(s)) });
          }}
        >
          <option value="">{t('plans.noTooth')}</option>
          <optgroup label={t('plans.permanentTeeth')}>{teeth(PERMANENT_TEETH)}</optgroup>
          <optgroup label={t('plans.primaryTeeth')}>{teeth(PRIMARY_TEETH)}</optgroup>
        </select>
      )}
    </Field>
  );
}

/** Nothing until a tooth is chosen. */
export function SurfacesField({ value: { tooth, surfaces }, onChange }: PlaceFieldProps) {
  const { t } = useTranslation();
  const { surfaceName } = useDentalWords();
  if (tooth === null) return null;
  return (
    <div role="group" aria-label={t('plans.fields.surfaces')} className="flex flex-wrap gap-4">
      {surfacesOf(tooth).map((surface) => (
        <Checkbox
          key={surface}
          label={surfaceName(tooth, surface)}
          checked={surfaces.includes(surface)}
          onChange={() =>
            onChange({
              surfaces: surfaces.includes(surface)
                ? surfaces.filter((s) => s !== surface)
                : [...surfaces, surface],
            })
          }
        />
      ))}
    </div>
  );
}

/** Until the user chooses: themselves, or the only dentist. */
export function defaultDentist(
  dentists: readonly PractitionerView[],
  userId: string | undefined,
): string {
  const own = dentists.find((d) => d.id === userId);
  return own?.id ?? (dentists.length === 1 ? dentists[0]!.id : '');
}

export function DentistField({
  dentists,
  value,
  error,
  onChange,
}: {
  dentists: readonly PractitionerView[];
  value: string;
  error: string | null;
  onChange(id: string): void;
}) {
  const { t } = useTranslation();
  return (
    <Field label={t('treatments.fields.performedBy')} error={error}>
      {(props) => (
        <select
          {...props}
          className={cn(controlClass, 'h-9')}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          {!value && <option value="" />}
          {dentists.map((d) => (
            <option key={d.id} value={d.id}>
              {d.displayName}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export function PastDayField({
  label,
  value,
  error,
  onChange,
}: {
  label: string;
  value: string;
  error: string | null;
  onChange(day: string): void;
}) {
  return (
    <Field label={label} error={error}>
      {(props) => (
        <Input
          {...props}
          type="date"
          max={clinicDateKey(new Date())}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

/** Asks why a record is withdrawn. */
export function Withdrawal<T>({
  label,
  submitLabel,
  hint,
  saved,
  withdraw,
  onClose,
  onSaved,
}: {
  label: string;
  submitLabel: string;
  hint: string;
  /** Said once it is done. */
  saved: string;
  withdraw(reason: string): Promise<IpcResult<T[]>>;
  onClose(): void;
  onSaved(records: T[]): void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const checked = WithdrawalReasonInput.safeParse(reason);
    setInvalid(checked.success ? null : fieldMessage(t, issueMessage(checked.error.issues[0]!)));
    setError(null);
    if (!checked.success) return;
    setBusy(true);
    try {
      const records = await call(withdraw(reason));
      toast.success(saved);
      onSaved(records);
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };
  return (
    <form
      className="flex flex-col gap-3 rounded-lg border p-3"
      noValidate
      aria-label={label}
      onSubmit={(e) => void submit(e)}
    >
      <Field label={t('treatments.fields.reason')} hint={hint} error={invalid}>
        {(props) => (
          <Input
            {...props}
            dir="auto"
            autoFocus
            autoComplete="off"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        )}
      </Field>
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex justify-end gap-2">
        {/* "Close" and not "Cancel": the form itself withdraws something. */}
        <Button type="button" size="sm" variant="outline" onClick={onClose}>
          {t('actions.close')}
        </Button>
        <Button type="submit" size="sm" disabled={busy}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
