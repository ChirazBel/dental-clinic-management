/**
 * The dental chart of a patient (T4.1, T4.3): the state of the teeth today or on a past day, the
 * findings of one tooth, and the complete history. Shown only to roles that may read it.
 */
import { clinicDateKey, formatDate, formatDateKey } from '@dcm/i18n';
import { describeTooth, isDateKey, type FdiCode } from '@dcm/shared';
import { useCallback, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  excludeEachOther,
  FINDING_END_REASONS,
  findingsOn,
  surfaceRule,
  surfacesOf,
  TOOTH_CONDITIONS,
  type Finding,
  type FindingEndReason,
  type FindingView,
  type Surface,
  type ToothCondition,
} from '../../../../shared/chart';
import type { PatientView } from '../../../../shared/patients';
import { mobilityMark, Odontogram, ToothDrawing } from '../../components/Odontogram';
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
import { chartRows, DENTITIONS, usualDentition, type ShownDentition } from '../../lib/chart';
import { errorMessage } from '../../lib/errors';
import { patientNames } from '../../lib/patient-display';
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { useLoader } from '../../lib/use-loader';
import { cn } from '../../lib/utils';
import { controlClass } from './PatientForm';

function useChart(patientId: string) {
  return useLoader(useCallback(() => call(window.dcm.chart.get(patientId)), [patientId]));
}

/** Words for teeth, faces and findings in the language of the user. */
function useDentalWords() {
  const { t } = useTranslation();
  const separator = t('chart.separator');
  const toothName = (tooth: FdiCode) => {
    const { position, dentition, arch, side } = describeTooth(tooth);
    return t(`chart.toothName.${dentition}`, {
      kind: t(`chart.kinds.${dentition}.${position}`),
      place: t(`chart.places.${arch}_${side}`),
    });
  };
  const surfaceName = (tooth: FdiCode, surface: Surface) =>
    t(
      surface === 'L' && describeTooth(tooth).arch === 'upper'
        ? 'chart.surfaces.P'
        : `chart.surfaces.${surface}`,
    );
  const findingName = (tooth: FdiCode, { condition, surfaces }: Finding) => {
    const name = t(`chart.conditions.${condition}`);
    if (surfaces.length === 0) return name;
    return `${name} (${surfaces.map((s) => surfaceName(tooth, s)).join(separator)})`;
  };
  const describe = (tooth: FdiCode, findings: readonly Finding[]) =>
    t('chart.toothState', {
      tooth,
      name: toothName(tooth),
      state:
        findings.map((f) => findingName(tooth, f)).join(separator) || t('chart.nothingRecorded'),
    });
  return { toothName, surfaceName, findingName, describe };
}

/** On the patient file: whether there is a chart, and the way to it. */
export function ChartCard({ patientId }: { patientId: string }) {
  const { t } = useTranslation();
  const [loaded] = useChart(patientId);
  const current = loaded.kind === 'ready' ? findingsOn(loaded.data, null) : null;
  return (
    <Card data-testid="chart-card">
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('chart.title')}</CardTitle>
          <CardDescription>
            {loaded.kind === 'loading' && t('status.loading')}
            {current &&
              (current.length > 0
                ? t('chart.summary', { count: new Set(current.map((f) => f.tooth)).size })
                : t('chart.empty'))}
          </CardDescription>
        </div>
        <Button size="sm" asChild>
          <Link to={`/patients/${patientId}/chart`}>{t('chart.open')}</Link>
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

export function ChartPage({ patient }: { patient: PatientView }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const [loaded, reload] = useChart(patient.id);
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
      {loaded.kind === 'loading' && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('status.loading')}
        </p>
      )}
      {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
      {loaded.kind === 'ready' && (
        <Chart patient={patient} findings={loaded.data} onChanged={reload} />
      )}
    </>
  );
}

