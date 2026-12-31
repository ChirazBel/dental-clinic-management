/**
 * Treatment plans of a patient (T4.5): what is proposed, phase by phase, the other options, the
 * estimate and the answer of the patient. Shown only to roles that may read them.
 */
import { formatDate, LANGUAGES } from '@dcm/i18n';
import {
  type FdiCode,
  formatMoney,
  type Millimes,
  PERMANENT_TEETH,
  PRIMARY_TEETH,
} from '@dcm/shared';
import { useCallback, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { surfacesOf, type Surface } from '../../../../shared/chart';
import type { PatientView } from '../../../../shared/patients';
import {
  byPhase,
  canBeAccepted,
  estimate,
  MAX_ITEMS,
  MAX_PHASES,
  nextStatuses,
  PlanInputSchema,
  type PlanInput,
  type PlanItemView,
  type PlanStatus,
  type PlanView,
} from '../../../../shared/plans';
import {
  PROCEDURE_CATEGORIES,
  procedureName,
  type ProcedureView,
} from '../../../../shared/procedures';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { Checkbox, Field, FormAlert, Input } from '../../components/ui/input';
import { useToast } from '../../components/ui/toast';
import { call } from '../../lib/bridge';
import { useDentalWords } from '../../lib/dental-words';
import { errorMessage } from '../../lib/errors';
import { feeText, readFee } from '../../lib/fees';
import { patientNames } from '../../lib/patient-display';
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { useLoader } from '../../lib/use-loader';
import { cn } from '../../lib/utils';
import { fieldMessage, validateWith } from '../../lib/validation';
import { controlClass } from './PatientForm';

const TONES = {
  draft: 'neutral',
  accepted: 'success',
  declined: 'neutral',
  completed: 'info',
  stopped: 'warning',
} as const satisfies Record<PlanStatus, string>;

function usePlans(patientId: string) {
  return useLoader(useCallback(() => call(window.dcm.plans.list(patientId)), [patientId]));
}

function useMoney() {
  const { preferences } = usePreferences();
  return (amount: Millimes) => formatMoney(amount, LANGUAGES[preferences.language].intlLocale);
}

/** On the patient file: whether there are plans, and the way to them. */
export function PlansCard({ patientId }: { patientId: string }) {
  const { t } = useTranslation();
  const [loaded] = usePlans(patientId);
  const plans = loaded.kind === 'ready' ? loaded.data : null;
  const accepted = plans?.filter((p) => p.status === 'accepted') ?? [];
  return (
    <Card data-testid="plans-card">
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <CardTitle>{t('plans.title')}</CardTitle>
          <CardDescription>
            {loaded.kind === 'loading' && t('status.loading')}
            {plans &&
              (plans.length > 0 ? t('plans.summary', { count: plans.length }) : t('plans.empty'))}
          </CardDescription>
          {accepted.map((plan) => (
            <p key={plan.id} className="text-sm break-words">
              {t('plans.underWay')} <bdi className="font-medium">{plan.title}</bdi>
            </p>
          ))}
        </div>
        <Button size="sm" asChild>
          <Link to={`/patients/${patientId}/plans`}>{t('plans.open')}</Link>
        </Button>
      </CardHeader>
      {loaded.kind === 'error' && (
        <CardContent>
          <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>
        </CardContent>
      )}
    </Card>
  );
}

/** What the form is open for: a new plan, another option of a plan, or a draft to change. */
type Editing = { kind: 'new' } | { kind: 'option' | 'edit'; plan: PlanView };

export function PlansPage({ patient }: { patient: PatientView }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const { can } = useSession();
  const toast = useToast();
  const [loaded, reload, show] = usePlans(patient.id);
  const [editing, setEditing] = useState<Editing | null>(null);
  const write = can('clinical.plan.write');
  const plans = loaded.kind === 'ready' ? loaded.data : null;
  const groups = [...new Set(plans?.map((p) => p.optionGroup))];
  const form = editing && (
    <PlanForm
      key={editing.kind === 'new' ? 'new' : `${editing.kind}-${editing.plan.id}`}
      patientId={patient.id}
      editing={editing}
      onCancel={() => {
        setEditing(null);
        // After a refused change, show the plans as they are now.
        reload();
      }}
      onSaved={(saved) => {
        toast.success(t('plans.saved'));
        setEditing(null);
        show(saved);
      }}
    />
  );
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="text-sm">
          <bdi className="font-medium">{patientNames(patient, preferences.language).primary}</bdi>{' '}
          <span className="ltr-isolate text-muted-foreground">{patient.fileNumber}</span>
        </p>
        <Button size="sm" variant="outline" asChild>
          <Link to={`/patients/${patient.id}`}>{t('chart.backToFile')}</Link>
        </Button>
      </div>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold">{t('plans.title')}</h2>
          <p className="text-sm text-muted-foreground">{t('plans.description')}</p>
        </div>
        {write && plans && !editing && (
          <Button size="sm" onClick={() => setEditing({ kind: 'new' })}>
            {t('plans.add')}
          </Button>
        )}
      </div>
      {editing?.kind === 'new' && form}
      {loaded.kind === 'loading' && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('status.loading')}
        </p>
      )}
      {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
      {plans?.length === 0 && !editing && (
        <p className="text-sm text-muted-foreground">{t('plans.empty')}</p>
      )}
      {groups.map((group) => {
        // Option A before option B: in the order they were written.
        const options = plans!.filter((p) => p.optionGroup === group).toReversed();
        const content = options.map((plan) =>
          editing?.kind === 'edit' && editing.plan.id === plan.id ? (
            <div key={plan.id}>{form}</div>
          ) : (
            <PlanCard
              key={plan.id}
              plan={plan}
              otherDrafts={options.some((p) => p.id !== plan.id && p.status === 'draft')}
              write={write && !editing}
              onEdit={(kind) => setEditing({ kind, plan })}
              onChanged={show}
              onRefused={reload}
            />
          ),
        );
        return (
          <div key={group} className="flex flex-col gap-4">
            {editing?.kind === 'option' && editing.plan.optionGroup === group && form}
            {options.length > 1 ? (
              <section
                aria-label={t('plans.options', { count: options.length })}
                className="flex flex-col gap-4 rounded-xl border border-dashed p-4"
              >
                <h3 className="text-sm font-medium">
                  {t('plans.options', { count: options.length })}
                </h3>
                {content}
              </section>
            ) : (
              content
            )}
          </div>
        );
      })}
    </>
  );
}

