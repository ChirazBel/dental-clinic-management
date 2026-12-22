/**
 * Audit log viewer with integrity verification (T2.10). Administrators only (admin.audit,
 * enforced in the main process).
 *
 * Read-only: the page lists entries page by page and asks the main process to verify the log on
 * demand. Only the verification is recorded (`audit.verified`); viewing is not. Entries arrive
 * already reduced to allow-listed details (no hash, no raw JSON); this page only labels them.
 */
import { formatDateTime, formatNumber } from '@dcm/i18n';
import { ENTITY_REGISTRY } from '@dcm/shared';
import { ScrollText, ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AUDIT_ACTION_GROUPS,
  AUDIT_ACTIONS,
  AUDIT_DATA_OPERATIONS,
  AUDIT_DETAIL_FIELDS,
  type AuditActionGroup,
  type AuditDetailValue,
} from '../../../shared/audit-actions';
import type {
  AuditEntryView,
  AuditFilterOptions,
  AuditListQuery,
  AuditVerificationView,
} from '../../../shared/ipc';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Field, FormAlert, Input } from '../components/ui/input';
import { useToast } from '../components/ui/toast';
import { call } from '../lib/bridge';
import { errorMessage } from '../lib/errors';
import { usePreferences } from '../lib/preferences';

const PAGE_SIZE = 50;
/** Entity types labelled in data-change entries: every registered entity, and local-only ones. */
export const AUDIT_ENTITY_TYPES: readonly string[] = [
  ...Object.keys(ENTITY_REGISTRY),
  'auth_session',
  'backup',
  'backup_destination',
];

interface Filters {
  from: string;
  to: string;
  userId: string;
  group: '' | AuditActionGroup;
  deviceId: string;
}
const NO_FILTERS: Filters = { from: '', to: '', userId: '', group: '', deviceId: '' };

function toQuery(f: Filters, before?: number): AuditListQuery {
  return {
    limit: PAGE_SIZE,
    ...(before !== undefined ? { before } : {}),
    ...(f.from ? { from: f.from } : {}),
    ...(f.to ? { to: f.to } : {}),
    ...(f.userId ? { userId: f.userId } : {}),
    ...(f.group ? { group: f.group } : {}),
    ...(f.deviceId ? { deviceId: f.deviceId } : {}),
  } as AuditListQuery;
}

export function AuditLogPage() {
  return (
    <div className="flex flex-col gap-6">
      <VerificationCard />
      <EntriesCard />
    </div>
  );
}

// --- Verification ---------------------------------------------------------------------------------

