import { KeyRound, Loader2, RotateCcw } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppModeView } from '../../../shared/ipc';
import { Button } from '../components/ui/button';
import { call } from '../lib/bridge';
import { AuthLayout } from './auth/AuthLayout';

/** How often the "preparing" screen asks whether the key has been verified. */
export const FIRST_RUN_POLL_MS = 1000;

type FirstRunMode = Extract<AppModeView, { mode: 'preparing' } | { mode: 'first_run_failed' }>;

/**
 * First start of a new installation (T2.32). Setup is not offered until the main process has
 * saved the database key with the operating system and verified it from a new process.
 */
export function FirstRunScreen({
  mode,
  onModeChange,
}: {
  mode: FirstRunMode;
  /** Called with the next mode once the main process leaves the "preparing" state. */
  onModeChange: (next: AppModeView) => void;
}) {
  const { t } = useTranslation();

  useEffect(() => {
    if (mode.mode !== 'preparing') return;
    let stopped = false;
    const timer = setInterval(() => {
      // While the main process switches to the normal routes the call can fail: ask again.
      call(window.dcm.app.mode())
        .then((next) => {
          if (!stopped && next.mode !== 'preparing') {
            stopped = true;
            clearInterval(timer);
            onModeChange(next);
          }
        })
        .catch(() => undefined);
    }, FIRST_RUN_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [mode.mode, onModeChange]);

  if (mode.mode === 'preparing') {
    return (
      <AuthLayout title={t('firstRun.preparingTitle')} showLanguage={false}>
        <div
          className="flex items-start gap-3 text-sm text-muted-foreground"
          data-testid="first-run-preparing"
          role="status"
          aria-live="polite"
        >
          <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" aria-hidden="true" />
          <p>{t('firstRun.preparingBody')}</p>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title={t('firstRun.failedTitle')}
      description={t('firstRun.failedDescription')}
      showLanguage={false}
      wide
    >
      <div className="flex flex-col gap-4" data-testid="first-run-failed" data-reason={mode.reason}>
        <p
          className="flex items-start gap-2 rounded-lg bg-destructive/10 p-3 text-sm text-destructive"
          role="alert"
        >
          <KeyRound className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            {t(`firstRun.reasons.${mode.reason}`)}{' '}
            <span className="font-mono text-xs" dir="ltr">
              ({mode.reason})
            </span>
          </span>
        </p>
        <div className="flex flex-col gap-1 text-sm">
          <p className="font-medium">{t('firstRun.whatToDo')}</p>
          <ul className="list-disc ps-5">
            <li>{t('firstRun.stepRestart')}</li>
            <li>{t('firstRun.stepAccount')}</li>
            <li>{t('firstRun.stepKeychain')}</li>
            <li>{t('firstRun.stepSupport')}</li>
          </ul>
        </div>
        <p className="text-sm text-muted-foreground">{t('firstRun.nothingLost')}</p>
        <Button
          data-testid="first-run-retry"
          onClick={() => void call(window.dcm.app.restart()).catch(() => undefined)}
        >
          <RotateCcw aria-hidden="true" />
          {t('firstRun.retry')}
        </Button>
      </div>
    </AuthLayout>
  );
}
