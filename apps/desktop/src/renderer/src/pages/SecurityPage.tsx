/**
 * Read-only security overview (T2.27; PR 2c decision 1). Administrators with admin.settings.
 *
 * Shows the configuration in force as the main process reports it: the fixed policy, the
 * database cipher, a fresh check of the OS key protection, the recovery-code state (never the
 * code), account counts and the latest audit verification. Nothing here can be changed: the
 * approved policy is fixed in code, and this page has no input and calls no write channel.
 */
import { formatDateTime, formatNumber } from '@dcm/i18n';
import { KeyRound, LockKeyhole, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { SecurityStatusView } from '../../../shared/ipc';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { FormAlert } from '../components/ui/input';
import { call } from '../lib/bridge';
import { errorMessage } from '../lib/errors';
import { usePreferences } from '../lib/preferences';
import { useSession } from '../lib/session';
import { useLoader } from '../lib/use-loader';

const fetchStatus = () => call(window.dcm.security.status());

function Row({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div
      className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2"
      data-testid={testId}
    >
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium">{children}</dd>
    </div>
  );
}

export function SecurityPage() {
  const { t } = useTranslation();
  const [loaded, reload] = useLoader(fetchStatus);
  if (loaded.kind === 'error') {
    return (
      <div className="flex flex-col gap-3">
        <FormAlert>{errorMessage(t, loaded.error)}</FormAlert>
        <div>
          <Button variant="outline" onClick={reload}>
            {t('actions.retry')}
          </Button>
        </div>
      </div>
    );
  }
  if (loaded.kind === 'loading') {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('status.loading')}
      </p>
    );
  }
  return <SecurityOverview status={loaded.data} onRefresh={reload} />;
}

