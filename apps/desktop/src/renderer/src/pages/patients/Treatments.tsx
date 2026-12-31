/** Treatments done, on the patient file (T4.7). Shown only to roles that may read the chart. */
import { clinicDateKey, formatDate, formatDateKey, formatTime } from '@dcm/i18n';
import { useCallback, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { PlanItemView } from '../../../../shared/plans';
import { procedureName } from '../../../../shared/procedures';
import {
  TreatmentInputSchema,
  WithdrawalReasonInput,
  type TreatmentView,
} from '../../../../shared/treatments';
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
import { feeText, readFee } from '../../lib/fees';
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { useLoader } from '../../lib/use-loader';
import { cn } from '../../lib/utils';
import { fieldMessage, issueMessage, validateWith, type FieldErrors } from '../../lib/validation';
import { controlClass } from './PatientForm';
import {
  ProcedureOptions,
  SurfacesField,
  ToothField,
  ToothWords,
  useMoney,
  type Place,
} from './treatment-fields';

/** Shown before the user asks for the older ones. */
const RECENT = 5;

export function TreatmentsCard({ patientId }: { patientId: string }) {
  const { t } = useTranslation();
  const { can } = useSession();
  // A write returns the new list, which is shown at once.
  const [loaded, , show] = useLoader(
    useCallback(() => call(window.dcm.treatments.list(patientId)), [patientId]),
  );
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const write = can('clinical.chart.write');
  const treatments = loaded.kind === 'ready' ? loaded.data : null;
  const shown = treatments && (all ? treatments : treatments.slice(0, RECENT));
  return (
    <Card data-testid="treatments">
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('treatments.title')}</CardTitle>
          {treatments?.length === 0 && <CardDescription>{t('treatments.empty')}</CardDescription>}
        </div>
        {write && treatments && !adding && (
          <Button size="sm" onClick={() => setAdding(true)}>
            {t('treatments.add')}
          </Button>
        )}
      </CardHeader>
      {(loaded.kind !== 'ready' || adding || loaded.data.length > 0) && (
        <CardContent className="flex flex-col gap-4">
          {loaded.kind === 'loading' && (
            <p role="status" className="text-sm text-muted-foreground">
              {t('status.loading')}
            </p>
          )}
          {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
          {adding && (
            <NewTreatment
              patientId={patientId}
              onClose={() => setAdding(false)}
              onSaved={(saved) => {
                setAdding(false);
                show(saved);
              }}
            />
          )}
          {shown && shown.length > 0 && (
            <ul className="divide-y rounded-lg border">
              {shown.map((treatment) => (
                <TreatmentItem
                  key={treatment.id}
                  treatment={treatment}
                  write={write}
                  onChanged={show}
                />
              ))}
            </ul>
          )}
          {treatments && shown && shown.length < treatments.length && (
            <div>
              <Button size="sm" variant="outline" onClick={() => setAll(true)}>
                {t('treatments.showOlder', { count: treatments.length - shown.length })}
              </Button>
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}

function TreatmentItem({
  treatment,
  write,
  onChanged,
}: {
  treatment: TreatmentView;
  write: boolean;
  onChanged(treatments: TreatmentView[]): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const { language } = preferences;
  const money = useMoney();
  const [withdrawing, setWithdrawing] = useState(false);
  const { withdrawn, performedBy, recordedBy, visitAt, planTitle, feeMillimes } = treatment;
  const name = procedureName(treatment, language);
  const date = formatDateKey(treatment.performedOn, language, { dateStyle: 'medium' });
  const details = [
    performedBy && t('treatments.by', { name: performedBy }),
    recordedBy && recordedBy !== performedBy && t('treatments.recordedBy', { name: recordedBy }),
    visitAt && t('treatments.visitAt', { time: formatTime(new Date(visitAt), language) }),
    planTitle && t('treatments.ofPlan', { title: planTitle }),
  ].filter(Boolean);
  return (
    <li className="flex flex-col gap-3 p-3 text-sm" data-testid="treatment">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 break-words">
          <span className="text-muted-foreground">{date}</span>{' '}
          <bdi className={cn('font-medium', withdrawn && 'line-through')}>{name}</bdi>
          <ToothWords item={treatment} />
          <span className="block text-xs text-muted-foreground">{details.join(' · ')}</span>
          {withdrawn && (
            <span className="block text-xs font-medium">
              {t('treatments.withdrawn', {
                date: formatDate(new Date(withdrawn.at), language, 'medium'),
                reason: withdrawn.reason,
              })}
            </span>
          )}
        </div>
        <span
          className={cn(
            'tabular-nums',
            withdrawn && 'line-through',
            feeMillimes === null && 'text-xs text-warning',
          )}
        >
          {feeMillimes === null ? t('plans.noFee') : money(feeMillimes)}
        </span>
        {write && !withdrawn && !withdrawing && (
          <Button
            size="sm"
            variant="outline"
            aria-label={t('treatments.withdrawNamed', { name, date })}
            onClick={() => setWithdrawing(true)}
          >
            {t('treatments.withdraw')}
          </Button>
        )}
      </div>
      {withdrawing && (
        <Withdrawal
          id={treatment.id}
          label={t('treatments.withdrawNamed', { name, date })}
          onClose={() => setWithdrawing(false)}
          onSaved={(saved) => {
            setWithdrawing(false);
            onChanged(saved);
          }}
        />
      )}
    </li>
  );
}

function Withdrawal({
  id,
  label,
  onClose,
  onSaved,
}: {
  id: string;
  label: string;
  onClose(): void;
  onSaved(treatments: TreatmentView[]): void;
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
      const saved = await call(window.dcm.treatments.withdraw(id, reason));
      toast.success(t('treatments.withdrawnSaved'));
      onSaved(saved);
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
      <Field
        label={t('treatments.fields.reason')}
        hint={t('treatments.withdrawHint')}
        error={invalid}
      >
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
        {/* "Close" and not "Cancel": the form itself cancels a treatment. */}
        <Button type="button" size="sm" variant="outline" onClick={onClose}>
          {t('actions.close')}
        </Button>
        <Button type="submit" size="sm" disabled={busy}>
          {t('treatments.withdraw')}
        </Button>
      </div>
    </form>
  );
}

/** What is left to do in the accepted plans, the procedures of the clinic, and the dentists. */
async function fetchChoices(patientId: string) {
  const [plans, procedures, dentists] = await Promise.all([
    call(window.dcm.plans.list(patientId)),
    call(window.dcm.treatments.procedures()),
    call(window.dcm.appointments.practitioners()),
  ]);
  const open = plans
    .filter((plan) => plan.status === 'accepted')
    .map((plan) => ({ ...plan, items: plan.items.filter((item) => item.doneOn === null) }))
    .filter((plan) => plan.items.length > 0);
  return { plans: open, procedures, dentists };
}

function NewTreatment({
  patientId,
  onClose,
  onSaved,
}: {
  patientId: string;
  onClose(): void;
  onSaved(treatments: TreatmentView[]): void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { view } = useSession();
  const { preferences } = usePreferences();
  const [loaded] = useLoader(useCallback(() => fetchChoices(patientId), [patientId]));
  /** The id of a plan item or of a procedure. */
  const [chosen, setChosen] = useState('');
  const [place, setPlace] = useState<Place>({ tooth: null, surfaces: [] });
  const [fee, setFee] = useState('');
  const [performedOn, setPerformedOn] = useState(() => clinicDateKey(new Date()));
  const [dentist, setDentist] = useState<string | null>(null);
  const [errors, setErrors] = useState<
    FieldErrors<'procedureId' | 'feeMillimes' | 'performedOn' | 'performedBy' | '_form'>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (loaded.kind === 'loading') {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('status.loading')}
      </p>
    );
  }
  if (loaded.kind === 'error') {
    return (
      <div className="flex flex-col items-start gap-3">
        <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>
        <Button size="sm" variant="outline" onClick={onClose}>
          {t('actions.close')}
        </Button>
      </div>
    );
  }
  const { plans, procedures, dentists } = loaded.data;
  const planned = plans.flatMap((plan) => plan.items);
  // Until the user chooses: themselves, or the only dentist.
  const performer =
    dentist ??
    dentists.find((d) => d.id === view.user?.id)?.id ??
    (dentists.length === 1 ? dentists[0]!.id : '');

  const choose = (id: string) => {
    setChosen(id);
    setErrors({});
    const item: PlanItemView | undefined = planned.find((i) => i.id === id);
    if (item) setPlace({ tooth: item.tooth, surfaces: item.surfaces });
    setFee(feeText((item ?? procedures.find((p) => p.id === id))?.feeMillimes ?? null));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const item = planned.find((i) => i.id === chosen);
    const { amount, error: feeError } = readFee(fee);
    const input = {
      procedureId: item?.procedureId ?? chosen,
      planItemId: item?.id ?? null,
      ...place,
      feeMillimes: amount,
      performedOn,
      performedBy: performer,
    };
    const checked = validateWith(TreatmentInputSchema, input);
    setErrors({
      ...(checked.ok ? {} : checked.errors),
      ...(!chosen && { procedureId: { key: 'validation.required' } }),
      ...(!performer && { performedBy: { key: 'validation.required' } }),
      ...(feeError && { feeMillimes: feeError }),
    });
    setError(null);
    if (!checked.ok || feeError) return;
    setBusy(true);
    try {
      const saved = await call(window.dcm.treatments.record(patientId, input));
      toast.success(t('treatments.saved'));
      onSaved(saved);
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4 rounded-lg border p-4"
      noValidate
      aria-label={t('treatments.add')}
      onSubmit={(e) => void submit(e)}
    >
      {procedures.length === 0 && planned.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('plans.noProcedures')}</p>
      )}
      {dentists.length === 0 && <FormAlert>{t('treatments.noDentist')}</FormAlert>}
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field label={t('treatments.fields.procedure')} error={fieldMessage(t, errors.procedureId)}>
          {(props) => (
            <select
              {...props}
              autoFocus
              className={cn(controlClass, 'h-9')}
              value={chosen}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">{t('treatments.choose')}</option>
              {plans.map((plan) => (
                <optgroup key={plan.id} label={t('treatments.planned', { title: plan.title })}>
                  {plan.items.map((item) => (
                    <option key={item.id} value={item.id}>
                      {procedureName(item, preferences.language)}
                      {item.tooth !== null && ` (${item.tooth})`}
                    </option>
                  ))}
                </optgroup>
              ))}
              <ProcedureOptions procedures={procedures} />
            </select>
          )}
        </Field>
        <ToothField value={place} onChange={(changes) => setPlace((p) => ({ ...p, ...changes }))} />
      </div>
      <SurfacesField
        value={place}
        onChange={(changes) => setPlace((p) => ({ ...p, ...changes }))}
      />
      <div className="grid items-start gap-4 sm:grid-cols-3">
        <Field label={t('plans.fields.fee')} error={fieldMessage(t, errors.feeMillimes)}>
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
        <Field
          label={t('treatments.fields.performedOn')}
          error={fieldMessage(t, errors.performedOn)}
        >
          {(props) => (
            <Input
              {...props}
              type="date"
              max={clinicDateKey(new Date())}
              value={performedOn}
              onChange={(e) => setPerformedOn(e.target.value)}
            />
          )}
        </Field>
        <Field
          label={t('treatments.fields.performedBy')}
          error={fieldMessage(t, errors.performedBy)}
        >
          {(props) => (
            <select
              {...props}
              className={cn(controlClass, 'h-9')}
              value={performer}
              onChange={(e) => setDentist(e.target.value)}
            >
              {!performer && <option value="" />}
              {dentists.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.displayName}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">{t('treatments.hint')}</p>
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          {t('actions.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('actions.save')}
        </Button>
      </div>
    </form>
  );
}
