import { formatDateTime, formatNumber } from '@dcm/i18n';
import { FolderPlus, HardDriveDownload, ShieldCheck } from 'lucide-react';
import { useCallback, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  BackupDestinationView,
  BackupRecordView,
  BackupRunResultView,
  BackupScheduleView,
  IpcResult,
} from '../../../shared/ipc';
import type { DocumentRecovery } from '../../../shared/documents';
import { RestoreWizard } from '../components/RestoreWizard';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Checkbox, Field, FormAlert, Input } from '../components/ui/input';
import { call } from '../lib/bridge';
import { codeMessage, errorMessage } from '../lib/errors';
import { usePreferences } from '../lib/preferences';
import { useReauth } from '../lib/reauth';
import { useSession } from '../lib/session';
import { useLoader } from '../lib/use-loader';

const STATUS_TONE = {
  running: 'info',
  verified: 'success',
  failed: 'danger',
  pruned: 'neutral',
  missing: 'warning',
} as const;

/**
 * Backups (docs/PHASE2_PLAN.md §6, §17): destinations, manual backup, schedule, history and
 * restore. Every action is checked again in the main process (admin.backup.run / .restore).
 */
export function BackupsPage() {
  const { t } = useTranslation();
  const { can } = useSession();
  const fetchDestinations = useCallback(() => call(window.dcm.backup.destinations()), []);
  const fetchHistory = useCallback(() => call(window.dcm.backup.history()), []);
  const [destinations, reloadDestinations] = useLoader(fetchDestinations);
  const [history, reloadHistory] = useLoader(fetchHistory);
  const reload = () => {
    reloadDestinations();
    reloadHistory();
  };
  const list = destinations.kind === 'ready' ? destinations.data : [];

  return (
    <div className="flex flex-col gap-6">
      <p className="flex items-start gap-2 text-sm text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
        {t('backups.description')}
      </p>
      <DestinationsCard destinations={list} onChanged={reload} />
      <RunNowCard destinations={list} onDone={reload} />
      <ScheduleCard />
      <HistoryCard
        records={history.kind === 'ready' ? history.data : []}
        destinations={list}
        onChanged={reloadHistory}
      />
      <LostDocumentsCard />
      {can('admin.backup.restore') && <RestoreCard />}
    </div>
  );
}

