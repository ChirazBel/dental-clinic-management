/** Clinical examinations on the patient file (T4.6). Shown only to roles that may read them. */
import { clinicDateKey, formatDateKey, formatDateTime, formatTime } from '@dcm/i18n';
import { useCallback, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  EXAM_TEXTS,
  ExamInputSchema,
  HYGIENE_LEVELS,
  type ExamText,
  type ExamVersion,
  type ExamView,
  type Hygiene,
} from '../../../../shared/exams';
import type { DraftOf } from '../../../../shared/drafts';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { Field, FormAlert } from '../../components/ui/input';
import { useToast } from '../../components/ui/toast';
import { call } from '../../lib/bridge';
import { findDraft, useDraftKeeper, useDrafts } from '../../lib/drafts';
import { errorMessage } from '../../lib/errors';
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { useLoader } from '../../lib/use-loader';
import { cn } from '../../lib/utils';
import { fieldMessage, validateWith, type FieldErrors } from '../../lib/validation';
import { DraftNotice } from './DraftNotice';
import { controlClass } from './PatientForm';
import { defaultDentist, DentistField, PastDayField, Withdrawal } from './treatment-fields';

/** Shown before the user asks for the older ones. */
const RECENT = 2;

const useDay = () => {
  const { preferences } = usePreferences();
  return (day: string) => formatDateKey(day, preferences.language, { dateStyle: 'medium' });
};