function VerificationCard() {
  const { t } = useTranslation();
  const toast = useToast();
  const [result, setResult] = useState<AuditVerificationView | null>(null);
  const [busy, setBusy] = useState(false);

  const verify = async () => {
    setBusy(true);
    try {
      const r = await call(window.dcm.audit.verify());
      setResult(r);
      if (r.status === 'broken') toast.error(t('audit.verify.brokenToast'));
      else if (r.status === 'attention') toast.error(t('audit.verify.attentionToast'));
      else toast.success(t('audit.verify.doneToast'));
    } catch (e) {
      toast.error(errorMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('audit.verify.title')}</CardTitle>
          <CardDescription>{t('audit.verify.description')}</CardDescription>
        </div>
        <Button onClick={() => void verify()} disabled={busy} data-testid="audit-verify">
          <ShieldCheck aria-hidden="true" />
          {busy ? t('audit.verify.running') : t('audit.verify.run')}
        </Button>
      </CardHeader>
      {result && (
        <CardContent>
          <VerificationResult result={result} />
        </CardContent>
      )}
    </Card>
  );
}

function VerificationResult({ result }: { result: AuditVerificationView }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const lang = preferences.language;
  const n = (v: number) => formatNumber(v, lang);
  const when = (iso: string) => formatDateTime(new Date(iso), lang);

  if (result.status === 'broken') {
    return (
      <div
        className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-4"
        data-testid="audit-result"
        data-status={result.status}
      >
        <p className="flex items-center gap-2 font-medium text-destructive">
          <ShieldAlert aria-hidden="true" className="size-5" />
          {t('audit.verify.broken')}
        </p>
        <p className="text-sm">{t(`audit.problems.${result.problem ?? 'broken_link'}`)}</p>
        {result.brokenAt?.occurredAt && (
          <p className="text-sm text-muted-foreground">
            {t('audit.verify.brokenAt', { date: when(result.brokenAt.occurredAt) })}
          </p>
        )}
        <p className="text-sm">{t('audit.verify.brokenAdvice')}</p>
      </div>
    );
  }
  const confirmed = result.status === 'intact';
  const tone = confirmed ? 'success' : 'warning';
  const heading = confirmed
    ? t('audit.verify.intact')
    : result.status === 'attention'
      ? t('audit.verify.attention')
      : t('audit.verify.unconfirmed');
  return (
    <div
      className={
        tone === 'success'
          ? 'flex flex-col gap-2 rounded-lg border border-success/40 bg-success/5 p-4'
          : 'flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/5 p-4'
      }
      data-testid="audit-result"
      data-status={result.status}
    >
      <p
        className={
          tone === 'success'
            ? 'flex items-center gap-2 font-medium text-success'
            : 'flex items-center gap-2 font-medium text-warning'
        }
      >
        {confirmed ? (
          <ShieldCheck aria-hidden="true" className="size-5" />
        ) : result.status === 'attention' ? (
          <ShieldAlert aria-hidden="true" className="size-5" />
        ) : (
          <ShieldQuestion aria-hidden="true" className="size-5" />
        )}
        {heading}
      </p>
      <p className="text-sm">
        {t('audit.verify.summary', { entries: n(result.entries), devices: n(result.devices) })}
      </p>
      {result.attention.includes('damaged_files') && (
        <p className="text-sm text-warning" data-testid="audit-damaged">
          {t('audit.verify.attentionReasons.damaged_files', { n: n(result.files.damaged) })}
        </p>
      )}
      {result.attention.includes('missing_files') && (
        <p className="text-sm text-warning" data-testid="audit-missing">
          {t('audit.verify.attentionReasons.missing_files', { n: n(result.files.missing) })}
        </p>
      )}
      {result.confirmedUpTo && (
        <p className="text-sm">
          {t('audit.verify.confirmedBy', {
            files: n(result.files.confirmed),
            date: when(result.confirmedUpTo),
          })}
        </p>
      )}
      {result.status === 'intact_unconfirmed' && result.unconfirmedReason && (
        <p className="text-sm">{t(`audit.verify.reasons.${result.unconfirmedReason}`)}</p>
      )}
      {result.newestRecordedAt && (
        <div className="flex flex-col gap-1 text-sm" data-testid="audit-newest">
          <p data-testid="audit-newest-recorded">
            {t('audit.verify.newestRecorded', { date: when(result.newestRecordedAt) })}
          </p>
          <p data-testid="audit-newest-confirmed">
            {result.confirmedUpTo
              ? t('audit.verify.newestConfirmed', { date: when(result.confirmedUpTo) })
              : t('audit.verify.noneConfirmed')}
          </p>
        </div>
      )}
      {result.folders.unreachable > 0 && (
        <p className="text-sm text-muted-foreground">
          {t('audit.verify.foldersUnreachable', { n: n(result.folders.unreachable) })}
        </p>
      )}
      <p className="text-xs text-muted-foreground">{t('audit.verify.limit')}</p>
      <p className="text-xs text-muted-foreground">{t('audit.verify.osLimit')}</p>
    </div>
  );
}

// --- Entries --------------------------------------------------------------------------------------

const fetchFilterOptions = () => call(window.dcm.audit.filters());

function EntriesCard() {
  const { t } = useTranslation();
  const [options, setOptions] = useState<AuditFilterOptions | null>(null);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [entries, setEntries] = useState<AuditEntryView[] | null>(null);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchFilterOptions().then(setOptions, (e: unknown) => setError(errorMessage(t, e)));
  }, [t]);

  const rangeInvalid = filters.from !== '' && filters.to !== '' && filters.from > filters.to;
  // Bumped on every filter change: an older page arriving afterwards is dropped.
  const generation = useRef(0);

  // First page, again whenever the filters change.
  useEffect(() => {
    if (rangeInvalid) return;
    let cancelled = false;
    call(window.dcm.audit.list(toQuery(filters))).then(
      (page) => {
        if (cancelled) return;
        setEntries(page.entries);
        setNextBefore(page.nextBefore);
        setError(null);
      },
      (e: unknown) => !cancelled && setError(errorMessage(t, e)),
    );
    return () => {
      cancelled = true;
    };
  }, [filters, rangeInvalid, t]);

  const loadMore = async (before: number) => {
    const started = generation.current;
    setBusy(true);
    try {
      const page = await call(window.dcm.audit.list(toQuery(filters, before)));
      if (generation.current !== started) return;
      setEntries((shown) => [...(shown ?? []), ...page.entries]);
      setNextBefore(page.nextBefore);
    } catch (e) {
      if (generation.current === started) setError(errorMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  const set = (next: Filters) => {
    generation.current += 1;
    setEntries(null);
    setNextBefore(null);
    setError(null);
    setFilters(next);
  };
  const setOne = <K extends keyof Filters>(key: K, value: Filters[K]) =>
    set({ ...filters, [key]: value });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ScrollText aria-hidden="true" className="size-5" />
          {t('audit.title')}
        </CardTitle>
        <CardDescription>{t('audit.description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
          aria-label={t('audit.filters.title')}
          onSubmit={(e) => e.preventDefault()}
        >
          <Field label={t('audit.filters.from')}>
            {(props) => (
              <Input
                {...props}
                type="date"
                value={filters.from}
                onChange={(e) => setOne('from', e.target.value)}
              />
            )}
          </Field>
          <Field
            label={t('audit.filters.to')}
            error={rangeInvalid ? t('validation.dateRange') : null}
          >
            {(props) => (
              <Input
                {...props}
                type="date"
                value={filters.to}
                onChange={(e) => setOne('to', e.target.value)}
              />
            )}
          </Field>
          <Field label={t('audit.filters.user')}>
            {(props) => (
              <select
                {...props}
                className="h-9 rounded-md border bg-card px-2 text-sm"
                value={filters.userId}
                onChange={(e) => setOne('userId', e.target.value)}
              >
                <option value="">{t('audit.filters.all')}</option>
                <option value="system">{t('audit.system')}</option>
                {options?.users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.displayName}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('audit.filters.group')}>
            {(props) => (
              <select
                {...props}
                className="h-9 rounded-md border bg-card px-2 text-sm"
                value={filters.group}
                onChange={(e) => setOne('group', e.target.value as Filters['group'])}
              >
                <option value="">{t('audit.filters.all')}</option>
                {AUDIT_ACTION_GROUPS.map((g) => (
                  <option key={g} value={g}>
                    {t(`audit.groups.${g}`)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {options && options.devices.length > 1 && (
            <Field label={t('audit.filters.device')}>
              {(props) => (
                <select
                  {...props}
                  className="h-9 rounded-md border bg-card px-2 text-sm"
                  value={filters.deviceId}
                  onChange={(e) => setOne('deviceId', e.target.value)}
                >
                  <option value="">{t('audit.filters.all')}</option>
                  {options.devices.map((d) => (
                    <option key={d} value={d}>
                      {deviceLabel(t, d, options.currentDeviceId)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}
          <div className="flex items-end">
            <Button type="button" variant="outline" onClick={() => set(NO_FILTERS)}>
              {t('audit.filters.reset')}
            </Button>
          </div>
        </form>

        {error && <FormAlert>{error}</FormAlert>}
        {entries === null && !error && !rangeInvalid && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('status.loading')}
          </p>
        )}
        {entries && entries.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('audit.empty')}</p>
        )}
        {entries && entries.length > 0 && (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm" data-testid="audit-table">
              <thead className="bg-muted/50 text-start text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 text-start font-medium">
                    {t('audit.columns.when')}
                  </th>
                  <th scope="col" className="px-3 py-2 text-start font-medium">
                    {t('audit.columns.user')}
                  </th>
                  <th scope="col" className="px-3 py-2 text-start font-medium">
                    {t('audit.columns.action')}
                  </th>
                  <th scope="col" className="px-3 py-2 text-start font-medium">
                    {t('audit.columns.details')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {entries.map((entry) => (
                  <EntryRow
                    key={entry.seq}
                    entry={entry}
                    currentDeviceId={options?.currentDeviceId ?? null}
                    multipleDevices={(options?.devices.length ?? 1) > 1}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {nextBefore !== null && (
          <div>
            <Button variant="outline" disabled={busy} onClick={() => void loadMore(nextBefore)}>
              {t('audit.more')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

type T = ReturnType<typeof useTranslation>['t'];

function deviceLabel(t: T, deviceId: string, current: string | null): string {
  return deviceId === current
    ? t('audit.thisDevice')
    : t('audit.otherDevice', { id: deviceId.slice(-8) });
}

/** A translated label for an action; unknown actions are shown as their code. */
export function actionLabel(t: T, action: string): string {
  // The main process replaces an action of an unexpected shape with this code (L4).
  if (action === 'withheld') return t('audit.withheldAction');
  if ((AUDIT_ACTIONS as readonly string[]).includes(action)) {
    return t(`audit.actions.${action}`);
  }
  const [entity, operation] = action.split('.');
  if (
    entity &&
    operation &&
    AUDIT_ENTITY_TYPES.includes(entity) &&
    (AUDIT_DATA_OPERATIONS as readonly string[]).includes(operation)
  ) {
    return t('audit.dataChange', {
      entity: t(`audit.entities.${entity}`),
      operation: t(`audit.operations.${operation}`),
    });
  }
  return action;
}

function EntryRow({
  entry,
  currentDeviceId,
  multipleDevices,
}: {
  entry: AuditEntryView;
  currentDeviceId: string | null;
  multipleDevices: boolean;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const label = actionLabel(t, entry.action);
  const known = label !== entry.action;
  return (
    <tr data-testid="audit-entry" data-action={entry.action} className="align-top">
      <td className="px-3 py-2 whitespace-nowrap tabular-nums">
        {formatDateTime(new Date(entry.occurredAt), preferences.language)}
        {multipleDevices && (
          <span className="block text-xs text-muted-foreground">
            {deviceLabel(t, entry.deviceId, currentDeviceId)}
          </span>
        )}
      </td>
      <td className="px-3 py-2">
        {entry.user ? (
          <>
            <span className="block">{entry.user.displayName ?? t('audit.deletedUser')}</span>
            {entry.user.username && (
              <span className="block text-xs text-muted-foreground" dir="ltr">
                <span className="ltr-isolate">{entry.user.username}</span>
              </span>
            )}
          </>
        ) : (
          <span className="text-muted-foreground">{t('audit.system')}</span>
        )}
      </td>
      <td className="px-3 py-2">
        {known ? label : <code dir="ltr">{label}</code>}
        {entry.entityId && (
          <span className="block text-xs text-muted-foreground" dir="ltr">
            <span className="ltr-isolate font-mono">{entry.entityId.slice(-8)}</span>
          </span>
        )}
      </td>
      <td className="px-3 py-2">
        <DetailList details={entry.details} withheld={entry.withheld} />
      </td>
    </tr>
  );
}

function DetailList({
  details,
  withheld,
}: {
  details: Record<string, AuditDetailValue>;
  withheld: number;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const items = Object.entries(details);
  if (items.length === 0 && withheld === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <dl className="flex flex-col gap-0.5 text-xs">
      {items.map(([key, value]) => (
        <div key={key} className="flex flex-wrap gap-1">
          <dt className="text-muted-foreground">
            {key in AUDIT_DETAIL_FIELDS ? t(`audit.details.${key}`) : key}
          </dt>
          <dd>{renderValue(t, key, value, preferences.language)}</dd>
        </div>
      ))}
      {withheld > 0 && (
        <div>
          <Badge tone="neutral">{t('audit.withheld', { n: withheld })}</Badge>
        </div>
      )}
    </dl>
  );
}

function renderValue(
  t: T,
  key: string,
  value: AuditDetailValue,
  language: Parameters<typeof formatNumber>[1],
) {
  const kind = AUDIT_DETAIL_FIELDS[key as keyof typeof AUDIT_DETAIL_FIELDS];
  if (typeof value === 'boolean') return value ? t('audit.yes') : t('audit.no');
  if (typeof value === 'number') return formatNumber(value, language);
  if (Array.isArray(value)) {
    return (
      <span dir="ltr" className="ltr-isolate font-mono">
        {value.join(', ')}
      </span>
    );
  }
  if (kind === 'id') {
    return (
      <span dir="ltr" className="ltr-isolate font-mono">
        {value.slice(-8)}
      </span>
    );
  }
  if (kind === 'code' && (key === 'result' || key === 'kind' || key === 'reason')) {
    return t(`audit.values.${value}`, { defaultValue: value });
  }
  return (
    <span dir="ltr" className="ltr-isolate font-mono">
      {value}
    </span>
  );
}
