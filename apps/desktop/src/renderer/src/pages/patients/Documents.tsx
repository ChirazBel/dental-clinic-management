/**
 * Documents of a patient (T3.6): list, adding, correcting, withdrawing and viewing. Shown only to
 * roles that may read clinical documents: the others never request them.
 */
import { formatDate, formatNumber } from '@dcm/i18n';
import { FileText, Image, ZoomIn, ZoomOut } from 'lucide-react';
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  DOCUMENT_CATEGORIES,
  DOCUMENT_WITHDRAW_REASONS,
  DocumentInputSchema,
  type ChosenDocument,
  type DocumentContent,
  type DocumentInput,
  type DocumentView,
  type DocumentWithdrawReason,
} from '../../../../shared/documents';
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
import { BridgeError, call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { formatCalendarDate } from '../../lib/patient-display';
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { useLoader } from '../../lib/use-loader';
import { cn } from '../../lib/utils';
import { fieldMessage, validateWith, type FieldErrors } from '../../lib/validation';
import { controlClass } from './PatientForm';
import { PdfPages } from './PdfPages';

function useDocuments(patientId: string) {
  return useLoader(useCallback(() => call(window.dcm.documents.list(patientId)), [patientId]));
}

function useFileSize() {
  const { preferences } = usePreferences();
  return (bytes: number) => {
    const megabytes = bytes >= 1024 * 1024;
    return formatNumber(
      megabytes ? bytes / 1024 / 1024 : Math.max(1, bytes / 1024),
      preferences.language,
      {
        style: 'unit',
        unit: megabytes ? 'megabyte' : 'kilobyte',
        maximumFractionDigits: megabytes ? 1 : 0,
      },
    );
  };
}

export function DocumentsCard({ patientId }: { patientId: string }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const [loaded, reload] = useDocuments(patientId);
  const [chosen, setChosen] = useState<ChosenDocument | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const write = can('clinical.documents.write');

  const choose = async () => {
    setChoosing(true);
    setError(null);
    try {
      setChosen(await call(window.dcm.documents.choose()));
    } catch (e) {
      setError(errorMessage(t, e));
    }
    setChoosing(false);
  };

  const documents = loaded.kind === 'ready' ? loaded.data : [];
  const categories = DOCUMENT_CATEGORIES.filter((c) => documents.some((d) => d.category === c));
  // The chosen category may have disappeared from the list since (a correction).
  const shown = categories.some((c) => c === filter) ? filter : '';
  return (
    <Card data-testid="documents">
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('documents.title')}</CardTitle>
          <CardDescription>{t('documents.description')}</CardDescription>
        </div>
        {write && !chosen && (
          <Button size="sm" disabled={choosing} onClick={() => void choose()}>
            {t('documents.add')}
          </Button>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error && <FormAlert>{error}</FormAlert>}
        {chosen && (
          <AddForm
            key={chosen.handle}
            patientId={patientId}
            chosen={chosen}
            onClose={() => setChosen(null)}
            onSaved={() => {
              setChosen(null);
              reload();
            }}
          />
        )}
        {loaded.kind === 'loading' && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('status.loading')}
          </p>
        )}
        {loaded.kind === 'error' && <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>}
        {loaded.kind === 'ready' && documents.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('documents.empty')}</p>
        )}
        {categories.length > 1 && (
          <Field label={t('documents.filter')}>
            {(props) => (
              <select
                {...props}
                className={cn(controlClass, 'h-9 sm:max-w-72')}
                value={shown}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="">{t('documents.all')}</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {t(`documents.categories.${c}`)}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        {documents.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {documents
              .filter((d) => !shown || d.category === shown)
              .map((d) => (
                <DocumentRow key={d.id} document={d} write={write} onChanged={reload} />
              ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/** The title if there is one, otherwise the category. */
function DocumentName({ document: d }: { document: DocumentView }) {
  const { t } = useTranslation();
  return d.title ? <bdi>{d.title}</bdi> : <>{t(`documents.categories.${d.category}`)}</>;
}

function DocumentDetails({ document: d }: { document: DocumentView }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const size = useFileSize();
  const date = (at: string) => formatDate(new Date(at), preferences.language, 'medium');
  const by = (name: string | null) =>
    name && (
      <>
        {' · '}
        <bdi>{name}</bdi>
      </>
    );
  return (
    <>
      <span className="block text-xs text-muted-foreground">
        {d.title && <>{t(`documents.categories.${d.category}`)} · </>}
        {d.capturedOn && (
          <>
            {t('documents.capturedOn', {
              date: formatCalendarDate(d.capturedOn, preferences.language),
            })}
            {' · '}
          </>
        )}
        {t('documents.addedOn', { date: date(d.addedAt) })}
        {by(d.addedBy)}
        {' · '}
        <bdi>{size(d.size)}</bdi>
      </span>
      {d.amended && (
        <span className="block text-xs text-muted-foreground">
          {t('documents.amendedOn', { date: date(d.amended.at) })}
          {by(d.amended.by)}
        </span>
      )}
      {d.withdrawn && (
        <span className="block text-xs font-medium">
          {t('documents.withdrawnOn', { date: date(d.withdrawn.at) })}
          {' · '}
          {t(`documents.reasons.${d.withdrawn.reason}`)}
          {by(d.withdrawn.by)}
        </span>
      )}
    </>
  );
}

function DocumentRow({
  document: d,
  write,
  onChanged,
}: {
  document: DocumentView;
  write: boolean;
  onChanged(): void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [mode, setMode] = useState<'correct' | 'withdraw' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = d.title ?? t(`documents.categories.${d.category}`);
  const Icon = d.type === 'application/pdf' ? FileText : Image;

  /** Shows the current state: someone else may have changed it, which refuses the change. */
  const cancel = () => {
    setMode(null);
    setError(null);
    onChanged();
  };

  const withdraw = async (reason: DocumentWithdrawReason) => {
    setBusy(true);
    setError(null);
    try {
      await call(window.dcm.documents.withdraw(d.id, d.amendmentId, reason));
      toast.success(t('documents.withdrawn'));
      setMode(null);
      onChanged();
    } catch (e) {
      setError(errorMessage(t, e));
    }
    setBusy(false);
  };

  return (
    <li className="flex flex-col gap-3 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1 break-words">
          <Link
            to={`/patients/${d.patientId}/documents/${d.id}`}
            className={cn(
              'rounded font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50',
              d.withdrawn && 'text-muted-foreground line-through',
            )}
          >
            <DocumentName document={d} />
          </Link>
          <DocumentDetails document={d} />
        </div>
        {write && !d.withdrawn && !mode && (
          <>
            <Button
              size="sm"
              variant="outline"
              aria-label={t('documents.correctNamed', { name })}
              onClick={() => setMode('correct')}
            >
              {t('documents.correct')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              aria-label={t('documents.withdrawNamed', { name })}
              onClick={() => setMode('withdraw')}
            >
              {t('documents.withdraw')}
            </Button>
          </>
        )}
      </div>
      {mode === 'correct' && (
        <DescriptionForm
          label={t('documents.correctNamed', { name })}
          initial={{
            category: d.category,
            title: d.title ?? '',
            capturedOn: d.capturedOn ?? '',
          }}
          save={(input) => call(window.dcm.documents.correct(d.id, d.amendmentId, input))}
          onClose={cancel}
          onSaved={() => {
            toast.success(t('documents.corrected'));
            setMode(null);
            onChanged();
          }}
        />
      )}
      {error && <FormAlert>{error}</FormAlert>}
      {mode === 'withdraw' && (
        <div
          role="group"
          aria-label={t('documents.withdrawQuestion')}
          className="flex flex-wrap items-center gap-2"
        >
          <p className="w-full">{t('documents.withdrawQuestion')}</p>
          {DOCUMENT_WITHDRAW_REASONS.map((reason) => (
            <Button
              key={reason}
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void withdraw(reason)}
            >
              {t(`documents.reasons.${reason}`)}
            </Button>
          ))}
          <Button size="sm" variant="ghost" disabled={busy} onClick={cancel}>
            {t('actions.cancel')}
          </Button>
        </div>
      )}
    </li>
  );
}

function AddForm({
  patientId,
  chosen,
  onClose,
  onSaved,
}: {
  patientId: string;
  chosen: ChosenDocument;
  onClose(): void;
  onSaved(): void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const size = useFileSize();
  return (
    <DescriptionForm
      label={t('documents.add')}
      initial={{ category: '', title: '', capturedOn: '' }}
      save={(input) => call(window.dcm.documents.add(patientId, chosen.handle, input))}
      onClose={onClose}
      onSaved={() => {
        toast.success(t('documents.added'));
        onSaved();
      }}
    >
      <p className="text-sm break-words">
        <bdi className="font-medium">{chosen.fileName}</bdi>
        {' · '}
        <bdi>{size(chosen.size)}</bdi>
      </p>
      <p className="text-xs text-muted-foreground">{t('documents.originalKept')}</p>
    </DescriptionForm>
  );
}

interface Description {
  category: string;
  title: string;
  capturedOn: string;
}

function DescriptionForm({
  label,
  initial,
  save,
  onClose,
  onSaved,
  children,
}: {
  label: string;
  initial: Description;
  save(input: DocumentInput): Promise<unknown>;
  onClose(): void;
  onSaved(): void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<FieldErrors<keyof Description | '_form'>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const checked = validateWith(DocumentInputSchema, values);
    setErrors(checked.ok ? {} : checked.errors);
    setError(null);
    if (!checked.ok) return;
    setBusy(true);
    try {
      await save(checked.data);
      onSaved();
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4 rounded-lg border p-4"
      noValidate
      aria-label={label}
      onSubmit={(e) => void submit(e)}
    >
      {children}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('documents.fields.category')} error={fieldMessage(t, errors.category)}>
          {(props) => (
            <select
              {...props}
              autoFocus
              className={cn(controlClass, 'h-9')}
              value={values.category}
              onChange={(e) => setValues({ ...values, category: e.target.value })}
            >
              <option value="">{t('medical.choose')}</option>
              {DOCUMENT_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {t(`documents.categories.${c}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={t('documents.fields.title')} error={fieldMessage(t, errors.title)}>
          {(props) => (
            <Input
              {...props}
              dir="auto"
              autoComplete="off"
              value={values.title}
              onChange={(e) => setValues({ ...values, title: e.target.value })}
            />
          )}
        </Field>
        <Field label={t('documents.fields.capturedOn')} error={fieldMessage(t, errors.capturedOn)}>
          {(props) => (
            <Input
              {...props}
              type="date"
              value={values.capturedOn}
              onChange={(e) => setValues({ ...values, capturedOn: e.target.value })}
            />
          )}
        </Field>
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

const ZOOMS = [0.5, 1, 1.5, 2, 3, 4];

export function DocumentViewer({
  patientId,
  documentId,
}: {
  patientId: string;
  documentId: string;
}) {
  const { t } = useTranslation();
  const [documents] = useDocuments(patientId);
  const { can } = useSession();
  const [content, reloadContent] = useLoader(
    useCallback(() => call(window.dcm.documents.content(documentId)), [documentId]),
  );
  const [zoom, setZoom] = useState(1);
  // Only a document of this patient is shown under this patient's name.
  const document =
    documents.kind === 'ready' ? documents.data.find((d) => d.id === documentId) : undefined;
  const failure =
    documents.kind === 'error'
      ? errorMessage(t, documents.error)
      : documents.kind === 'ready' && !document
        ? t('errors.codes.document_not_found')
        : content.kind === 'error'
          ? errorMessage(t, content.error)
          : null;
  const step = (by: 1 | -1) => ZOOMS[ZOOMS.indexOf(zoom) + by];
  return (
    <Card data-testid="document-viewer">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <CardTitle>
            {document ? <DocumentName document={document} /> : t('documents.title')}
          </CardTitle>
          {document && (
            <CardDescription>
              <DocumentDetails document={document} />
            </CardDescription>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="icon"
            variant="outline"
            aria-label={t('documents.viewer.zoomOut')}
            disabled={!step(-1)}
            onClick={() => setZoom(step(-1) ?? zoom)}
          >
            <ZoomOut aria-hidden="true" />
          </Button>
          <Button
            size="icon"
            variant="outline"
            aria-label={t('documents.viewer.zoomIn')}
            disabled={!step(1)}
            onClick={() => setZoom(step(1) ?? zoom)}
          >
            <ZoomIn aria-hidden="true" />
          </Button>
          <Button size="sm" variant="outline" asChild>
            <Link to={`/patients/${patientId}`}>{t('documents.viewer.back')}</Link>
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {failure && <FormAlert>{failure}</FormAlert>}
        {document &&
          content.kind === 'error' &&
          content.error instanceof BridgeError &&
          LOST_FILE.has(content.error.code) &&
          can('clinical.documents.write') && (
            <SearchBackups documentId={documentId} onFound={reloadContent} />
          )}
        {!failure &&
          (document && content.kind === 'ready' ? (
            content.data.type === 'application/pdf' ? (
              <PdfPages bytes={content.data.bytes} zoom={zoom} />
            ) : (
              <Picture
                content={content.data}
                zoom={zoom}
                label={document.title ?? t(`documents.categories.${document.category}`)}
              />
            )
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {t('status.loading')}
            </p>
          ))}
      </CardContent>
    </Card>
  );
}

const LOST_FILE = new Set(['document_missing', 'document_damaged']);

/** Brings the file of this document back from the backup folders (T3.16). */
function SearchBackups({ documentId, onFound }: { documentId: string; onFound(): void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; lines: string[] } | null>(null);

  const search = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await call(window.dcm.documents.recover(documentId));
      // Nothing missing any more: someone else has just brought it back.
      if (result.recovered === result.missing) {
        toast.success(t('documents.recovery.recovered'));
        onFound();
      } else {
        const lines = [t('documents.recovery.notFound')];
        if (result.unavailableFolders > 0)
          lines.push(t('backups.recovery.unavailable', { n: result.unavailableFolders }));
        setMessage({ error: false, lines });
      }
    } catch (e) {
      setMessage({ error: true, lines: [errorMessage(t, e)] });
    }
    setBusy(false);
  };

  return (
    <div className="flex flex-col items-start gap-3 text-sm">
      <Button variant="outline" disabled={busy} onClick={() => void search()}>
        {t('documents.recovery.search')}
      </Button>
      <div role="status">
        {busy && <p className="text-muted-foreground">{t('documents.recovery.searching')}</p>}
        {message && !message.error && message.lines.map((line) => <p key={line}>{line}</p>)}
      </div>
      {message?.error && <FormAlert>{message.lines[0]}</FormAlert>}
    </div>
  );
}

function Picture({
  content,
  zoom,
  label,
}: {
  content: DocumentContent;
  zoom: number;
  label: string;
}) {
  const { t } = useTranslation();
  const image = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState(false);
  // Before the image is painted: it is never on screen without its picture.
  useLayoutEffect(() => {
    const url = URL.createObjectURL(
      new Blob([content.bytes as Uint8Array<ArrayBuffer>], { type: content.type }),
    );
    if (image.current) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [content]);
  if (failed) return <FormAlert>{t('documents.viewer.unreadable')}</FormAlert>;
  return (
    <div className="max-h-[75vh] overflow-auto rounded-lg border bg-muted/50">
      <img
        ref={image}
        alt={label}
        className="mx-auto max-w-none"
        style={{ width: `${zoom * 100}%` }}
        onError={() => setFailed(true)}
      />
    </div>
  );
}
