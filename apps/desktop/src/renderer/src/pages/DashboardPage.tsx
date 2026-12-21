import { formatDate } from '@dcm/i18n';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Fingerprint,
  KeyRound,
  RefreshCw,
  Server,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { SystemStatus } from '../../../shared/ipc';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { DataProtectionCard } from '../components/DataProtectionCard';
import { call } from '../lib/bridge';
import { useNow } from '../lib/use-now';
import { usePreferences } from '../lib/preferences';

function StatusRow({
  icon,
  label,
  children,
}: {
  icon: ReactNode;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-4 py-3">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4">
        {icon}
      </div>
      <dt className="min-w-0 flex-1 text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium">{children}</dd>
    </div>
  );
}

type LoadState = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; status: SystemStatus };

export function DashboardPage() {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const now = useNow();

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    call(window.dcm.system.status()).then(
      (status) => !cancelled && setState({ kind: 'ready', status }),
      () => !cancelled && setState({ kind: 'error' }),
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = () => {
    setState({ kind: 'loading' });
    setAttempt((n) => n + 1);
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm text-muted-foreground">{t('dashboard.today')}</p>
          <p className="text-2xl font-semibold tracking-tight" data-testid="today">
            {formatDate(now, preferences.language, 'full')}
          </p>
        </div>
      </div>

      <DataProtectionCard />

      <Card>
        <CardHeader>
          <CardTitle>{t('dashboard.systemStatus')}</CardTitle>
          <CardDescription>{t('dashboard.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent>
          {state.kind === 'loading' && (
            <p role="status" className="text-sm text-muted-foreground">
              {t('status.loading')}
            </p>
          )}
          {state.kind === 'error' && (
            <div
              role="alert"
              className="flex items-center justify-between gap-4 rounded-lg bg-destructive/10 p-4 text-sm text-destructive"
            >
              <span className="flex items-center gap-2">
                <AlertTriangle className="size-4" aria-hidden="true" />
                {t('errors.loadStatus')}
              </span>
              <Button variant="outline" size="sm" onClick={retry}>
                <RefreshCw aria-hidden="true" />
                {t('actions.retry')}
              </Button>
            </div>
          )}
          {state.kind === 'ready' && (
            <dl className="divide-y" data-testid="system-status">
              <StatusRow icon={<Database />} label={t('dashboard.database')}>
                {state.status.database.ok ? (
                  <Badge tone="success">
                    <CheckCircle2 className="size-3" aria-hidden="true" />
                    {t('dashboard.databaseReady')}
                  </Badge>
                ) : (
                  <Badge tone="danger">{t('dashboard.databaseError')}</Badge>
                )}
              </StatusRow>
              <StatusRow icon={<Database />} label={t('dashboard.schemaVersion')}>
                <code className="ltr-isolate text-xs">
                  {state.status.database.schemaVersion ?? '—'}
                </code>
              </StatusRow>
              <StatusRow icon={<KeyRound />} label={t('dashboard.encryption')}>
                <span
                  data-testid="key-protection"
                  data-protection={state.status.database.keyProtection}
                >
                  {state.status.database.keyProtection === 'os' ? (
                    <Badge tone="success">{t('dashboard.encryptionOn')}</Badge>
                  ) : (
                    <Badge tone="warning">{t('dashboard.encryptionDevKey')}</Badge>
                  )}
                </span>
              </StatusRow>
              <StatusRow icon={<Fingerprint />} label={t('dashboard.device')}>
                <code className="ltr-isolate text-xs" data-testid="device-id">
                  {state.status.deviceId}
                </code>
              </StatusRow>
              <StatusRow icon={<Server />} label={t('dashboard.sync')}>
                <span className="text-muted-foreground">{t('dashboard.syncNotConfigured')}</span>
              </StatusRow>
              <StatusRow icon={<RefreshCw />} label={t('dashboard.pendingChanges')}>
                <span className="ltr-isolate tabular-nums">{state.status.sync.pendingOutbox}</span>
              </StatusRow>
              <StatusRow icon={<CheckCircle2 />} label={t('dashboard.appVersion')}>
                <span className="ltr-isolate tabular-nums" data-testid="app-version">
                  {state.status.appVersion}
                </span>
              </StatusRow>
            </dl>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