export function ExamsCard({ patientId }: { patientId: string }) {
  const { t } = useTranslation();
  const { can } = useSession();
  // A write returns the new list, which is shown at once.
  const [loaded, , show] = useLoader(
    useCallback(() => call(window.dcm.exams.list(patientId)), [patientId]),
  );
  const drafts = useDrafts(patientId);
  // Until the user opens or closes the form, a draft opens it.
  const [chosen, setAdding] = useState<boolean | null>(null);
  const [all, setAll] = useState(false);
  const write = can('clinical.notes.write');
  const exams = loaded.kind === 'ready' && drafts.kind !== 'loading' ? loaded.data : null;
  const kept = drafts.kind === 'ready' ? drafts.data : [];
  const draft = chosen === null ? findDraft(kept, 'exam', patientId) : undefined;
  const adding = exams !== null && (chosen ?? draft !== undefined);
  const correctionOf = (exam: ExamView) => findDraft(kept, 'correction', exam.id);
  const shown = exams?.filter((exam, i) => all || i < RECENT || correctionOf(exam));
  return (
    <Card data-testid="exams">
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('exams.title')}</CardTitle>
          {exams?.length === 0 && <CardDescription>{t('exams.empty')}</CardDescription>}
        </div>
        {write && exams && !adding && (
          <Button size="sm" onClick={() => setAdding(true)}>
            {t('exams.add')}
          </Button>
        )}
      </CardHeader>
      {(!exams || adding || exams.length > 0 || drafts.kind === 'error') && (
        <CardContent className="flex flex-col gap-4">
          {!exams && loaded.kind !== 'error' && (
            <p role="status" className="text-sm text-muted-foreground">
              {t('status.loading')}
            </p>
          )}
          {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
          {adding && (
            <ExamForm
              patientId={patientId}
              label={t('exams.add')}
              exam={null}
              draft={draft}
              onClose={() => setAdding(false)}
              onSaved={(saved) => {
                setAdding(false);
                show(saved);
              }}
            />
          )}
          {shown && shown.length > 0 && (
            <ul className="flex flex-col gap-3">
              {shown.map((exam) => (
                <ExamItem
                  key={exam.id}
                  patientId={patientId}
                  exam={exam}
                  draft={correctionOf(exam)}
                  write={write}
                  onChanged={show}
                />
              ))}
            </ul>
          )}
          {exams && shown && shown.length < exams.length && (
            <div>
              <Button size="sm" variant="outline" onClick={() => setAll(true)}>
                {t('exams.showOlder', { count: exams.length - shown.length })}
              </Button>
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}

/** What was filled in, in the order of the examination. */
function Content({ version }: { version: ExamVersion }) {
  const { t } = useTranslation();
  return (
    <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
      {EXAM_TEXTS.map(
        (name) =>
          version[name] && (
            <div key={name} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{t(`exams.fields.${name}`)}</dt>
              {/* <bdi>: text in the other script stays under its label. */}
              <dd className="text-sm break-words whitespace-pre-wrap">
                <bdi>{version[name]}</bdi>
              </dd>
            </div>
          ),
      )}
      {version.hygiene && (
        <div>
          <dt className="text-xs text-muted-foreground">{t('exams.fields.hygiene')}</dt>
          <dd className="text-sm">{t(`exams.hygiene.${version.hygiene}`)}</dd>
        </div>
      )}
    </dl>
  );
}

function People({ version }: { version: ExamVersion }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const { examinedBy, recordedBy, visitAt } = version;
  const by = examinedBy.displayName;
  return (
    <p className="text-xs text-muted-foreground">
      {[
        by && t('treatments.by', { name: by }),
        recordedBy && recordedBy !== by && t('treatments.recordedBy', { name: recordedBy }),
        visitAt &&
          t('treatments.visitAt', { time: formatTime(new Date(visitAt), preferences.language) }),
      ]
        .filter(Boolean)
        .join(' · ')}
    </p>
  );
}

function ExamItem({
  patientId,
  exam,
  draft,
  write,
  onChanged,
}: {
  patientId: string;
  exam: ExamView;
  /** A correction that was being written. */
  draft: DraftOf<'correction'> | undefined;
  write: boolean;
  onChanged(exams: ExamView[]): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const showDay = useDay();
  const [chosen, setOpen] = useState<'correct' | 'withdraw' | null | undefined>();
  const open = chosen === undefined ? (draft ? 'correct' : null) : chosen;
  const { current, earlier, withdrawn } = exam;
  const date = showDay(current.examinedOn);
  const at = (instant: string) => formatDateTime(new Date(instant), preferences.language);
  const saved = (exams: ExamView[]) => {
    setOpen(null);
    onChanged(exams);
  };
  if (open === 'correct') {
    return (
      <li>
        <ExamForm
          patientId={patientId}
          label={t('exams.correctNamed', { date })}
          exam={exam}
          draft={chosen === undefined ? draft : undefined}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      </li>
    );
  }
  const versions = earlier.length > 0 && (
    <details className="text-sm">
      <summary className="cursor-pointer">{t('exams.earlier', { count: earlier.length })}</summary>
      {earlier.toReversed().map((version) => (
        <div key={version.id} className="mt-3 flex flex-col gap-2 border-s-2 ps-3">
          <p className="text-xs font-medium">
            {t('exams.version', { date: at(version.recordedAt) })} · {showDay(version.examinedOn)}
          </p>
          <People version={version} />
          <Content version={version} />
        </div>
      ))}
    </details>
  );
  return (
    <li className="flex flex-col gap-3 rounded-lg border p-4" data-testid="exam">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold">{t('exams.named', { date })}</p>
          <People version={current} />
          {earlier.length > 0 && (
            <p className="text-xs font-medium">
              {t('exams.correctedOn', { date: at(current.recordedAt) })}
            </p>
          )}
        </div>
        {write && !withdrawn && open === null && (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              aria-label={t('exams.correctNamed', { date })}
              onClick={() => setOpen('correct')}
            >
              {t('exams.correct')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              aria-label={t('exams.withdrawNamed', { date })}
              onClick={() => setOpen('withdraw')}
            >
              {t('exams.withdraw')}
            </Button>
          </div>
        )}
      </div>
      {withdrawn ? (
        <>
          <p className="text-sm font-semibold">
            {t('treatments.withdrawn', { date: at(withdrawn.at), reason: withdrawn.reason })}
          </p>
          <details className="text-sm">
            <summary className="cursor-pointer">{t('exams.showWithdrawn')}</summary>
            <div className="flex flex-col gap-3 pt-3">
              <Content version={current} />
              {versions}
            </div>
          </details>
        </>
      ) : (
        <>
          <Content version={current} />
          {versions}
        </>
      )}
      {open === 'withdraw' && (
        <Withdrawal
          label={t('exams.withdrawNamed', { date })}
          submitLabel={t('exams.withdraw')}
          hint={t('exams.withdrawHint')}
          saved={t('exams.withdrawnSaved')}
          withdraw={(reason) => window.dcm.exams.withdraw(exam.id, reason)}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      )}
    </li>
  );
}

const fetchDentists = () => call(window.dcm.appointments.practitioners());

/** A new examination, or the whole text of one again to correct it. */
function ExamForm({
  patientId,
  label,
  exam,
  draft,
  onClose,
  onSaved,
}: {
  patientId: string;
  label: string;
  /** The examination being corrected; null for a new one. */
  exam: ExamView | null;
  draft: DraftOf<'exam' | 'correction'> | undefined;
  onClose(): void;
  onSaved(exams: ExamView[]): void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { view } = useSession();
  const [loaded] = useLoader(fetchDentists);
  const before = exam?.current;
  // A correction that was begun stays that of the version it was begun from.
  const baseId = (draft?.form === 'correction' ? draft.baseId : null) ?? before?.id;
  const [texts, setTexts] = useState(
    () =>
      Object.fromEntries(
        EXAM_TEXTS.map((name) => [name, (draft ?? before)?.[name] ?? '']),
      ) as Record<ExamText, string>,
  );
  const [hygiene, setHygiene] = useState<Hygiene | ''>((draft ?? before)?.hygiene ?? '');
  const [examinedOn, setExaminedOn] = useState(
    (draft ?? before)?.examinedOn ?? clinicDateKey(new Date()),
  );
  const [chosen, setChosen] = useState<string | null>(
    draft ? draft.examinedBy || null : (before?.examinedBy.id ?? null),
  );
  const [errors, setErrors] = useState<
    FieldErrors<ExamText | 'hygiene' | 'examinedOn' | 'examinedBy' | '_form'>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const dentists = loaded.kind === 'ready' ? [...loaded.data] : [];
  // Whoever did it stays, even without an active account today.
  if (before && !dentists.some((d) => d.id === before.examinedBy.id)) {
    dentists.push({
      id: before.examinedBy.id,
      displayName: before.examinedBy.displayName ?? '',
    });
  }
  const examinedBy = chosen ?? defaultDentist(dentists, view.user?.id);

  const typed = { ...texts, hygiene, examinedOn, examinedBy: chosen ?? '' };
  const unchanged = before
    ? EXAM_TEXTS.every((name) => texts[name] === (before[name] ?? '')) &&
      hygiene === (before.hygiene ?? '') &&
      examinedOn === before.examinedOn &&
      chosen === before.examinedBy.id
    : EXAM_TEXTS.every((name) => !texts[name].trim()) && !hygiene;
  const target = exam
    ? ({ form: 'correction', targetId: exam.id } as const)
    : ({ form: 'exam', targetId: patientId } as const);
  const { keeper, failed } = useDraftKeeper(
    target,
    unchanged
      ? null
      : target.form === 'correction'
        ? { ...target, baseId: baseId!, ...typed }
        : { ...target, ...typed },
  );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const input = { ...texts, hygiene, examinedOn, examinedBy };
    const checked = validateWith(ExamInputSchema, input);
    setErrors({
      ...(checked.ok ? {} : checked.errors),
      ...(!examinedBy && { examinedBy: { key: 'validation.required' } }),
    });
    setError(null);
    if (!checked.ok) return;
    setBusy(true);
    try {
      await keeper.stop();
      const saved = await call(
        exam
          ? window.dcm.exams.correct(exam.id, baseId!, input)
          : window.dcm.exams.record(patientId, input),
      );
      toast.success(t(exam ? 'exams.corrected' : 'exams.saved'));
      onSaved(saved);
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
      keeper.resume();
    }
  };

  return (
    <form
      className="flex flex-col gap-4 rounded-lg border p-4"
      noValidate
      aria-label={label}
      onSubmit={(e) => void submit(e)}
      onBlur={() => void keeper.flush()}
    >
      <p className="text-sm font-semibold">{label}</p>
      <DraftNotice savedAt={draft?.savedAt} failed={failed} />
      {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
      {loaded.kind === 'ready' && dentists.length === 0 && (
        <FormAlert>{t('treatments.noDentist')}</FormAlert>
      )}
      <div className="grid items-start gap-4 sm:grid-cols-3">
        <PastDayField
          label={t('exams.fields.examinedOn')}
          error={fieldMessage(t, errors.examinedOn)}
          value={examinedOn}
          onChange={setExaminedOn}
        />
        <DentistField
          error={fieldMessage(t, errors.examinedBy)}
          dentists={dentists}
          value={examinedBy}
          onChange={setChosen}
        />
        <Field label={t('exams.fields.hygiene')}>
          {(props) => (
            <select
              {...props}
              className={cn(controlClass, 'h-9')}
              value={hygiene}
              onChange={(e) => setHygiene(e.target.value as Hygiene | '')}
            >
              <option value="">{t('exams.noHygiene')}</option>
              {HYGIENE_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {t(`exams.hygiene.${level}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        {EXAM_TEXTS.map((name) => (
          <Field key={name} label={t(`exams.fields.${name}`)} error={fieldMessage(t, errors[name])}>
            {(props) => (
              <textarea
                {...props}
                dir="auto"
                autoFocus={name === 'complaint' && !draft}
                className={cn(controlClass, 'min-h-20 py-2')}
                value={texts[name]}
                onChange={(e) => setTexts((all) => ({ ...all, [name]: e.target.value }))}
              />
            )}
          </Field>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{t('exams.hint')}</p>
      {errors._form && <FormAlert>{fieldMessage(t, errors._form)}</FormAlert>}
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            void keeper.discard();
            onClose();
          }}
        >
          {t('actions.cancel')}
        </Button>
        <Button type="submit" disabled={busy || loaded.kind !== 'ready'}>
          {t('actions.save')}
        </Button>
      </div>
    </form>
  );
}
