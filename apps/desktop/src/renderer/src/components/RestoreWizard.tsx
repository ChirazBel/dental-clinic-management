import { formatDateTime, type Language } from '@dcm/i18n';
import { AlertTriangle, FileArchive, RotateCcw } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { BackupFileSummary, ChosenBackupFile, RestoreContext } from '../../../shared/ipc';
import { BridgeError, call } from '../lib/bridge';
import { errorMessage } from '../lib/errors';
import { Button } from './ui/button';
import { Checkbox, Field, FormAlert, Input } from './ui/input';

type State =
  | { step: 'choose' }
  | { step: 'review'; file: ChosenBackupFile; summary: BackupFileSummary }
  | { step: 'staged' };

/**
 * Restore from an encrypted backup (docs/PHASE2_PLAN.md §6.5): choose the file in the native
 * dialog → review what it is → recovery code if this computer cannot open it → explicit
 * confirmation → the main process verifies and stages it → restart.
 *
 * `withReauth` wraps calls that need a recent password confirmation (administrator restore).
 */
export function RestoreWizard({
  context,
  withReauth = (action) => action(),
  onCancel,
}: {
  context: RestoreContext;
  withReauth?: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  onCancel?: () => void;
}) {
  // Also used on the recovery screen, where no session or preferences exist.
  const { t, i18n } = useTranslation();
  const language = i18n.language as Language;
  const [state, setState] = useState<State>({ step: 'choose' });
  const [code, setCode] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  /** Documents stored next to the backup were not found: offer to restore without them. */
  const [documentsMissing, setDocumentsMissing] = useState(false);
  const [acceptMissing, setAcceptMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async () => {
    setError(null);
    setBusy(true);
    try {
      const file = await call(window.dcm.restore.chooseFile(context));
      if (!file) return;
      const summary = await call(window.dcm.restore.inspect(context, file.handle));
      setCode('');
      setConfirmed(false);
      setDocumentsMissing(false);
      setAcceptMissing(false);
      setState({ step: 'review', file, summary });
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  const start = async (event: FormEvent) => {
    event.preventDefault();
    if (state.step !== 'review') return;
    setError(null);
    setBusy(true);
    try {
      const done = await withReauth(() =>
        call(
          window.dcm.restore.start(
            context,
            state.file.handle,
            state.summary.needsRecoveryCode ? code : null,
            acceptMissing,
          ),
        ),
      );
      // The code is not kept once used.
      setCode('');
      if (done) setState({ step: 'staged' });
    } catch (e) {
      setError(errorMessage(t, e));
      // The code was right, and the user has to start again: once the folder is there, or without
      // the documents.
      if (e instanceof BridgeError && e.code === 'documents_missing') setDocumentsMissing(true);
      else setCode('');
    } finally {
      setBusy(false);
    }
  };

  if (state.step === 'staged') {
    return (
      <div className="flex flex-col gap-4" data-testid="restore-staged">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <RotateCcw className="size-4 text-primary" aria-hidden="true" />
          {t('restore.stagedTitle')}
        </p>
        <p className="text-sm text-muted-foreground">{t('restore.stagedBody')}</p>
        <Button
          data-testid="restore-restart"
          className="self-start"
          onClick={() => void call(window.dcm.app.restart()).catch(() => undefined)}
        >
          {t('restore.restartNow')}
        </Button>
      </div>
    );
  }

  if (state.step === 'choose') {
    return (
      <div className="flex flex-col gap-4">
        {error && <FormAlert>{error}</FormAlert>}
        <div className="flex flex-wrap gap-2">
          <Button data-testid="restore-choose" disabled={busy} onClick={() => void choose()}>
            <FileArchive aria-hidden="true" />
            {t('restore.chooseFile')}
          </Button>
          {onCancel && (
            <Button variant="outline" onClick={onCancel}>
              {t('restore.cancel')}
            </Button>
          )}
        </div>
      </div>
    );
  }

  const { summary, file } = state;
  const ready =
    summary.compatible && confirmed && (!summary.needsRecoveryCode || code.trim().length > 0);
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => void start(e)}>
      <div className="rounded-lg border p-3 text-sm" data-testid="restore-summary">
        <p className="font-medium">
          {t('restore.createdAt', {
            date: formatDateTime(new Date(summary.createdAt), language),
          })}
        </p>
        <p className="text-muted-foreground">
          <bdi>{t('restore.file', { name: file.fileName })}</bdi>
        </p>
        <p className="text-muted-foreground">
          {t('restore.appVersion', { version: summary.appVersion })}
        </p>
      </div>
      {!summary.compatible && <FormAlert>{t('restore.incompatible')}</FormAlert>}
      {summary.sameClinic === false && (
        <p className="flex items-start gap-2 rounded-lg bg-warning/15 p-3 text-sm text-warning">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {t('restore.otherClinic')}
        </p>
      )}
      {summary.documents === 'separate_folder_missing' && (
        <p
          className="flex items-start gap-2 rounded-lg bg-warning/15 p-3 text-sm text-warning"
          data-testid="restore-documents-folder"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {t('restore.documentsFolderMissing')}
        </p>
      )}
      {summary.needsRecoveryCode ? (
        <Field label={t('restore.codeLabel')} hint={t('restore.codeHint')}>
          {(props) => (
            <Input
              {...props}
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              data-testid="restore-code"
              className="font-mono uppercase"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          )}
        </Field>
      ) : (
        <p className="text-sm text-muted-foreground">{t('restore.codeNotNeeded')}</p>
      )}
      <Checkbox
        data-testid="restore-confirm"
        label={t('restore.confirmReplace')}
        checked={confirmed}
        onChange={(e) => setConfirmed(e.target.checked)}
      />
      {documentsMissing && (
        <Checkbox
          data-testid="restore-accept-missing"
          label={t('restore.acceptMissingDocuments')}
          checked={acceptMissing}
          onChange={(e) => setAcceptMissing(e.target.checked)}
        />
      )}
      {busy && <p className="text-sm text-muted-foreground">{t('restore.working')}</p>}
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" data-testid="restore-start" disabled={!ready || busy}>
          {t('restore.start')}
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void choose()}>
          {t('restore.chooseAnother')}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
            {t('restore.cancel')}
          </Button>
        )}
      </div>
    </form>
  );
}
