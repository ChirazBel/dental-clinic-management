import { formatDate } from '@dcm/i18n';
import { AlertTriangle, CheckCircle2, HardDriveDownload, KeyRound } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { DataProtectionStatus } from '../../../shared/ipc';
import { call } from '../lib/bridge';
import { usePreferences } from '../lib/preferences';
import { useSession } from '../lib/session';
import { cn } from '../lib/utils';
import { buttonVariants } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';

function Indicator({
  ok,
  icon,
  title,
  detail,
  action,
  testId,
}: {
  ok: boolean;
  icon: ReactNode;
  title: string;
  detail: string;
  action?: ReactNode;
  testId: string;
}) {
  return (
    <div
      data-testid={testId}
      data-state={ok ? 'ok' : 'attention'}
      className={cn(
        'flex flex-1 items-start gap-3 rounded-lg border p-4',
        ok ? 'border-success/30 bg-success/5' : 'border-destructive/30 bg-destructive/5',
      )}
    >
      <div
        className={cn(
          'flex size-9 shrink-0 items-center justify-center rounded-lg [&_svg]:size-4',
          ok ? 'bg-success/12 text-success' : 'bg-destructive/12 text-destructive',
        )}
      >
        {icon}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="flex items-center gap-1.5 text-sm font-semibold">
          {ok ? (
            <CheckCircle2 className="size-4 text-success" aria-hidden="true" />
          ) : (
            <AlertTriangle className="size-4 text-destructive" aria-hidden="true" />
          )}
          {title}
        </p>
        <p className="text-sm text-muted-foreground">{detail}</p>
        {action}
      </div>
    </div>
  );
}

/**
 * "Data protection" card (docs/PHASE2_PLAN.md §9a): backup and recovery-code status, visible
 * to every user so a missing backup is noticed; only administrators get the actions.
 */
export function DataProtectionCard() {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const { can } = useSession();
  const [status, setStatus] = useState<DataProtectionStatus | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    call(window.dcm.dataProtection.status()).then(setStatus, () => setFailed(true));
  }, []);

  const recoveryOk = status?.recovery.acknowledged === true;
  const backupOk = status?.backup.configured === true && status.backup.lastSuccessAt !== null;

  return (
    <Card data-testid="data-protection">
      <CardHeader>
        <CardTitle>{t('dataProtection.title')}</CardTitle>
        <CardDescription>{t('dataProtection.description')}</CardDescription>
      </CardHeader>
      <CardContent>
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            {t('errors.generic')}
          </p>
        )}
        {status && (
          <div className="flex flex-col gap-3 md:flex-row">
            <Indicator
              testId="backup-indicator"
              ok={backupOk}
              icon={<HardDriveDownload />}
              title={backupOk ? t('dataProtection.backupOk') : t('dataProtection.backupMissing')}
              detail={
                status.backup.available
                  ? t('dataProtection.backupDetail')
                  : t('dataProtection.backupComing')
              }
              action={
                can('admin.backup.run') ? (
                  <Link
                    to="/backups"
                    className={cn(
                      buttonVariants({ variant: 'outline', size: 'sm' }),
                      'mt-2 self-start',
                    )}
                  >
                    {t('dataProtection.configureBackups')}
                  </Link>
                ) : (
                  !backupOk && (
                    <p className="text-xs text-muted-foreground">
                      {t('dataProtection.tellAdministrator')}
                    </p>
                  )
                )
              }
            />
            <Indicator
              testId="recovery-indicator"
              ok={recoveryOk}
              icon={<KeyRound />}
              title={
                recoveryOk ? t('dataProtection.recoveryOk') : t('dataProtection.recoveryMissing')
              }
              detail={
                recoveryOk && status.recovery.createdAt
                  ? t('dataProtection.recoveryCreated', {
                      date: formatDate(new Date(status.recovery.createdAt), preferences.language),
                    })
                  : t('dataProtection.recoveryDetail')
              }
              action={
                can('admin.recovery') ? (
                  <Link
                    to="/administration"
                    className={cn(
                      buttonVariants({ variant: 'outline', size: 'sm' }),
                      'mt-2 self-start',
                    )}
                  >
                    {t('dataProtection.manageRecovery')}
                  </Link>
                ) : undefined
              }
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