function DestinationsCard({
  destinations,
  onChanged,
}: {
  destinations: BackupDestinationView[];
  onChanged(): void;
}) {
  const { t } = useTranslation();
  const withReauth = useReauth();
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      const added = await call(window.dcm.backup.addDestination(label.trim() || null));
      if (added) {
        setLabel('');
        onChanged();
      }
    } catch (e) {
      setError(errorMessage(t, e));
    }
  };

  const remove = async (id: string) => {
    setError(null);
    try {
      await withReauth(() => call(window.dcm.backup.removeDestination(id)));
      setConfirming(null);
      onChanged();
    } catch (e) {
      setError(errorMessage(t, e));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('backups.destinations.title')}</CardTitle>
        <CardDescription>{t('backups.destinations.description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {destinations.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="no-destination">
            {t('backups.destinations.empty')}
          </p>
        ) : (
          <ul className="flex flex-col divide-y rounded-lg border" data-testid="destinations">
            {destinations.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{d.label}</p>
                  <p className="truncate text-xs text-muted-foreground" dir="ltr">
                    {d.path}
                  </p>
                </div>
                <Badge tone={d.available ? 'success' : 'warning'}>
                  {d.available
                    ? t('backups.destinations.available')
                    : t('backups.destinations.unavailable')}
                </Badge>
                {confirming === d.id ? (
                  <span className="flex items-center gap-2">
                    <span className="text-xs">
                      {t('backups.destinations.removeConfirm', { label: d.label })}
                    </span>
                    <Button size="sm" variant="outline" onClick={() => void remove(d.id)}>
                      {t('backups.destinations.remove')}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                      {t('actions.cancel')}
                    </Button>
                  </span>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => setConfirming(d.id)}>
                    {t('backups.destinations.remove')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => void add(e)}>
          <div className="min-w-48 flex-1">
            <Field
              label={t('backups.destinations.labelLabel')}
              hint={t('backups.destinations.labelHint')}
            >
              {(props) => (
                <Input
                  {...props}
                  maxLength={120}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                />
              )}
            </Field>
          </div>
          <Button type="submit" data-testid="add-destination">
            <FolderPlus aria-hidden="true" />
            {t('backups.destinations.add')}
          </Button>
        </form>
        {error && <FormAlert>{error}</FormAlert>}
      </CardContent>
    </Card>
  );
}

function RunNowCard({
  destinations,
  onDone,
}: {
  destinations: BackupDestinationView[];
  onDone(): void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<BackupRunResultView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const labelOf = (id: string) => destinations.find((d) => d.id === id)?.label ?? id;

  const run = async () => {
    setBusy(true);
    setError(null);
    setResults(null);
    try {
      setResults(await call(window.dcm.backup.runNow()));
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      setBusy(false);
      onDone();
    }
  };

  return (
    <Card>
      <CardContent className="flex flex-col gap-3 pt-6">
        <Button
          data-testid="backup-now"
          className="self-start"
          disabled={busy || destinations.length === 0}
          onClick={() => void run()}
        >
          <HardDriveDownload aria-hidden="true" />
          {t('backups.runNow')}
        </Button>
        <p className="text-sm text-muted-foreground">{t('backups.runNowHint')}</p>
        {busy && (
          <p className="text-sm text-muted-foreground" role="status">
            {t('backups.running')}
          </p>
        )}
        {results?.map((r) => (
          <p
            key={r.backupId}
            data-testid="backup-result"
            data-status={r.status}
            className={
              r.status === 'verified' ? 'text-sm text-success' : 'text-sm text-destructive'
            }
          >
            {r.status === 'verified'
              ? t('backups.runSucceeded', { label: labelOf(r.destinationId) })
              : t('backups.runFailed', {
                  label: labelOf(r.destinationId),
                  reason: codeMessage(t, r.errorCode),
                })}
            {r.missingDocuments > 0 && (
              <span className="block text-destructive">
                {t('backups.missingDocuments', { n: r.missingDocuments })}
              </span>
            )}
          </p>
        ))}
        {error && <FormAlert>{error}</FormAlert>}
      </CardContent>
    </Card>
  );
}

function ScheduleCard() {
  const { t } = useTranslation();
  const fetchSchedule = useCallback(() => call(window.dcm.backup.schedule()), []);
  const [loaded] = useLoader(fetchSchedule);
  const [draft, setDraft] = useState<BackupScheduleView | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const schedule = draft ?? (loaded.kind === 'ready' ? loaded.data : null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!schedule) return;
    setError(null);
    setMessage(null);
    try {
      setDraft(await call(window.dcm.backup.setSchedule(schedule)));
      setMessage(t('backups.schedule.saved'));
    } catch (e) {
      setError(errorMessage(t, e));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('backups.schedule.title')}</CardTitle>
        <CardDescription>
          {t('backups.schedule.description')} {t('backups.schedule.documents')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {schedule && (
          <form className="flex flex-wrap items-end gap-4" onSubmit={(e) => void save(e)}>
            <Checkbox
              label={t('backups.schedule.enabled')}
              checked={schedule.enabled}
              onChange={(e) => setDraft({ ...schedule, enabled: e.target.checked })}
            />
            <div className="w-32">
              <Field label={t('backups.schedule.time')}>
                {(props) => (
                  <Input
                    {...props}
                    type="time"
                    dir="ltr"
                    required
                    value={schedule.time}
                    onChange={(e) => setDraft({ ...schedule, time: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <Button type="submit" variant="outline">
              {t('backups.schedule.save')}
            </Button>
          </form>
        )}
        {message && (
          <p role="status" className="mt-3 text-sm text-success">
            {message}
          </p>
        )}
        {error && <FormAlert>{error}</FormAlert>}
      </CardContent>
    </Card>
  );
}

function HistoryCard({
  records,
  destinations,
  onChanged,
}: {
  records: BackupRecordView[];
  destinations: BackupDestinationView[];
  onChanged(): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const [notice, setNotice] = useState<string | null>(null);
  const labelOf = (id: string) =>
    destinations.find((d) => d.id === id)?.label ?? t('backups.history.removedDestination');

  const verify = async (id: string) => {
    setNotice(null);
    try {
      const result = await call(window.dcm.backup.verify(id));
      setNotice(t(`backups.history.verifyResults.${result}`));
    } catch (e) {
      setNotice(errorMessage(t, e));
    }
    onChanged();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('backups.history.title')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {notice && (
          <p role="status" className="text-sm">
            {notice}
          </p>
        )}
        {records.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('backups.history.empty')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="backup-history">
              <thead>
                <tr className="text-start text-xs text-muted-foreground">
                  <th className="pb-2 pe-4 text-start font-medium">{t('backups.history.date')}</th>
                  <th className="pb-2 pe-4 text-start font-medium">
                    {t('backups.history.destination')}
                  </th>
                  <th className="pb-2 pe-4 text-start font-medium">{t('backups.history.kind')}</th>
                  <th className="pb-2 pe-4 text-start font-medium">
                    {t('backups.history.status')}
                  </th>
                  <th className="pb-2 pe-4 text-start font-medium">{t('backups.history.size')}</th>
                  <th />
                </tr>
              </thead>
              <tbody className="divide-y">
                {records.map((r) => (
                  <tr key={r.id} data-status={r.status}>
                    <td className="py-2 pe-4">
                      {formatDateTime(new Date(r.startedAt), preferences.language)}
                    </td>
                    <td className="py-2 pe-4">{labelOf(r.destinationId)}</td>
                    <td className="py-2 pe-4">{t(`backups.history.kinds.${r.kind}`)}</td>
                    <td className="py-2 pe-4">
                      <Badge tone={STATUS_TONE[r.status]}>
                        {t(
                          `backups.history.statuses.${r.errorCode === 'documents_missing' ? r.errorCode : r.status}`,
                        )}
                      </Badge>
                      {r.status === 'failed' && r.errorCode && (
                        <span className="block text-xs text-muted-foreground">
                          {codeMessage(t, r.errorCode)}
                        </span>
                      )}
                      {r.missingDocuments > 0 && (
                        <span className="block max-w-72 text-xs text-destructive">
                          {t('backups.missingDocuments', { n: r.missingDocuments })}
                        </span>
                      )}
                    </td>
                    <td className="py-2 pe-4" dir="ltr">
                      {r.size !== null
                        ? formatNumber(
                            Math.max(1, Math.round(r.size / 1024)),
                            preferences.language,
                            {
                              style: 'unit',
                              unit: 'kilobyte',
                            },
                          )
                        : '—'}
                    </td>
                    <td className="py-2 text-end">
                      {(r.status === 'verified' || r.status === 'missing') && (
                        <Button size="sm" variant="ghost" onClick={() => void verify(r.id)}>
                          {t('backups.history.verify')}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Documents missing or damaged on this computer: brought back from the backups (T3.16). */
function LostDocumentsCard() {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DocumentRecovery | null>(null);
  const [error, setError] = useState<string | null>(null);
  const left = result ? result.missing - result.recovered : 0;

  const search = async (from: () => Promise<IpcResult<DocumentRecovery | null>>) => {
    setBusy(true);
    setError(null);
    try {
      const found = await call(from());
      // Cancelled in the file dialog: the last result stays.
      if (found) setResult(found);
    } catch (e) {
      setError(errorMessage(t, e));
    }
    setBusy(false);
  };

  return (
    <Card data-testid="lost-documents">
      <CardHeader>
        <CardTitle>{t('backups.recovery.title')}</CardTitle>
        <CardDescription>{t('backups.recovery.description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void search(window.dcm.backup.recoverDocuments)}
          >
            {t('backups.recovery.start')}
          </Button>
          {left > 0 && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void search(window.dcm.backup.recoverDocumentsFromFile)}
            >
              {t('backups.recovery.chooseFile')}
            </Button>
          )}
        </div>
        <div role="status" className="flex flex-col gap-1 text-sm">
          {busy && <p className="text-muted-foreground">{t('backups.recovery.working')}</p>}
          {!busy && result && (
            <>
              <p className={left > 0 ? undefined : 'text-success'}>
                {result.missing === 0
                  ? t('backups.recovery.allIntact', { n: result.checked })
                  : t('backups.recovery.result', {
                      missing: result.missing,
                      recovered: result.recovered,
                    })}
              </p>
              {left > 0 && (
                <p className="text-destructive">{t('backups.recovery.notFound', { n: left })}</p>
              )}
              {left > 0 && result.unavailableFolders > 0 && (
                <p>{t('backups.recovery.unavailable', { n: result.unavailableFolders })}</p>
              )}
              {result.unreadableBackups > 0 && (
                <p>{t('backups.recovery.unreadable', { n: result.unreadableBackups })}</p>
              )}
            </>
          )}
        </div>
        {error && <FormAlert>{error}</FormAlert>}
      </CardContent>
    </Card>
  );
}

function RestoreCard() {
  const { t } = useTranslation();
  const withReauth = useReauth();
  return (
    <Card data-testid="restore-card">
      <CardHeader>
        <CardTitle>{t('backups.restoreTitle')}</CardTitle>
        <CardDescription>{t('backups.restoreDescription')}</CardDescription>
      </CardHeader>
      <CardContent>
        <RestoreWizard context="admin" withReauth={withReauth} />
      </CardContent>
    </Card>
  );
}