function Chart({
  patient,
  findings,
  onChanged,
}: {
  patient: PatientView;
  findings: FindingView[];
  onChanged(): void;
}) {
  const { t } = useTranslation();
  const { can } = useSession();
  const { preferences } = usePreferences();
  const { describe } = useDentalWords();
  const today = clinicDateKey(new Date());
  const [chosen, setChosen] = useState<ShownDentition | null>(null);
  const [typedDay, setTypedDay] = useState('');
  const [selected, setSelected] = useState<FdiCode | null>(null);

  const invalidDay = typedDay !== '' && (!isDateKey(typedDay) || typedDay > today);
  const day = typedDay === '' || invalidDay || typedDay === today ? null : typedDay;
  const shown = findingsOn(findings, day);
  const byTooth = new Map<FdiCode, FindingView[]>();
  for (const f of shown) byTooth.set(f.tooth, [...(byTooth.get(f.tooth) ?? []), f]);
  const outside = (dentition: ShownDentition) => {
    const teeth = new Set(chartRows(dentition).flat());
    return shown.filter((f) => !teeth.has(f.tooth)).length;
  };
  const usual = usualDentition(patient.birthDate, day ?? today);
  // Until the user chooses, no recorded finding is out of sight.
  const dentition = chosen ?? (outside(usual) > 0 ? 'mixed' : usual);
  const hidden = outside(dentition);
  const tooth =
    selected && chartRows(dentition).some((row) => row.includes(selected)) ? selected : null;

  return (
    <>
      <Card data-testid="chart">
        <CardHeader>
          <CardTitle>{t('chart.title')}</CardTitle>
          <CardDescription>{t('chart.description')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-sm font-medium">{t('chart.dentition')}</legend>
              <div className="flex h-9 flex-wrap items-center gap-4">
                {DENTITIONS.map((option) => (
                  <label key={option} className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="dentition"
                      className="size-4 accent-[var(--color-primary)]"
                      checked={dentition === option}
                      onChange={() => setChosen(option)}
                    />
                    {t(`chart.dentitions.${option}`)}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="flex items-end gap-2">
              <Field
                label={t('chart.day')}
                hint={t('chart.dayHint')}
                error={invalidDay ? t('chart.dayInvalid') : null}
              >
                {(props) => (
                  <Input
                    {...props}
                    type="date"
                    max={today}
                    value={typedDay}
                    onChange={(e) => setTypedDay(e.target.value)}
                  />
                )}
              </Field>
            </div>
          </div>
          {day && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning bg-warning/10 px-4 py-2 text-sm"
            >
              <span>
                {t('chart.past', {
                  date: formatDateKey(day, preferences.language, { dateStyle: 'long' }),
                })}
              </span>
              <Button size="sm" variant="outline" onClick={() => setTypedDay('')}>
                {t('chart.backToToday')}
              </Button>
            </div>
          )}
          {hidden > 0 && (
            <p role="status" className="rounded-lg border border-warning bg-warning/10 p-3 text-sm">
              {t('chart.hidden', { count: hidden })}
            </p>
          )}
          <Odontogram
            shown={dentition}
            findings={byTooth}
            selected={tooth}
            onSelect={setSelected}
            describe={(code) => describe(code, byTooth.get(code) ?? [])}
          />
          <Legend />
        </CardContent>
      </Card>
      {tooth === null ? (
        <p className="text-sm text-muted-foreground">{t('chart.choose')}</p>
      ) : (
        <ToothCard
          key={tooth}
          patientId={patient.id}
          tooth={tooth}
          findings={byTooth.get(tooth) ?? []}
          write={day === null && can('clinical.chart.write')}
          onChanged={onChanged}
        />
      )}
      <HistoryCard findings={findings} />
    </>
  );
}

const SAMPLE_TOOTH = 16 as FdiCode;

function Legend() {
  const { t } = useTranslation();
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">{t('chart.legend')}</summary>
      <ul className="grid gap-2 pt-3 sm:grid-cols-3 lg:grid-cols-5">
        {TOOTH_CONDITIONS.map((condition) => {
          const sample: Finding[] = [
            { condition, surfaces: surfaceRule(condition) === 'required' ? ['O'] : [] },
          ];
          return (
            <li key={condition} className="flex items-center gap-2">
              <ToothDrawing tooth={SAMPLE_TOOTH} findings={sample} className="w-8 shrink-0" />
              <span>
                {t(`chart.conditions.${condition}`)}
                {mobilityMark(sample) && (
                  <span className="ltr-isolate text-destructive"> {mobilityMark(sample)}</span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function ToothCard({
  patientId,
  tooth,
  findings,
  write,
  onChanged,
}: {
  patientId: string;
  tooth: FdiCode;
  findings: FindingView[];
  write: boolean;
  onChanged(): void;
}) {
  const { t } = useTranslation();
  const { toothName } = useDentalWords();
  const list = useRef<HTMLDivElement>(null);
  return (
    <Card data-testid="tooth">
      <CardHeader>
        <CardTitle>{t('chart.tooth', { tooth })}</CardTitle>
        <CardDescription>{toothName(tooth)}</CardDescription>
      </CardHeader>
      <CardContent ref={list} tabIndex={-1} className="flex flex-col gap-4 outline-none">
        {findings.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('chart.nothingRecorded')}</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {findings.map((finding) => (
              <FindingRow
                key={finding.id}
                finding={finding}
                write={write}
                onChanged={() => {
                  // The buttons that had the focus go away with the finding.
                  list.current?.focus();
                  onChanged();
                }}
              />
            ))}
          </ul>
        )}
        {write && (
          <FindingForm
            patientId={patientId}
            tooth={tooth}
            current={findings}
            onChanged={onChanged}
          />
        )}
      </CardContent>
    </Card>
  );
}

function Recorded({ at, by }: { at: string; by: string | null }) {
  const { preferences } = usePreferences();
  return (
    <>
      {formatDate(new Date(at), preferences.language, 'medium')}
      {by && (
        <>
          {' · '}
          <bdi>{by}</bdi>
        </>
      )}
    </>
  );
}

function FindingRow({
  finding: f,
  write,
  onChanged,
}: {
  finding: FindingView;
  write: boolean;
  onChanged(): void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { findingName } = useDentalWords();
  const [ending, setEnding] = useState(false);
  const [busy, setBusy] = useState(false);
  const name = findingName(f.tooth, f);

  const end = async (reason: FindingEndReason) => {
    setBusy(true);
    try {
      await call(window.dcm.chart.end(f.id, f.version, reason));
      toast.success(t('chart.closed'));
    } catch (e) {
      // The finding may have changed or gone meanwhile, and this row with it.
      toast.error(errorMessage(t, e));
      setBusy(false);
    }
    onChanged();
  };

  return (
    <li className="flex flex-col gap-3 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-medium">{name}</p>
          <p className="text-xs text-muted-foreground">
            <Recorded at={f.recordedAt} by={f.recordedBy} />
          </p>
        </div>
        {write && !ending && (
          <Button
            size="sm"
            variant="outline"
            aria-label={t('chart.closeNamed', { finding: name })}
            onClick={() => setEnding(true)}
          >
            {t('chart.close')}
          </Button>
        )}
      </div>
      {write && ending && (
        <div role="group" aria-label={t('chart.closeNamed', { finding: name })}>
          <p className="pb-2">{t('chart.closeQuestion')}</p>
          <div className="flex flex-wrap gap-2">
            {FINDING_END_REASONS.map((reason) => (
              <Button
                key={reason}
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void end(reason)}
              >
                {t(`chart.endReasons.${reason}`)}
              </Button>
            ))}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEnding(false)}>
              {t('actions.cancel')}
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

function FindingForm({
  patientId,
  tooth,
  current,
  onChanged,
}: {
  patientId: string;
  tooth: FdiCode;
  current: FindingView[];
  onChanged(): void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { findingName, surfaceName } = useDentalWords();
  const [condition, setCondition] = useState<ToothCondition | ''>('');
  const [surfaces, setSurfaces] = useState<ReadonlySet<Surface>>(new Set());
  const [replaced, setReplaced] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rule = condition ? surfaceRule(condition) : 'none';
  const chosen = rule === 'none' ? [] : surfacesOf(tooth).filter((s) => surfaces.has(s));
  const mustClose = (f: FindingView) =>
    condition !== '' && excludeEachOther(f, { condition, surfaces: chosen });

  const toggle = <T,>(set: ReadonlySet<T>, value: T) => {
    const next = new Set(set);
    if (!next.delete(value)) next.add(value);
    return next;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!condition) return setError(t('chart.conditionRequired'));
    if (rule === 'required' && chosen.length === 0) return setError(t('chart.surfaceRequired'));
    setBusy(true);
    setError(null);
    try {
      await call(
        window.dcm.chart.record(patientId, {
          tooth,
          condition,
          surfaces: chosen,
          replaces: current
            .filter((f) => replaced.has(f.id) || mustClose(f))
            .map(({ id, version }) => ({ id, version })),
        }),
      );
      toast.success(t('chart.recorded'));
      setCondition('');
      setSurfaces(new Set());
      setReplaced(new Set());
    } catch (e) {
      setError(errorMessage(t, e));
    }
    // After a refusal too: the tooth may have changed since it was shown.
    onChanged();
    setBusy(false);
  };

  return (
    <form
      noValidate
      aria-label={t('chart.record')}
      className="flex flex-col gap-4 rounded-lg border p-4"
      onSubmit={(event) => void submit(event)}
    >
      <p className="text-sm font-semibold">{t('chart.record')}</p>
      <Field label={t('chart.condition')}>
        {(props) => (
          <select
            {...props}
            className={cn(controlClass, 'h-9 max-w-sm')}
            value={condition}
            onChange={(e) => {
              setCondition(e.target.value as ToothCondition | '');
              setError(null);
            }}
          >
            <option value="">{t('chart.chooseCondition')}</option>
            {TOOTH_CONDITIONS.map((code) => (
              <option key={code} value={code}>
                {t(`chart.conditions.${code}`)}
              </option>
            ))}
          </select>
        )}
      </Field>
      {rule !== 'none' && (
        <fieldset>
          <legend className="pb-2 text-sm font-medium">
            {t(rule === 'required' ? 'chart.surfacesRequired' : 'chart.surfacesOptional')}
          </legend>
          <div className="flex flex-wrap gap-4">
            {surfacesOf(tooth).map((surface) => (
              <Checkbox
                key={surface}
                label={surfaceName(tooth, surface)}
                checked={surfaces.has(surface)}
                onChange={() => {
                  setSurfaces(toggle(surfaces, surface));
                  setError(null);
                }}
              />
            ))}
          </div>
        </fieldset>
      )}
      {condition && current.length > 0 && (
        <fieldset>
          <legend className="pb-1 text-sm font-medium">{t('chart.replaces')}</legend>
          <p className="pb-2 text-xs text-muted-foreground">{t('chart.replacesHint')}</p>
          <div className="flex flex-col gap-2">
            {current.map((f) => {
              const forced = mustClose(f);
              return (
                <Checkbox
                  key={f.id}
                  label={
                    <>
                      {findingName(tooth, f)}
                      {forced && (
                        <span className="text-muted-foreground"> {t('chart.mustClose')}</span>
                      )}
                    </>
                  }
                  checked={forced || replaced.has(f.id)}
                  disabled={forced}
                  onChange={() => setReplaced(toggle(replaced, f.id))}
                />
              );
            })}
          </div>
        </fieldset>
      )}
      {error && <FormAlert>{error}</FormAlert>}
      <div>
        <Button type="submit" size="sm" disabled={busy}>
          {t('actions.save')}
        </Button>
      </div>
    </form>
  );
}

/** Shown before the user asks for the older ones. */
const RECENT = 20;

/** Everything recorded, the latest first: also the chart in words, for all teeth at once. */
function HistoryCard({ findings }: { findings: FindingView[] }) {
  const { t } = useTranslation();
  const { findingName } = useDentalWords();
  const [all, setAll] = useState(false);
  const latest = findings.toReversed();
  const rows = all ? latest : latest.slice(0, RECENT);
  return (
    <Card data-testid="chart-history">
      <CardHeader>
        <CardTitle>{t('chart.history')}</CardTitle>
        {findings.length === 0 && <CardDescription>{t('chart.empty')}</CardDescription>}
      </CardHeader>
      {findings.length > 0 && (
        <CardContent className="flex flex-col items-start gap-4">
          <div className="w-full overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  {['toothColumn', 'condition', 'recordedColumn', 'closedColumn'].map((column) => (
                    <th key={column} scope="col" className="px-4 py-2 text-start font-medium">
                      {t(`chart.${column}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((f) => (
                  <tr key={f.id}>
                    <th scope="row" className="px-4 py-2 text-start font-medium">
                      {f.tooth}
                    </th>
                    <td className="px-4 py-2">{findingName(f.tooth, f)}</td>
                    <td className="px-4 py-2">
                      <Recorded at={f.recordedAt} by={f.recordedBy} />
                    </td>
                    <td className="px-4 py-2">
                      {f.ended ? (
                        <>
                          {t(`chart.endReasons.${f.ended.reason}`)}
                          <span className="block text-xs text-muted-foreground">
                            <Recorded at={f.ended.at} by={f.ended.by} />
                          </span>
                        </>
                      ) : (
                        t('chart.current')
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length < latest.length && (
            <Button size="sm" variant="outline" onClick={() => setAll(true)}>
              {t('chart.showOlder', { count: latest.length - rows.length })}
            </Button>
          )}
        </CardContent>
      )}
    </Card>
  );
}
