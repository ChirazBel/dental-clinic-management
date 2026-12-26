/** Public holidays, leave and other closed days (T3.7). */
import { clinicDateKey } from '@dcm/i18n';
import { tunisianHolidays, type HolidayDates } from '@dcm/shared';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CLOSURE_REASONS,
  ClosureInputSchema,
  type ClosureInput,
  type PlannedClosureView,
} from '../../../../shared/opening';
import { ClosureName } from '../../components/opening';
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
import { errorMessage } from '../../lib/errors';
import { formatCalendarDate } from '../../lib/patient-display';
import { usePreferences } from '../../lib/preferences';
import { useLoader } from '../../lib/use-loader';
import { cn } from '../../lib/utils';
import { fieldMessage, validateWith, type FieldErrors } from '../../lib/validation';
import { controlClass } from '../patients/PatientForm';

const fetchClosures = () => call(window.dcm.opening.closures());

export function ClosuresSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const [loaded, reload] = useLoader(fetchClosures);
  const [mode, setMode] = useState<'closure' | 'holidays' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const planned = loaded.kind === 'ready' ? loaded.data : null;
  const close = () => setMode(null);
  const added = () => {
    toast.success(t('opening.closuresSaved'));
    close();
    reload();
  };
  const remove = async (c: PlannedClosureView) => {
    setError(null);
    try {
      await call(window.dcm.opening.removeClosure(c.id, c.version));
      toast.success(t('opening.closureRemoved'));
    } catch (e) {
      setError(errorMessage(t, e));
    }
    reload();
  };
  return (
    <Card data-testid="closures">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('opening.closuresTitle')}</CardTitle>
          <CardDescription>{t('opening.closuresDescription')}</CardDescription>
        </div>
        {!mode && planned && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setMode('holidays')}>
              {t('opening.addHolidays')}
            </Button>
            <Button size="sm" onClick={() => setMode('closure')}>
              {t('opening.addClosure')}
            </Button>
          </div>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {mode === 'closure' && <ClosureForm onCancel={close} onAdded={added} />}
        {mode === 'holidays' && planned && (
          <HolidaysForm planned={planned} onCancel={close} onAdded={added} />
        )}
        {error && <FormAlert>{error}</FormAlert>}
        {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
        {loaded.kind === 'loading' && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('status.loading')}
          </p>
        )}
        {planned?.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('opening.noClosures')}</p>
        )}
        {planned && planned.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {planned.map((c) => (
              <ClosureRow key={c.id} closure={c} onRemove={() => remove(c)} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function ClosureRow({
  closure: c,
  onRemove,
}: {
  closure: PlannedClosureView;
  onRemove(): Promise<void>;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const [busy, setBusy] = useState(false);
  const date = (key: string) => formatCalendarDate(key, preferences.language);
  const dates =
    c.from === c.to ? date(c.from) : t('opening.fromTo', { from: date(c.from), to: date(c.to) });
  return (
    <li className="flex flex-wrap items-center gap-3 p-3 text-sm">
      <div className="min-w-0 flex-1 break-words">
        <span className="font-medium">
          <ClosureName closure={c} />
        </span>
        <span className="block text-xs text-muted-foreground">
          {dates}
          {c.label && <> · {t(`opening.reasons.${c.reason}`)}</>}
        </span>
        {c.booked > 0 && (
          <span className="mt-1 block text-xs font-medium">
            {t('opening.booked', { count: c.booked })}
          </span>
        )}
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        aria-label={t('opening.removeNamed', {
          name: c.label ?? t(`opening.reasons.${c.reason}`),
          dates,
        })}
        onClick={() => {
          setBusy(true);
          void onRemove().finally(() => setBusy(false));
        }}
      >
        {t('opening.remove')}
      </Button>
    </li>
  );
}

interface FormProps {
  onCancel(): void;
  onAdded(): void;
}

/** Sends closures; the form stays open, with the message, when they are refused. */
function useAddClosures(onAdded: () => void) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const add = async (closures: ClosureInput[]) => {
    setBusy(true);
    setError(null);
    try {
      await call(window.dcm.opening.addClosures(closures));
      onAdded();
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };
  return { add, error, setError, busy };
}

function FormButtons({
  busy,
  label,
  onCancel,
}: {
  busy: boolean;
  label: string;
  onCancel(): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="outline" onClick={onCancel}>
        {t('actions.cancel')}
      </Button>
      <Button type="submit" disabled={busy}>
        {label}
      </Button>
    </div>
  );
}

function ClosureForm({ onCancel, onAdded }: FormProps) {
  const { t } = useTranslation();
  const { add, error, busy } = useAddClosures(onAdded);
  const [values, setValues] = useState({ from: '', to: '', reason: 'leave', label: '' });
  const [errors, setErrors] = useState<FieldErrors<keyof typeof values | '_form'>>({});
  const set = (part: Partial<typeof values>) => setValues((v) => ({ ...v, ...part }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    // One day is the usual case: the last day may be left empty.
    const checked = validateWith(ClosureInputSchema, { ...values, to: values.to || values.from });
    setErrors(checked.ok ? {} : checked.errors);
    if (checked.ok) void add([checked.data]);
  };
  return (
    <form
      className="flex flex-col gap-4 rounded-lg border bg-muted/40 p-4"
      noValidate
      aria-label={t('opening.addClosure')}
      onSubmit={submit}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('opening.fields.from')} error={fieldMessage(t, errors.from)}>
          {(props) => (
            <Input
              {...props}
              type="date"
              dir="ltr"
              autoFocus
              value={values.from}
              onChange={(e) => set({ from: e.target.value })}
            />
          )}
        </Field>
        <Field
          label={t('opening.fields.to')}
          hint={t('opening.toHint')}
          error={errors.from ? null : fieldMessage(t, errors.to)}
        >
          {(props) => (
            <Input
              {...props}
              type="date"
              dir="ltr"
              value={values.to}
              onChange={(e) => set({ to: e.target.value })}
            />
          )}
        </Field>
        <Field label={t('opening.fields.reason')} error={fieldMessage(t, errors.reason)}>
          {(props) => (
            <select
              {...props}
              className={cn(controlClass, 'h-9')}
              value={values.reason}
              onChange={(e) => set({ reason: e.target.value })}
            >
              {CLOSURE_REASONS.toReversed().map((r) => (
                <option key={r} value={r}>
                  {t(`opening.reasons.${r}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field
          label={t('opening.fields.label')}
          hint={t('opening.labelHint')}
          error={fieldMessage(t, errors.label)}
        >
          {(props) => (
            <Input
              {...props}
              dir="auto"
              autoComplete="off"
              value={values.label}
              onChange={(e) => set({ label: e.target.value })}
            />
          )}
        </Field>
      </div>
      {error && <FormAlert>{error}</FormAlert>}
      <FormButtons busy={busy} label={t('opening.addClosure')} onCancel={onCancel} />
    </form>
  );
}

interface HolidayRow extends HolidayDates {
  chosen: boolean;
}

/** Holidays of a year still to come and not entered yet. */
function proposals(year: number, planned: PlannedClosureView[]): HolidayRow[] {
  const today = clinicDateKey(Date.now());
  // Another date of the same holiday, within a month, is the same one with a corrected date.
  const near = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) < 30 * 86_400_000;
  return tunisianHolidays(year)
    .filter((h) => h.to >= today)
    .filter((h) => !planned.some((c) => c.reason === h.holiday && near(c.from, h.from)))
    .map((h) => ({ ...h, chosen: true }));
}

function HolidaysForm({
  planned,
  onCancel,
  onAdded,
}: FormProps & { planned: PlannedClosureView[] }) {
  const { t } = useTranslation();
  const { add, error, setError, busy } = useAddClosures(onAdded);
  const [thisYear] = useState(() => Number(clinicDateKey(Date.now()).slice(0, 4)));
  const [year, setYear] = useState(() =>
    proposals(thisYear, planned).length > 0 ? thisYear : thisYear + 1,
  );
  const [rows, setRows] = useState(() => proposals(year, planned));
  const change = (index: number, part: Partial<HolidayRow>) => {
    setRows((all) => all.map((row, i) => (i === index ? { ...row, ...part } : row)));
    setError(null);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const chosen: ClosureInput[] = [];
    for (const { holiday, from, to } of rows.filter((r) => r.chosen)) {
      const checked = validateWith(ClosureInputSchema, { from, to, reason: holiday });
      if (!checked.ok) {
        setError(`${t(`opening.reasons.${holiday}`)} – ${t('validation.closureRange')}`);
        return;
      }
      chosen.push(checked.data);
    }
    if (chosen.length === 0) setError(t('opening.chooseHoliday'));
    else void add(chosen);
  };
  return (
    <form
      className="flex flex-col gap-4 rounded-lg border bg-muted/40 p-4"
      noValidate
      aria-label={t('opening.addHolidays')}
      onSubmit={submit}
    >
      <p className="text-sm">{t('opening.holidaysHint')}</p>
      <div className="max-w-40">
        <Field label={t('opening.fields.year')}>
          {(props) => (
            <select
              {...props}
              className={cn(controlClass, 'h-9')}
              value={year}
              onChange={(e) => {
                const next = Number(e.target.value);
                setYear(next);
                setRows(proposals(next, planned));
                setError(null);
              }}
            >
              {[thisYear, thisYear + 1].map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      {rows.length === 0 && <p className="text-sm">{t('opening.allHolidays')}</p>}
      {rows.length > 0 && (
        <ul className="divide-y rounded-lg border bg-card">
          {rows.map((row, index) => {
            const name = t(`opening.reasons.${row.holiday}`);
            return (
              <li
                key={`${row.holiday}-${index}`}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3"
              >
                <Checkbox
                  className="min-w-48 flex-1"
                  label={
                    <>
                      {name}{' '}
                      {row.estimated && <Badge tone="warning">{t('opening.estimated')}</Badge>}
                    </>
                  }
                  checked={row.chosen}
                  onChange={(e) => change(index, { chosen: e.target.checked })}
                />
                {(['from', 'to'] as const).map((side) => (
                  <Input
                    key={side}
                    type="date"
                    dir="ltr"
                    className="w-40"
                    disabled={!row.chosen}
                    aria-label={`${name}, ${t(`opening.fields.${side}`)}`}
                    value={row[side]}
                    onChange={(e) => change(index, { [side]: e.target.value })}
                  />
                ))}
              </li>
            );
          })}
        </ul>
      )}
      {error && <FormAlert>{error}</FormAlert>}
      <FormButtons busy={busy} label={t('opening.addChosen')} onCancel={onCancel} />
    </form>
  );
}
