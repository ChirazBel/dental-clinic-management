import { LifeBuoy, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AppModeView } from '../../../shared/ipc';
import { RestoreWizard } from '../components/RestoreWizard';
import { Button } from '../components/ui/button';
import { call } from '../lib/bridge';
import { AuthLayout } from './auth/AuthLayout';

/**
 * Shown instead of the application when the database cannot be used (recovery mode) or once a
 * restore is staged. No account, session or data is available here: only restoring from a
 * backup with the recovery code of the clinic, and restarting.
 */
export function RecoveryScreen({
  mode,
}: {
  mode: Extract<AppModeView, { mode: 'recovery' } | { mode: 'restart_required' }>;
}) {
  const { t } = useTranslation();
  if (mode.mode === 'restart_required') {
    return (
      <AuthLayout title={t('restore.stagedTitle')} showLanguage={false}>
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">{t('restore.stagedBody')}</p>
          <Button onClick={() => void call(window.dcm.app.restart()).catch(() => undefined)}>
            <RotateCcw aria-hidden="true" />
            {t('restore.restartNow')}
          </Button>
        </div>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout
      title={t('recoveryMode.title')}
      description={t('recoveryMode.description')}
      showLanguage={false}
      wide
    >
      <div className="flex flex-col gap-4" data-testid="recovery-screen" data-reason={mode.reason}>
        <p className="flex items-start gap-2 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          <LifeBuoy className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {t(`recoveryMode.reasons.${mode.reason}`)}
        </p>
        <p className="text-sm">{t('recoveryMode.whatToDo')}</p>
        <RestoreWizard context="recovery" />
      </div>
    </AuthLayout>
  );
}
