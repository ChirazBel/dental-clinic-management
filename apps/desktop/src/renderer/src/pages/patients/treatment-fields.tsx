/** What the forms of treatment plans and of treatments done have in common. */
import { LANGUAGES } from '@dcm/i18n';
import {
  type FdiCode,
  formatMoney,
  type Millimes,
  PERMANENT_TEETH,
  PRIMARY_TEETH,
} from '@dcm/shared';
import { useTranslation } from 'react-i18next';
import { surfacesOf, type Surface } from '../../../../shared/chart';
import {
  PROCEDURE_CATEGORIES,
  procedureName,
  type ProcedureView,
} from '../../../../shared/procedures';
import { Checkbox, Field } from '../../components/ui/input';
import { useDentalWords } from '../../lib/dental-words';
import { usePreferences } from '../../lib/preferences';
import { cn } from '../../lib/utils';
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
  const { toothName, surfaceName } = useDentalWords();
  if (tooth === null) return null;
  return (
    <span className="block text-xs text-muted-foreground">
      {t('plans.onTooth', { tooth, name: toothName(tooth) })}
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
  const { toothName } = useDentalWords();
  const teeth = (codes: readonly FdiCode[]) =>
    codes.map((code) => (
      <option key={code} value={code}>
        {code} · {toothName(code)}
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
