/** Clinical notes on the patient file (T4.4). Shown only to roles that may read them. */
import { clinicDateKey, formatDate, formatDateTime } from '@dcm/i18n';
import { useCallback, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppointmentView } from '../../../../shared/appointments';
import {
  AMENDMENT_KINDS,
  AmendmentInputSchema,
  NoteInputSchema,
  type AmendmentKind,
  type NoteEntry,
  type NoteView,
} from '../../../../shared/notes';
import type { DraftInput, DraftOf } from '../../../../shared/drafts';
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
import { fieldMessage, validateWith } from '../../lib/validation';
import { timeRange } from '../appointments/display';
import { DraftNotice } from './DraftNotice';
import { controlClass } from './PatientForm';

/** Shown before the user asks for the older ones. */
const RECENT = 5;
/** Visits offered for a new note. */
const VISITS = 10;

export function NotesCard({ patientId }: { patientId: string }) {
  const { t } = useTranslation();
  const { can } = useSession();
  // A write returns the new list. Were it reloaded instead, the previous note would stay on top
  // for a moment after a save, and a correction could reach the wrong note.
  const [loaded, , show] = useLoader(
    useCallback(() => call(window.dcm.notes.list(patientId)), [patientId]),
  );
  const drafts = useDrafts(patientId);
  // Until the user opens or closes the form, a draft opens it.
  const [chosen, setAdding] = useState<boolean | null>(null);
  const [all, setAll] = useState(false);
  const write = can('clinical.notes.write');
  const notes = loaded.kind === 'ready' && drafts.kind !== 'loading' ? loaded.data : null;
  const kept = drafts.kind === 'ready' ? drafts.data : [];
  const draft = chosen === null ? findDraft(kept, 'note', patientId) : undefined;
  const adding = notes !== null && (chosen ?? draft !== undefined);
  const amendmentOf = (note: NoteView) => findDraft(kept, 'amendment', note.id);
  const shown = notes?.filter((note, i) => all || i < RECENT || amendmentOf(note));
  return (
    <Card data-testid="notes">
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('notes.title')}</CardTitle>
          {notes?.length === 0 && <CardDescription>{t('notes.empty')}</CardDescription>}
        </div>
        {write && notes && !adding && (
          <Button size="sm" onClick={() => setAdding(true)}>
            {t('notes.add')}
          </Button>
        )}
      </CardHeader>
      {(!notes || adding || notes.length > 0 || drafts.kind === 'error') && (
        <CardContent className="flex flex-col gap-4">
          {!notes && loaded.kind !== 'error' && (
            <p role="status" className="text-sm text-muted-foreground">
              {t('status.loading')}
            </p>
          )}
          {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
          {drafts.kind === 'error' && <FormAlert>{t('drafts.unavailable')}</FormAlert>}
          {adding && (
            <NewNote
              patientId={patientId}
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
              {shown.map((note) => (
                <NoteItem
                  key={note.id}
                  note={note}
                  draft={amendmentOf(note)}
                  write={write}
                  onChanged={show}
                />
              ))}
            </ul>
          )}
          {notes && shown && shown.length < notes.length && (
            <div>
              <Button size="sm" variant="outline" onClick={() => setAll(true)}>
                {t('notes.showOlder', { count: notes.length - shown.length })}
              </Button>
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}

function Written({ entry: { writtenAt, writtenBy } }: { entry: NoteEntry }) {
  const { preferences } = usePreferences();
  return (
    <>
      {formatDateTime(new Date(writtenAt), preferences.language)}
      {writtenBy && (
        <>
          {' · '}
          <bdi>{writtenBy}</bdi>
        </>
      )}
    </>
  );
}

/** As it was written, line breaks included. */
const Body = ({ children }: { children: string }) => (
  <p dir="auto" className="text-sm break-words whitespace-pre-wrap">
    {children}
  </p>
);

function NoteItem({
  note,
  draft,
  write,
  onChanged,
}: {
  note: NoteView;
  /** An amendment that was being written. */
  draft: DraftOf<'amendment'> | undefined;
  write: boolean;
  onChanged(notes: NoteView[]): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const [chosen, setAmending] = useState<boolean | null>(null);
  const amending = chosen ?? draft !== undefined;
  const date = formatDateTime(new Date(note.writtenAt), preferences.language);
  return (
    <li className="flex flex-col gap-3 rounded-lg border p-4" data-testid="note">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          <Written entry={note} />
          {note.visitAt && (
            <span className="block">
              {t('notes.aboutVisit', {
                date: formatDate(new Date(note.visitAt), preferences.language, 'medium'),
              })}
            </span>
          )}
        </p>
        {write && !note.withdrawn && !amending && (
          <Button
            size="sm"
            variant="outline"
            aria-label={t('notes.amendNamed', { date })}
            onClick={() => setAmending(true)}
          >
            {t('notes.amend')}
          </Button>
        )}
      </div>
      {note.withdrawn ? (
        <>
          <p className="text-sm font-semibold">{t('notes.withdrawn')}</p>
          <details className="text-sm">
            <summary className="cursor-pointer">{t('notes.showWithdrawn')}</summary>
            <div className="pt-2">
              <Body>{note.body}</Body>
            </div>
          </details>
        </>
      ) : (
        <Body>{note.body}</Body>
      )}
      {note.amendments.map((amendment) => (
        <div key={amendment.id} className="flex flex-col gap-1 border-s-2 border-s-warning ps-3">
          <p className="text-xs text-muted-foreground">
            <span className="font-semibold text-foreground">
              {t(`notes.kinds.${amendment.kind}`)}
            </span>
            {' · '}
            <Written entry={amendment} />
          </p>
          <Body>{amendment.body}</Body>
        </div>
      ))}
      {amending && (
        <Amendment
          noteId={note.id}
          draft={chosen === null ? draft : undefined}
          label={t('notes.amendNamed', { date })}
          onClose={() => setAmending(false)}
          onSaved={(saved) => {
            setAmending(false);
            onChanged(saved);
          }}
        />
      )}
    </li>
  );
}

/** The text and the buttons that a note and an amendment have in common. */
function TextForm({
  label,
  text,
  saved,
  draft,
  toDraft,
  children,
  check,
  onClose,
  onSaved,
}: {
  label: string;
  text: string;
  saved: string;
  draft: DraftOf<'note' | 'amendment'> | undefined;
  toDraft(body: string): DraftInput;
  children: ReactNode;
  /** Returns the message to show at the text, or what sends it. */
  check(body: string): string | (() => Promise<NoteView[]>);
  onClose(): void;
  onSaved(notes: NoteView[]): void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [body, setBody] = useState(draft?.body ?? '');
  const [invalid, setInvalid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const typed = toDraft(body);
  const { keeper, failed } = useDraftKeeper(
    { form: typed.form, targetId: typed.targetId },
    body.trim() ? typed : null,
  );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setInvalid(null);
    const ready = check(body);
    if (typeof ready === 'string') return setInvalid(ready);
    setBusy(true);
    try {
      await keeper.stop();
      const notes = await ready();
      toast.success(saved);
      onSaved(notes);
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
      <DraftNotice savedAt={draft?.savedAt} failed={failed} />
      {children}
      <Field label={text} hint={t('notes.hint')} error={invalid}>
        {(props) => (
          <textarea
            {...props}
            dir="auto"
            autoFocus={!draft}
            className={cn(controlClass, 'min-h-32 py-2')}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        )}
      </Field>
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
        <Button type="submit" disabled={busy}>
          {t('actions.save')}
        </Button>
      </div>
    </form>
  );
}

function NewNote({
  patientId,
  draft,
  onClose,
  onSaved,
}: {
  patientId: string;
  draft: DraftOf<'note'> | undefined;
  onClose(): void;
  onSaved(notes: NoteView[]): void;
}) {
  const { t } = useTranslation();
  const { can } = useSession();
  const readVisits = can('appointment.read');
  const [visits] = useLoader(
    useCallback(async () => {
      if (!readVisits) return [];
      const { upcoming, history } = await call(window.dcm.appointments.ofPatient(patientId));
      const today = clinicDateKey(new Date());
      return [...upcoming, ...history]
        .filter((a) => a.status !== 'cancelled' && a.status !== 'no_show' && dayOf(a) <= today)
        .sort((a, b) => (a.startsAt < b.startsAt ? 1 : -1))
        .slice(0, VISITS);
    }, [patientId, readVisits]),
  );
  const offered = visits.kind === 'ready' ? visits.data : [];
  // Until the user chooses: the visit of today, if there is one.
  const [chosen, setChosen] = useState<string | null>(draft?.appointmentId ?? null);
  const visit = chosen ?? offered.find((a) => dayOf(a) === clinicDateKey(new Date()))?.id ?? '';
  return (
    <TextForm
      label={t('notes.add')}
      text={t('notes.text')}
      saved={t('notes.saved')}
      draft={draft}
      toDraft={(body) => ({ form: 'note', targetId: patientId, body, appointmentId: chosen })}
      onClose={onClose}
      onSaved={onSaved}
      check={(body) => {
        const input = { body, appointmentId: visit || null };
        const checked = validateWith(NoteInputSchema, input);
        if (!checked.ok) return fieldMessage(t, checked.errors.body) ?? t('validation.invalid');
        return () => call(window.dcm.notes.add(patientId, input));
      }}
    >
      {visits.kind === 'error' && <FormAlert>{errorMessage(t, visits.error)}</FormAlert>}
      {offered.length > 0 && (
        <Field label={t('notes.visit')}>
          {(props) => (
            <select
              {...props}
              className={cn(controlClass, 'h-9 max-w-sm')}
              value={visit}
              onChange={(e) => setChosen(e.target.value)}
            >
              <option value="">{t('notes.noVisit')}</option>
              {offered.map((a) => (
                <VisitOption key={a.id} visit={a} />
              ))}
            </select>
          )}
        </Field>
      )}
    </TextForm>
  );
}

const dayOf = (a: AppointmentView) => clinicDateKey(new Date(a.startsAt));

function VisitOption({ visit }: { visit: AppointmentView }) {
  const { preferences } = usePreferences();
  const date = formatDate(new Date(visit.startsAt), preferences.language, 'medium');
  return (
    <option value={visit.id}>
      {date} · {timeRange(visit)}
    </option>
  );
}

function Amendment({
  noteId,
  draft,
  label,
  onClose,
  onSaved,
}: {
  noteId: string;
  draft: DraftOf<'amendment'> | undefined;
  label: string;
  onClose(): void;
  onSaved(notes: NoteView[]): void;
}) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<AmendmentKind>(draft?.kind ?? 'addition');
  return (
    <TextForm
      label={label}
      text={t(kind === 'withdrawal' ? 'notes.withdrawalReason' : 'notes.text')}
      saved={t('notes.amended')}
      draft={draft}
      toDraft={(body) => ({ form: 'amendment', targetId: noteId, body, kind })}
      onClose={onClose}
      onSaved={onSaved}
      check={(body) => {
        const checked = validateWith(AmendmentInputSchema, { kind, body });
        if (!checked.ok) return fieldMessage(t, checked.errors.body) ?? t('validation.invalid');
        return () => call(window.dcm.notes.amend(noteId, { kind, body }));
      }}
    >
      <fieldset>
        <legend className="pb-2 text-sm font-medium">{t('notes.kind')}</legend>
        <div className="flex flex-wrap gap-4">
          {AMENDMENT_KINDS.map((option) => (
            <label key={option} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name={`amendment-${noteId}`}
                className="size-4 accent-[var(--color-primary)]"
                checked={kind === option}
                onChange={() => setKind(option)}
              />
              {t(`notes.kinds.${option}`)}
            </label>
          ))}
        </div>
        {kind === 'withdrawal' && (
          <p className="pt-2 text-xs text-muted-foreground">{t('notes.withdrawalHint')}</p>
        )}
      </fieldset>
    </TextForm>
  );
}
