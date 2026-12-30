/**
 * Medical history and allergies on the patient file (T3.4). Shown only to roles that may read
 * clinical data: the others never request it.
 */
import { formatDate } from '@dcm/i18n';
import { ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import { useCallback, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  ALLERGY_END_REASONS,
  ALLERGY_SEVERITIES,
  AllergyInputSchema,
  conditionsToShow,
  MedicalProfileInputSchema,
  PREGNANCY,
  SMOKING,
  type AllergyEndReason,
  type AllergyInput,
  type AllergyView,
  type MedicalCondition,
  type MedicalProfileInput,
  type MedicalProfileView,
  type MedicalRecordView,
} from '../../../../shared/medical';
import type { PatientView } from '../../../../shared/patients';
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
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { useLoader, type Loaded } from '../../lib/use-loader';
import { cn } from '../../lib/utils';
import { fieldMessage, validateWith, type FieldErrors } from '../../lib/validation';
import { controlClass } from './PatientForm';

export function useMedicalRecord(
  patientId: string,
): ReturnType<typeof useLoader<MedicalRecordView>> {
  return useLoader(useCallback(() => call(window.dcm.medical.get(patientId)), [patientId]));
}

/**
 * Always visible above the file. "None known" is only said when the patient was asked; a missing
 * answer and a failure to load are shown as such, never as an absence of allergies.
 */
export function AllergyBanner({ record }: { record: Loaded<MedicalRecordView> }) {
  const { t } = useTranslation();
  if (record.kind === 'loading') {
    return (
      <p role="status" className="rounded-lg border px-4 py-3 text-sm">
        {t('medical.allergies.loading')}
      </p>
    );
  }
  if (record.kind === 'error') return <FormAlert>{t('medical.allergies.unavailable')}</FormAlert>;
  const { allergyStatus, allergies } = record.data;
  const Icon = { recorded: ShieldAlert, none_known: ShieldCheck, not_recorded: ShieldQuestion }[
    allergyStatus
  ];
  return (
    <section
      aria-label={t('medical.allergies.title')}
      data-testid="allergy-banner"
      data-status={allergyStatus}
      // Stays in view while the file scrolls; opaque so that nothing shows through.
      className="sticky top-0 z-10 rounded-lg bg-background shadow-xs"
    >
      <div
        className={cn(
          'flex max-h-40 items-start gap-3 overflow-y-auto rounded-lg border px-4 py-3 text-sm',
          allergyStatus === 'recorded' && 'border-destructive bg-destructive/10',
          allergyStatus === 'not_recorded' && 'border-warning bg-warning/10',
        )}
      >
        <Icon className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
        {allergyStatus === 'recorded' ? (
          <div className="min-w-0">
            <p className="font-semibold">{t('medical.allergies.title')}</p>
            <ul className="flex flex-col gap-0.5">
              {allergies
                .filter((a) => !a.ended)
                .map((a) => (
                  <li key={a.id}>
                    <bdi className="font-semibold">{a.substance}</bdi>
                    {' · '}
                    {t(`medical.severity.${a.severity}`)}
                    {a.reaction && (
                      <>
                        {' · '}
                        <bdi>{a.reaction}</bdi>
                      </>
                    )}
                  </li>
                ))}
            </ul>
          </div>
        ) : (
          <p className="font-medium">
            {t(allergyStatus === 'none_known' ? 'medical.allergies.none' : 'medical.allergies.ask')}
          </p>
        )}
      </div>
    </section>
  );
}

export function MedicalRecord({
  patient,
  record,
  onChanged,
}: {
  patient: PatientView;
  record: MedicalRecordView;
  onChanged(): void;
}) {
  const { t } = useTranslation();
  const { can } = useSession();
  const write = can('clinical.history.write');
  const { profile } = record;
  return (
    <>
      <AllergyCard patientId={patient.id} record={record} write={write} onChanged={onChanged} />
      <Card data-testid="medical-history">
        <CardHeader className="flex-row items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <CardTitle>{t('medical.history.title')}</CardTitle>
            <CardDescription>
              {profile ? <RecordedBy profile={profile} /> : t('medical.history.empty')}
            </CardDescription>
          </div>
          {write && (
            <Button size="sm" asChild>
              <Link to={`/patients/${patient.id}/medical`}>
                {t(profile ? 'medical.history.update' : 'medical.history.record')}
              </Link>
            </Button>
          )}
        </CardHeader>
        {profile && (
          <CardContent className="flex flex-col gap-4">
            <ToReview record={record} />
            <ProfileDetails profile={profile} />
            <EarlierVersions key={profile.id} patientId={patient.id} />
          </CardContent>
        )}
      </Card>
    </>
  );
}

function RecordedBy({
  profile,
}: {
  profile: Pick<MedicalProfileView, 'recordedAt' | 'recordedBy'>;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const date = formatDate(new Date(profile.recordedAt), preferences.language, 'medium');
  return (
    <>
      {t('medical.history.recordedOn', { date })}
      {profile.recordedBy && (
        <>
          {' · '}
          <bdi>{profile.recordedBy}</bdi>
        </>
      )}
    </>
  );
}

function ProfileDetails({ profile: p }: { profile: MedicalProfileView }) {
  const { t } = useTranslation();
  const answered = (answer: 'yes' | 'no') =>
    conditionsToShow(p.conditions).filter((c) => p.conditions[c] === answer);
  const list = (conditions: MedicalCondition[]) =>
    conditions.length > 0 && (
      <ul className="list-disc ps-5">
        {conditions.map((c) => (
          <li key={c}>{t(`medical.conditions.${c}`)}</li>
        ))}
      </ul>
    );
  const text = (value: string | null) =>
    value && <bdi className="whitespace-pre-wrap">{value}</bdi>;
  const rows: [string, ReactNode][] = [
    ['yes', <span className="font-medium">{list(answered('yes'))}</span>],
    ['conditionDetails', text(p.conditionDetails)],
    ['medications', text(p.medications)],
    ['pregnancy', p.pregnancy && t(`medical.pregnancy.${p.pregnancy}`)],
    ['smoking', p.smoking && t(`medical.smoking.${p.smoking}`)],
    ['otherNotes', text(p.otherNotes)],
    ['no', list(answered('no'))],
    ['notAsked', list(conditionsToShow(p.conditions).filter((c) => !p.conditions[c]))],
  ];
  if (answered('yes').length === 0) rows[0]![1] = null;
  return (
    <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
      {rows.map(
        ([field, value]) =>
          // "Not asked" with nothing left to ask would only be noise.
          (value || field !== 'notAsked') && (
            <div key={field} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{t(`medical.fields.${field}`)}</dt>
              <dd className="text-sm break-words">
                {value || (
                  <span className="text-muted-foreground">{t('patients.notRecorded')}</span>
                )}
              </dd>
            </div>
          ),
      )}
    </dl>
  );
}

/**
 * After a merge, the answers of the other file: they are not the ones shown as current, and must
 * not be missed until the questionnaire has been gone through again.
 */
function ToReview({ record: { toReview } }: { record: MedicalRecordView }) {
  const { t } = useTranslation();
  if (toReview.length === 0) return null;
  return (
    <section
      aria-label={t('medical.history.toReview')}
      data-testid="answers-to-review"
      className="flex flex-col gap-3 rounded-lg border border-warning bg-warning/10 p-4 text-sm"
    >
      <p role="alert" className="flex items-start gap-3">
        <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>
          <span className="block font-semibold">{t('medical.history.toReview')}</span>
          {t('medical.history.toReviewHint')}
        </span>
      </p>
      {toReview.map((profile) => (
        <div key={profile.id} className="flex flex-col gap-3 rounded-lg border bg-card p-3">
          <p className="text-xs text-muted-foreground">
            <RecordedBy profile={profile} />
          </p>
          <ProfileDetails profile={profile} />
        </div>
      ))}
    </section>
  );
}

function EarlierVersions({ patientId }: { patientId: string }) {
  const { t } = useTranslation();
  const [versions, setVersions] = useState<MedicalProfileView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    try {
      setVersions((await call(window.dcm.medical.versions(patientId))).slice(1));
      setError(null);
    } catch (e) {
      setError(errorMessage(t, e));
    }
  };
  if (!versions) {
    return (
      <div className="flex flex-col items-start gap-2">
        {error && <FormAlert>{error}</FormAlert>}
        <Button size="sm" variant="outline" onClick={() => void load()}>
          {t('medical.history.earlier')}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2" data-testid="medical-versions">
      <p role="status" className="text-sm font-medium">
        {t(versions.length > 0 ? 'medical.history.earlier' : 'medical.history.noEarlier')}
      </p>
      {versions.map((version) => (
        <details key={version.id} className="rounded-lg border p-3">
          <summary className="cursor-pointer text-sm">
            <RecordedBy profile={version} />
          </summary>
          <div className="pt-3">
            <ProfileDetails profile={version} />
            {version.noKnownAllergies && (
              <p className="pt-3 text-sm">{t('medical.allergies.none')}</p>
            )}
          </div>
        </details>
      ))}
    </div>
  );
}

function AllergyCard({
  patientId,
  record,
  write,
  onChanged,
}: {
  patientId: string;
  record: MedicalRecordView;
  write: boolean;
  onChanged(): void;
}) {
  const { t } = useTranslation();
  const [adding, setAdding] = useState(false);
  return (
    <Card data-testid="allergies">
      <CardHeader className="flex-row items-start justify-between gap-4">
        <CardTitle>{t('medical.allergies.title')}</CardTitle>
        {write && !adding && (
          <Button size="sm" onClick={() => setAdding(true)}>
            {t('medical.allergies.add')}
          </Button>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {adding && (
          <AllergyForm
            patientId={patientId}
            onClose={() => setAdding(false)}
            onSaved={() => {
              setAdding(false);
              onChanged();
            }}
          />
        )}
        {record.allergies.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t(
              record.allergyStatus === 'none_known'
                ? 'medical.allergies.none'
                : 'medical.allergies.empty',
            )}
          </p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {record.allergies.map((a) => (
              <AllergyRow key={a.id} allergy={a} write={write} onChanged={onChanged} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function AllergyRow({
  allergy: a,
  write,
  onChanged,
}: {
  allergy: AllergyView;
  write: boolean;
  onChanged(): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const toast = useToast();
  const [ending, setEnding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const date = (at: string) => formatDate(new Date(at), preferences.language, 'medium');

  const end = async (reason: AllergyEndReason) => {
    setBusy(true);
    try {
      await call(window.dcm.medical.endAllergy(a.id, a.version, reason));
      toast.success(t('medical.allergies.ended'));
      setEnding(false);
      onChanged();
    } catch (e) {
      setError(errorMessage(t, e));
    }
    setBusy(false);
  };

  return (
    <li className="flex flex-col gap-2 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className={cn('font-medium', a.ended && 'text-muted-foreground line-through')}>
            <bdi>{a.substance}</bdi>
          </p>
          <p className="text-xs text-muted-foreground">
            {t(`medical.severity.${a.severity}`)}
            {a.reaction && (
              <>
                {' · '}
                <bdi>{a.reaction}</bdi>
              </>
            )}
            {' · '}
            <RecordedBy profile={a} />
          </p>
          {a.ended && (
            <p className="text-xs">
              {t(`medical.endReasons.${a.ended.reason}`)} · {date(a.ended.at)}
              {a.ended.by && (
                <>
                  {' · '}
                  <bdi>{a.ended.by}</bdi>
                </>
              )}
            </p>
          )}
        </div>
        {write && !a.ended && !ending && (
          <Button
            size="sm"
            variant="outline"
            aria-label={t('medical.allergies.endNamed', { substance: a.substance })}
            onClick={() => setEnding(true)}
          >
            {t('medical.allergies.end')}
          </Button>
        )}
      </div>
      {error && <FormAlert>{error}</FormAlert>}
      {ending && (
        <div
          role="group"
          aria-label={t('medical.allergies.endQuestion')}
          className="flex flex-wrap items-center gap-2"
        >
          <p className="w-full">{t('medical.allergies.endQuestion')}</p>
          {ALLERGY_END_REASONS.map((reason) => (
            <Button
              key={reason}
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void end(reason)}
            >
              {t(`medical.endReasons.${reason}`)}
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => setEnding(false)}>
            {t('actions.cancel')}
          </Button>
        </div>
      )}
    </li>
  );
}

function AllergyForm({
  patientId,
  onClose,
  onSaved,
}: {
  patientId: string;
  onClose(): void;
  onSaved(): void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [values, setValues] = useState({ substance: '', reaction: '', severity: '' });
  const [errors, setErrors] = useState<FieldErrors<keyof typeof values | '_form'>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const checked = validateWith(AllergyInputSchema, values);
    setErrors(checked.ok ? {} : checked.errors);
    setError(null);
    if (!checked.ok) return;
    setBusy(true);
    try {
      await call(window.dcm.medical.addAllergy(patientId, values as AllergyInput));
      toast.success(t('medical.allergies.added'));
      onSaved();
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };

  const text = (name: 'substance' | 'reaction') => (
    <Field label={t(`medical.fields.${name}`)} error={fieldMessage(t, errors[name])}>
      {(props) => (
        <Input
          {...props}
          dir="auto"
          autoComplete="off"
          autoFocus={name === 'substance'}
          value={values[name]}
          onChange={(e) => setValues({ ...values, [name]: e.target.value })}
        />
      )}
    </Field>
  );
  return (
    <form
      className="flex flex-col gap-4 rounded-lg border p-4"
      noValidate
      aria-label={t('medical.allergies.add')}
      onSubmit={(e) => void submit(e)}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        {text('substance')}
        <Field label={t('medical.fields.severity')} error={fieldMessage(t, errors.severity)}>
          {(props) => (
            <select
              {...props}
              className={cn(controlClass, 'h-9')}
              value={values.severity}
              onChange={(e) => setValues({ ...values, severity: e.target.value })}
            >
              <option value="">{t('medical.choose')}</option>
              {ALLERGY_SEVERITIES.map((s) => (
                <option key={s} value={s}>
                  {t(`medical.severity.${s}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        {text('reaction')}
      </div>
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

type Answers = Partial<Record<MedicalCondition, 'yes' | 'no'>>;
const TEXT_FIELDS = ['conditionDetails', 'medications', 'otherNotes'] as const;

/** Records a new version, starting from the answers of the latest one. */
export function MedicalProfileForm({
  patient,
  record,
  onCancel,
  onSaved,
}: {
  patient: PatientView;
  record: MedicalRecordView;
  onCancel(): void;
  onSaved(): void;
}) {
  const { t } = useTranslation();
  const p = record.profile;
  const [conditions, setConditions] = useState<Answers>(p?.conditions ?? {});
  // From the saved answers, not the edited ones: a question must not vanish under the pointer.
  const questions = conditionsToShow(p?.conditions ?? {});
  const [values, setValues] = useState({
    conditionDetails: p?.conditionDetails ?? '',
    medications: p?.medications ?? '',
    otherNotes: p?.otherNotes ?? '',
    pregnancy: p?.pregnancy ?? '',
    smoking: p?.smoking ?? '',
  });
  const [noKnownAllergies, setNoKnownAllergies] = useState(record.allergyStatus === 'none_known');
  const [errors, setErrors] = useState<FieldErrors<keyof MedicalProfileInput | '_form'>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const input = { ...values, conditions, noKnownAllergies } as MedicalProfileInput;
    const checked = validateWith(MedicalProfileInputSchema, input);
    setErrors(checked.ok ? {} : checked.errors);
    setError(null);
    if (!checked.ok) return;
    setBusy(true);
    try {
      await call(window.dcm.medical.save(patient.id, p?.id ?? null, input));
      onSaved();
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };

  const answer = (condition: MedicalCondition, value: 'yes' | 'no' | null) =>
    setConditions(({ [condition]: _previous, ...others }) =>
      value ? { ...others, [condition]: value } : others,
    );
  const select = (name: 'pregnancy' | 'smoking', options: readonly string[]) => (
    <Field label={t(`medical.fields.${name}`)}>
      {(props) => (
        <select
          {...props}
          className={cn(controlClass, 'h-9')}
          value={values[name]}
          onChange={(e) => setValues({ ...values, [name]: e.target.value })}
        >
          <option value="">{t('patients.notRecorded')}</option>
          {options.map((o) => (
            <option key={o} value={o}>
              {t(`medical.${name}.${o}`)}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
  return (
    <form
      className="flex flex-col gap-6"
      noValidate
      aria-label={t('medical.history.title')}
      onSubmit={(e) => void submit(e)}
    >
      <p className="text-sm text-muted-foreground">{t('medical.history.formHint')}</p>
      <ToReview record={record} />
      <div className="divide-y rounded-lg border">
        {questions.map((c) => (
          <fieldset key={c} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2">
            <legend className="float-start min-w-60 flex-1 text-sm">
              {t(`medical.conditions.${c}`)}
            </legend>
            {(['yes', 'no', null] as const).map((value) => (
              <label key={value ?? 'none'} className="flex items-center gap-1.5 text-sm">
                <input
                  type="radio"
                  name={c}
                  className="size-4 accent-[var(--color-primary)]"
                  checked={(conditions[c] ?? null) === value}
                  onChange={() => answer(c, value)}
                />
                {t(`medical.answers.${value ?? 'notAsked'}`)}
              </label>
            ))}
          </fieldset>
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {(patient.sex !== 'male' || values.pregnancy) && select('pregnancy', PREGNANCY)}
        {select('smoking', SMOKING)}
      </div>
      {TEXT_FIELDS.map((name) => (
        <Field key={name} label={t(`medical.fields.${name}`)} error={fieldMessage(t, errors[name])}>
          {(props) => (
            <textarea
              {...props}
              dir="auto"
              className={cn(controlClass, 'min-h-20 py-2')}
              value={values[name]}
              onChange={(e) => setValues({ ...values, [name]: e.target.value })}
            />
          )}
        </Field>
      ))}
      {record.allergyStatus === 'recorded' ? (
        <p className="text-sm text-muted-foreground">{t('medical.allergies.onFile')}</p>
      ) : (
        <Checkbox
          label={t('medical.allergies.noneCheckbox')}
          checked={noKnownAllergies}
          onChange={(e) => setNoKnownAllergies(e.target.checked)}
        />
      )}
      {errors._form && <FormAlert>{fieldMessage(t, errors._form)}</FormAlert>}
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
