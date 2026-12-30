/** Procedures the clinic performs, with their usual fees (T4.2). */
import { LANGUAGES } from '@dcm/i18n';
import { formatMoney, type Millimes, parseAmount } from '@dcm/shared';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  MAX_FEE,
  PROCEDURE_CATEGORIES,
  procedureName,
  ProcedureInputSchema,
  type ProcedureCategory,
  type ProcedureView,
} from '../../../../shared/procedures';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { Field, FormAlert, Input } from '../../components/ui/input';
import { useToast } from '../../components/ui/toast';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { usePreferences } from '../../lib/preferences';
import { useLoader } from '../../lib/use-loader';
import { cn } from '../../lib/utils';
import { fieldMessage, validateWith, type FieldErrors } from '../../lib/validation';
import { controlClass } from '../patients/PatientForm';

const fetchProcedures = () => call(window.dcm.procedures.list());

export function ProceduresSection() {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const toast = useToast();
  const [loaded, reload, show] = useLoader(fetchProcedures);
  const [editing, setEditing] = useState<ProcedureView | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = loaded.kind === 'ready' ? loaded.data : null;
  const edit = (procedure: ProcedureView | 'new') => {
    setError(null);
    setEditing(procedure);
  };
  const remove = async (procedure: ProcedureView) => {
    setError(null);
    try {
      show(await call(window.dcm.procedures.remove(procedure.id, procedure.version)));
      toast.success(t('procedures.removed'));
    } catch (e) {
      setError(errorMessage(t, e));
      reload();
    }
  };
  return (
    <Card data-testid="procedures">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('procedures.title')}</CardTitle>
          <CardDescription>{t('procedures.description')}</CardDescription>
        </div>
        {!editing && list && (
          <Button size="sm" onClick={() => edit('new')}>
            {t('procedures.add')}
          </Button>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {editing && (
          <ProcedureForm
            key={editing === 'new' ? 'new' : editing.id}
            procedure={editing === 'new' ? null : editing}
            onCancel={() => {
              setEditing(null);
              // After a refused change, show the procedures as they are now.
              reload();
            }}
            onSaved={(saved) => {
              toast.success(t('procedures.saved'));
              setEditing(null);
              show(saved);
            }}
          />
        )}
        {error && <FormAlert>{error}</FormAlert>}
        {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
        {loaded.kind === 'loading' && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('status.loading')}
          </p>
        )}
        {list?.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('procedures.empty')}</p>
        )}
        {PROCEDURE_CATEGORIES.map((category) => {
          const rows = list?.filter((p) => p.category === category) ?? [];
          if (rows.length === 0) return null;
          return (
            <section key={category} aria-labelledby={`procedures-${category}`}>
              <h3 id={`procedures-${category}`} className="mb-1.5 text-sm font-medium">
                {t(`procedures.categories.${category}`)}
              </h3>
              <ul className="divide-y rounded-lg border">
                {rows.map((procedure) => (
                  <ProcedureRow
                    key={procedure.id}
                    procedure={procedure}
                    name={procedureName(procedure, preferences.language)}
                    locked={editing !== null}
                    onEdit={() => edit(procedure)}
                    onRemove={() => remove(procedure)}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </CardContent>
    </Card>
  );
}

function ProcedureRow({
  procedure,
  name,
  locked,
  onEdit,
  onRemove,
}: {
  procedure: ProcedureView;
  name: string;
  /** The form is open. */
  locked: boolean;
  onEdit(): void;
  onRemove(): Promise<void>;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const [busy, setBusy] = useState(false);
  const details = [
    procedure.code && t('procedures.code', { code: procedure.code }),
    procedure.cnamCode && t('procedures.cnam', { code: procedure.cnamCode }),
  ].filter(Boolean);
  return (
    <li className="flex flex-wrap items-center gap-3 p-3 text-sm">
      <div className="min-w-0 flex-1 break-words">
        <bdi className="font-medium">{name}</bdi>
        {details.length > 0 && (
          <span className="block text-xs text-muted-foreground">{details.join(' · ')}</span>
        )}
      </div>
      <span className={cn('tabular-nums', procedure.feeMillimes === null && 'text-xs')}>
        {procedure.feeMillimes === null
          ? t('procedures.noFee')
          : formatMoney(procedure.feeMillimes, LANGUAGES[preferences.language].intlLocale)}
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || locked}
        aria-label={t('procedures.editNamed', { name })}
        onClick={onEdit}
      >
        {t('procedures.edit')}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || locked}
        aria-label={t('procedures.removeNamed', { name })}
        onClick={() => {
          setBusy(true);
          void onRemove().finally(() => setBusy(false));
        }}
      >
        {t('procedures.remove')}
      </Button>
    </li>
  );
}

/** The amount typed in dinars; null when nothing is typed, undefined when it is not one. */
function readFee(text: string): Millimes | null | undefined {
  if (!text.trim()) return null;
  try {
    const amount = parseAmount(text);
    return amount < 0 ? undefined : amount;
  } catch {
    return undefined;
  }
}

/** Written so that parseAmount() reads the same amount back. */
const feeText = (fee: Millimes | null) =>
  fee === null ? '' : formatMoney(fee, 'fr-TN', { withSymbol: false });

type TextField = 'nameFr' | 'nameAr' | 'nameEn' | 'code' | 'cnamCode';

function ProcedureForm({
  procedure,
  onCancel,
  onSaved,
}: {
  /** The procedure being changed; null for a new one. */
  procedure: ProcedureView | null;
  onCancel(): void;
  onSaved(procedures: ProcedureView[]): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const [texts, setTexts] = useState<Record<TextField, string>>({
    nameFr: procedure?.nameFr ?? '',
    nameAr: procedure?.nameAr ?? '',
    nameEn: procedure?.nameEn ?? '',
    code: procedure?.code ?? '',
    cnamCode: procedure?.cnamCode ?? '',
  });
  const [category, setCategory] = useState<ProcedureCategory>(
    procedure?.category ?? PROCEDURE_CATEGORIES[0],
  );
  const [fee, setFee] = useState(feeText(procedure?.feeMillimes ?? null));
  const [errors, setErrors] = useState<
    FieldErrors<TextField | 'category' | 'feeMillimes' | '_form'>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const amount = readFee(fee);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const checked = validateWith(ProcedureInputSchema, {
      ...texts,
      category,
      feeMillimes: amount === undefined || (amount ?? 0) > MAX_FEE ? null : amount,
    });
    const feeError =
      amount === undefined
        ? { feeMillimes: { key: 'validation.amount' } }
        : (amount ?? 0) > MAX_FEE
          ? { feeMillimes: { key: 'validation.amountMax' } }
          : null;
    setErrors({ ...(checked.ok ? {} : checked.errors), ...feeError });
    setError(null);
    if (!checked.ok || feeError) return;
    setBusy(true);
    try {
      onSaved(
        await call(
          procedure
            ? window.dcm.procedures.update(procedure.id, procedure.version, checked.data)
            : window.dcm.procedures.add(checked.data),
        ),
      );
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };

  const text = (name: TextField, dir: 'ltr' | 'rtl', hint?: string) => (
    <Field label={t(`procedures.fields.${name}`)} hint={hint} error={fieldMessage(t, errors[name])}>
      {(props) => (
        <Input
          {...props}
          dir={dir}
          autoComplete="off"
          autoFocus={name === 'nameFr'}
          value={texts[name]}
          onChange={(e) => setTexts((v) => ({ ...v, [name]: e.target.value }))}
        />
      )}
    </Field>
  );
  return (
    <form
      className="flex flex-col gap-4 rounded-lg border bg-muted/40 p-4"
      noValidate
      aria-label={
        procedure
          ? t('procedures.editNamed', { name: procedureName(procedure, preferences.language) })
          : t('procedures.add')
      }
      onSubmit={(e) => void submit(e)}
    >
      <div className="grid items-start gap-4 sm:grid-cols-2">
        {text('nameFr', 'ltr')}
        {text('nameAr', 'rtl')}
        {text('nameEn', 'ltr')}
        <Field label={t('procedures.fields.category')}>
          {(props) => (
            <select
              {...props}
              className={cn(controlClass, 'h-9')}
              value={category}
              onChange={(e) => setCategory(e.target.value as ProcedureCategory)}
            >
              {PROCEDURE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {t(`procedures.categories.${c}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field
          label={t('procedures.fields.fee')}
          // "1.500" is one dinar and a half here: the amount is shown as it was understood.
          hint={
            amount
              ? t('procedures.feeRead', {
                  amount: formatMoney(amount, LANGUAGES[preferences.language].intlLocale),
                })
              : t('procedures.feeHint')
          }
          error={fieldMessage(t, errors.feeMillimes)}
        >
          {(props) => (
            <Input
              {...props}
              dir="ltr"
              inputMode="decimal"
              autoComplete="off"
              value={fee}
              onChange={(e) => setFee(e.target.value)}
            />
          )}
        </Field>
        {text('code', 'ltr', t('procedures.codeHint'))}
        {text('cnamCode', 'ltr', t('procedures.cnamHint'))}
      </div>
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('actions.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('actions.save')}
        </Button>
      </div>
    </form>
  );
}