function PlanCard({
  plan,
  otherDrafts,
  write,
  onEdit,
  onChanged,
  onRefused,
}: {
  plan: PlanView;
  /** Accepting this plan declines other options. */
  otherDrafts: boolean;
  write: boolean;
  onEdit(kind: 'edit' | 'option'): void;
  onChanged(plans: PlanView[]): void;
  onRefused(): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const toast = useToast();
  const money = useMoney();
  const [accepting, setAccepting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const day = (at: string) => formatDate(new Date(at), preferences.language, 'medium');
  const { total, undecided } = estimate(plan.items);
  const phases = byPhase(plan.items);
  const { statusChanged: changed, accepted } = plan;

  const setStatus = async (status: PlanStatus) => {
    setBusy(true);
    setError(null);
    try {
      const plans = await call(window.dcm.plans.setStatus(plan.id, plan.version, status));
      toast.success(t('plans.statusSaved'));
      setAccepting(false);
      onChanged(plans);
    } catch (e) {
      setError(errorMessage(t, e));
      onRefused();
    }
    setBusy(false);
  };

  return (
    <Card data-testid="plan" role="group" aria-label={plan.title}>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <CardTitle className="break-words">
            <bdi>{plan.title}</bdi>
          </CardTitle>
          <CardDescription>
            {t('plans.written', { date: day(plan.createdAt) })}
            {plan.createdBy && (
              <>
                {' · '}
                <bdi>{plan.createdBy}</bdi>
              </>
            )}
          </CardDescription>
          {accepted && (
            <p className="text-sm">
              {t('plans.acceptedOn', {
                date: day(accepted.at),
                amount: money(accepted.totalMillimes),
              })}
            </p>
          )}
          {changed && plan.status !== 'accepted' && plan.status !== 'draft' && (
            <p className="text-sm">
              {t(`plans.statusOn.${plan.status}`, { date: day(changed.at) })}
            </p>
          )}
        </div>
        <Badge tone={TONES[plan.status]}>{t(`plans.statuses.${plan.status}`)}</Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {plan.items.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('plans.noItems')}</p>
        )}
        {phases.map(({ phase, items }) => (
          <section key={phase} aria-label={t('plans.phase', { phase })}>
            <div className="mb-1.5 flex justify-between gap-4 text-sm font-medium">
              <h4>{t('plans.phase', { phase })}</h4>
              {phases.length > 1 && (
                <span className="px-3 tabular-nums">{money(estimate(items).total)}</span>
              )}
            </div>
            <ul className="divide-y rounded-lg border">
              {items.map((item) => (
                <PlanItem key={item.id} item={item} />
              ))}
            </ul>
          </section>
        ))}
        {plan.items.length > 0 && (
          <div>
            <p className="flex justify-between gap-4 border-t px-3 pt-3 text-sm font-semibold">
              <span>{t('plans.total')}</span>
              <span className="tabular-nums" data-testid="plan-total">
                {money(total)}
              </span>
            </p>
            {undecided > 0 && (
              <p className="px-3 pt-1 text-xs text-warning">
                {t('plans.undecided', { count: undecided })}
              </p>
            )}
          </div>
        )}
        {error && <FormAlert>{error}</FormAlert>}
        {accepting && write && (
          <div
            role="group"
            aria-label={t('plans.acceptTitle')}
            className="flex flex-col gap-3 rounded-lg border bg-muted/40 p-4 text-sm"
          >
            <p className="font-semibold">{t('plans.acceptTitle')}</p>
            <p>{t('plans.acceptHint', { amount: money(total) })}</p>
            {otherDrafts && <p>{t('plans.acceptOthers')}</p>}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setAccepting(false)}>
                {t('actions.cancel')}
              </Button>
              <Button size="sm" disabled={busy} onClick={() => void setStatus('accepted')}>
                {t('plans.acceptConfirm')}
              </Button>
            </div>
          </div>
        )}
        {write && !accepting && (
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              aria-label={t('plans.addOptionNamed', { title: plan.title })}
              onClick={() => onEdit('option')}
            >
              {t('plans.addOption')}
            </Button>
            {plan.status === 'draft' && (
              <Button
                size="sm"
                variant="outline"
                aria-label={t('plans.editNamed', { title: plan.title })}
                onClick={() => onEdit('edit')}
              >
                {t('actions.edit')}
              </Button>
            )}
            {nextStatuses(plan.status).map((status) => {
              if (status === 'accepted' && !accepted) {
                // Said above why not: nothing to do yet, or a fee that is not decided.
                return canBeAccepted(plan.items) ? (
                  <Button key={status} size="sm" onClick={() => setAccepting(true)}>
                    {t('plans.moves.accepted')}
                  </Button>
                ) : null;
              }
              const back = status === 'accepted' || status === 'draft';
              return (
                <Button
                  key={status}
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void setStatus(status)}
                >
                  {t(back ? 'plans.moves.reopen' : `plans.moves.${status}`)}
                </Button>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function PlanItem({ item }: { item: PlanItemView }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const { toothName, surfaceName } = useDentalWords();
  const money = useMoney();
  const { tooth, surfaces } = item;
  return (
    <li className="flex items-start gap-4 p-3 text-sm">
      <div className="min-w-0 flex-1 break-words">
        <bdi className="font-medium">{procedureName(item, preferences.language)}</bdi>
        {tooth !== null && (
          <span className="block text-xs text-muted-foreground">
            {t('plans.onTooth', { tooth, name: toothName(tooth) })}
            {surfaces.length > 0 &&
              ` (${surfaces.map((s) => surfaceName(tooth, s)).join(t('chart.separator'))})`}
          </span>
        )}
      </div>
      <span className={cn('tabular-nums', item.feeMillimes === null && 'text-xs text-warning')}>
        {item.feeMillimes === null ? t('plans.noFee') : money(item.feeMillimes)}
      </span>
    </li>
  );
}

interface Row {
  key: number;
  /** Null for an item that is not saved yet. */
  id: string | null;
  procedureId: string;
  name: string;
  phase: number;
  tooth: FdiCode | null;
  surfaces: Surface[];
  fee: string;
}

function PlanForm({
  patientId,
  editing,
  onCancel,
  onSaved,
}: {
  patientId: string;
  editing: Editing;
  onCancel(): void;
  onSaved(plans: PlanView[]): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const money = useMoney();
  const [procedures] = useLoader(fetchProcedures);
  const source = editing.kind === 'new' ? null : editing.plan;
  const [title, setTitle] = useState(editing.kind === 'edit' ? editing.plan.title : '');
  const [rows, setRows] = useState<Row[]>(
    () =>
      source?.items.map((item, key) => ({
        ...item,
        key,
        id: editing.kind === 'edit' ? item.id : null,
        name: procedureName(item, preferences.language),
        fee: feeText(item.feeMillimes),
      })) ?? [],
  );
  const [chosen, setChosen] = useState('');
  const [titleError, setTitleError] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const label =
    editing.kind === 'new'
      ? t('plans.add')
      : t(editing.kind === 'edit' ? 'plans.editNamed' : 'plans.addOptionNamed', {
          title: editing.plan.title,
        });
  const list = procedures.kind === 'ready' ? procedures.data : [];
  const { total } = estimate(rows.map((row) => ({ feeMillimes: readFee(row.fee).amount })));

  const change = (key: number, changes: Partial<Row>) =>
    setRows((all) => all.map((row) => (row.key === key ? { ...row, ...changes } : row)));

  const add = () => {
    const procedure = list.find((p) => p.id === chosen);
    if (!procedure) return;
    setRows((all) => [
      ...all,
      {
        key: Math.max(-1, ...all.map((row) => row.key)) + 1,
        id: null,
        procedureId: procedure.id,
        name: procedureName(procedure, preferences.language),
        phase: all.at(-1)?.phase ?? 1,
        tooth: null,
        surfaces: [],
        fee: feeText(procedure.feeMillimes),
      },
    ]);
    setChosen('');
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const input: PlanInput = {
      title,
      items: rows.map(({ id, procedureId, phase, tooth, surfaces, fee }) => {
        return { id, procedureId, phase, tooth, surfaces, feeMillimes: readFee(fee).amount };
      }),
    };
    const result = validateWith(PlanInputSchema, input);
    setChecked(true);
    setTitleError(result.ok ? null : fieldMessage(t, result.errors.title));
    setError(!result.ok && !result.errors.title ? t('validation.invalid') : null);
    if (!result.ok || rows.some((row) => readFee(row.fee).error)) return;
    setBusy(true);
    try {
      onSaved(
        await call(
          editing.kind === 'edit'
            ? window.dcm.plans.update(editing.plan.id, editing.plan.version, input)
            : window.dcm.plans.create(patientId, input, source?.id ?? null),
        ),
      );
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4 rounded-xl border bg-card p-4"
      noValidate
      aria-label={label}
      onSubmit={(e) => void submit(e)}
    >
      <p className="text-sm font-semibold">{label}</p>
      <Field label={t('plans.fields.title')} hint={t('plans.titleHint')} error={titleError}>
        {(props) => (
          <Input
            {...props}
            dir="auto"
            autoComplete="off"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        )}
      </Field>
      {rows.length > 0 && (
        <ul className="flex flex-col gap-3">
          {rows.map((row) => (
            <ItemRow
              key={row.key}
              row={row}
              checked={checked}
              onChange={(changes) => change(row.key, changes)}
              onRemove={() => setRows((all) => all.filter((other) => other.key !== row.key))}
            />
          ))}
        </ul>
      )}
      {procedures.kind === 'error' && <FormAlert>{errorMessage(t, procedures.error)}</FormAlert>}
      {procedures.kind === 'ready' && list.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('plans.noProcedures')}</p>
      )}
      {list.length > 0 && rows.length < MAX_ITEMS && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field label={t('plans.fields.procedure')}>
              {(props) => (
                <select
                  {...props}
                  className={cn(controlClass, 'h-9')}
                  value={chosen}
                  onChange={(e) => setChosen(e.target.value)}
                >
                  <option value="">{t('plans.chooseProcedure')}</option>
                  {PROCEDURE_CATEGORIES.map((category) => {
                    const offered = list.filter((p) => p.category === category);
                    return offered.length === 0 ? null : (
                      <optgroup key={category} label={t(`procedures.categories.${category}`)}>
                        {offered.map((p) => (
                          <option key={p.id} value={p.id}>
                            {procedureName(p, preferences.language)}
                          </option>
                        ))}
                      </optgroup>
                    );
                  })}
                </select>
              )}
            </Field>
          </div>
          <Button type="button" variant="outline" disabled={!chosen} onClick={add}>
            {t('plans.addItem')}
          </Button>
        </div>
      )}
      <p className="flex justify-between gap-4 border-t pt-3 text-sm font-semibold">
        <span>{t('plans.total')}</span>
        <span className="tabular-nums" data-testid="form-total">
          {money(total)}
        </span>
      </p>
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

const fetchProcedures = (): Promise<ProcedureView[]> => call(window.dcm.plans.procedures());

const PHASES = Array.from({ length: MAX_PHASES }, (_, i) => i + 1);

function ItemRow({
  row,
  checked,
  onChange,
  onRemove,
}: {
  row: Row;
  /** After an attempt to save, what is wrong is shown. */
  checked: boolean;
  onChange(changes: Partial<Row>): void;
  onRemove(): void;
}) {
  const { t } = useTranslation();
  const { toothName, surfaceName } = useDentalWords();
  const { tooth, surfaces } = row;
  const { error } = readFee(row.fee);
  const teeth = (codes: readonly FdiCode[]) =>
    codes.map((code) => (
      <option key={code} value={code}>
        {code} · {toothName(code)}
      </option>
    ));
  return (
    <li>
      <fieldset className="flex flex-col gap-3 rounded-lg border p-3">
        <legend className="px-1 text-sm font-medium">
          <bdi>{row.name}</bdi>
        </legend>
        <div className="grid items-start gap-3 sm:grid-cols-[7rem_1fr_9rem_auto]">
          <Field label={t('plans.fields.phase')}>
            {(props) => (
              <select
                {...props}
                className={cn(controlClass, 'h-9')}
                value={row.phase}
                onChange={(e) => onChange({ phase: Number(e.target.value) })}
              >
                {PHASES.map((phase) => (
                  <option key={phase} value={phase}>
                    {phase}
                  </option>
                ))}
              </select>
            )}
          </Field>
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
          <Field
            label={t('plans.fields.fee')}
            error={checked && error ? fieldMessage(t, error) : null}
          >
            {(props) => (
              <Input
                {...props}
                dir="ltr"
                inputMode="decimal"
                autoComplete="off"
                value={row.fee}
                onChange={(e) => onChange({ fee: e.target.value })}
              />
            )}
          </Field>
          <Button
            type="button"
            variant="outline"
            className="sm:mt-[1.625rem]"
            aria-label={t('plans.removeItemNamed', { name: row.name })}
            onClick={onRemove}
          >
            {t('plans.removeItem')}
          </Button>
        </div>
        {tooth !== null && (
          <div
            role="group"
            aria-label={t('plans.fields.surfaces')}
            className="flex flex-wrap gap-4"
          >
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
        )}
      </fieldset>
    </li>
  );
}