function SecurityOverview({
  status,
  onRefresh,
}: {
  status: SecurityStatusView;
  onRefresh(): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const { can } = useSession();
  const lang = preferences.language;
  const n = (v: number) => formatNumber(v, lang);
  const when = (iso: string) => formatDateTime(new Date(iso), lang);
  const { policy, keyProtection } = status;

  return (
    <div className="flex flex-col gap-6" data-testid="security-page">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex max-w-prose flex-col gap-2 text-sm text-muted-foreground">
          <p>{t('security.readOnly')}</p>
          <p data-testid="security-os-limit">{t('security.osLimit')}</p>
        </div>
        <Button variant="outline" onClick={onRefresh}>
          <RefreshCw aria-hidden="true" />
          {t('security.refresh')}
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <LockKeyhole aria-hidden="true" className="size-5" />
            {t('security.protection.title')}
          </CardTitle>
          <CardDescription>{t('security.protection.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="divide-y">
            <Row label={t('security.protection.database')} testId="security-cipher">
              {status.database.atRest.encrypted ? (
                <span className="flex flex-col items-end gap-1">
                  <span className="flex items-center gap-2">
                    <Badge tone="success">{t('security.on')}</Badge>
                    {status.database.cipher && (
                      <span dir="ltr" className="ltr-isolate font-mono text-xs">
                        {status.database.cipher}
                      </span>
                    )}
                  </span>
                  <span className="text-xs font-normal text-muted-foreground">
                    {t('security.protection.atRestChecked')}
                  </span>
                </span>
              ) : (
                // Never "protected" when the file itself is readable (review finding M1).
                <span className="flex flex-col items-end gap-1" data-at-rest="not-encrypted">
                  <Badge tone="danger">{t('security.notEncrypted')}</Badge>
                  <span className="text-xs font-normal text-muted-foreground">
                    {t(`security.protection.atRest.${status.database.atRest.problem}`)}
                  </span>
                </span>
              )}
            </Row>
            <Row label={t('security.protection.keyStore')}>
              {t(`security.stores.${keyProtection.store}`)}
            </Row>
            <Row label={t('security.protection.keyCheck')} testId="security-key-check">
              {keyProtection.check.usable ? (
                <Badge tone="success">{t('security.protection.keyOk')}</Badge>
              ) : (
                <span className="flex flex-col items-end gap-1">
                  <Badge tone="danger">{t('security.protection.keyNotOk')}</Badge>
                  <span className="text-xs font-normal text-muted-foreground">
                    {t(`security.keyReasons.${keyProtection.check.reason}`, {
                      defaultValue: t('security.keyReasons.other'),
                    })}
                  </span>
                </span>
              )}
            </Row>
            <Row label={t('security.protection.checkedAt')}>{when(keyProtection.checkedAt)}</Row>
            <Row label={t('security.protection.launchGuard')}>
              {status.launchGuard.enforced ? (
                <Badge tone="success">{t('security.on')}</Badge>
              ) : (
                <Badge tone="warning">{t('security.protection.launchGuardDev')}</Badge>
              )}
            </Row>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck aria-hidden="true" className="size-5" />
            {t('security.policy.title')}
          </CardTitle>
          <CardDescription>{t('security.policy.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="divide-y" data-testid="security-policy">
            <Row label={t('security.policy.passwordLength')}>
              {t('security.policy.passwordLengthValue', {
                min: n(policy.passwordMinLength),
                max: n(policy.passwordMaxLength),
              })}
            </Row>
            <Row label={t('security.policy.hashing')}>
              {t('security.policy.hashingValue', {
                memory: n(policy.passwordHashing.memoryKiB / 1024),
                iterations: n(policy.passwordHashing.iterations),
              })}
            </Row>
            <Row label={t('security.policy.lockout')}>
              {t('security.policy.lockoutValue', {
                attempts: n(policy.lockout.failedAttempts),
                first: n(policy.lockout.firstLockMinutes),
                max: n(policy.lockout.maxLockMinutes),
              })}
            </Row>
            <Row label={t('security.policy.idleLock')}>
              {t('security.minutes', { n: n(policy.idleLockMinutes) })}
            </Row>
            <Row label={t('security.policy.maxSession')}>
              {t('security.hours', { n: n(policy.maxSessionHours) })}
            </Row>
            <Row label={t('security.policy.reauth')}>
              {t('security.minutes', { n: n(policy.reauthWindowMinutes) })}
            </Row>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound aria-hidden="true" className="size-5" />
            {t('security.recovery.title')}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="divide-y">
            <Row label={t('security.recovery.state')}>
              {status.recovery.configured ? (
                <Badge tone="success">{t('security.recovery.configured')}</Badge>
              ) : (
                <Badge tone="danger">{t('security.recovery.missing')}</Badge>
              )}
            </Row>
            {status.recovery.createdAt && (
              <Row label={t('security.recovery.createdAt')}>{when(status.recovery.createdAt)}</Row>
            )}
            {status.recovery.rotatedAt && (
              <Row label={t('security.recovery.rotatedAt')}>{when(status.recovery.rotatedAt)}</Row>
            )}
          </dl>
          <p className="mt-2 text-xs text-muted-foreground">{t('security.recovery.custody')}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users aria-hidden="true" className="size-5" />
            {t('security.accounts.title')}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="divide-y">
            <Row label={t('security.accounts.active')}>{n(status.accounts.active)}</Row>
            <Row label={t('security.accounts.administrators')}>
              {n(status.accounts.administrators)}
            </Row>
            <Row label={t('security.accounts.locked')}>{n(status.accounts.locked)}</Row>
            <Row label={t('security.accounts.mustChangePassword')}>
              {n(status.accounts.mustChangePassword)}
            </Row>
            <Row label={t('security.audit.last')} testId="security-last-verification">
              {status.lastAuditVerification ? (
                <span className="flex flex-col items-end gap-1">
                  <Badge
                    tone={
                      status.lastAuditVerification.result === 'intact'
                        ? 'success'
                        : status.lastAuditVerification.result === 'broken'
                          ? 'danger'
                          : 'warning'
                    }
                  >
                    {t(`audit.values.${status.lastAuditVerification.result}`, {
                      defaultValue: status.lastAuditVerification.result,
                    })}
                  </Badge>
                  <span className="text-xs font-normal text-muted-foreground">
                    {when(status.lastAuditVerification.at)}
                    {status.lastAuditVerification.by &&
                      ` · ${status.lastAuditVerification.by.displayName}`}
                  </span>
                  <span className="text-xs font-normal text-muted-foreground">
                    {t('security.audit.pastResult')}
                  </span>
                </span>
              ) : (
                <Badge tone="warning">{t('security.audit.never')}</Badge>
              )}
            </Row>
          </dl>
          {can('admin.audit') && (
            <p className="mt-3 text-sm">
              <Link to="/audit" className="text-primary underline">
                {t('security.audit.open')}
              </Link>
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
