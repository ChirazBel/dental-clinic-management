import { AlertTriangle, KeyRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { IssuedRecoveryCode } from '../../../shared/ipc';
import { BridgeError, call } from '../lib/bridge';
import { errorMessage } from '../lib/errors';
import { Button } from './ui/button';
import { Checkbox, Field, FormAlert, Input } from './ui/input';

type Phase =
  | { kind: 'intro' }
  | { kind: 'show'; issued: IssuedRecoveryCode }
  | { kind: 'confirm'; issued: IssuedRecoveryCode };

/**
 * Generates the recovery code, shows it once, explains its custody, and checks that the
 * administrator wrote it down by asking for two of its groups.
 *
 * `issue` may throw BridgeError('reauth_required'); the caller handles re-authentication.
 */
export function RecoveryCodePanel({
  issue,
  onAcknowledged,
  rotation = false,
}: {
  /** Resolves to undefined when the user cancelled (e.g. the password prompt). */
  issue(): Promise<IssuedRecoveryCode | undefined>;
  onAcknowledged(): void | Promise<void>;
  rotation?: boolean;
}) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<Phase>({ kind: 'intro' });
  const [stored, setStored] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [groups, setGroups] = useState<[string, string]>(['', '']);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const generate = async () => {
    setBusy(true);
    setError(null);
    try {
      const issued = await issue();
      if (!issued) return;
      setStored(false);
      setUnderstood(false);
      setGroups(['', '']);
      setPhase({ kind: 'show', issued });
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    if (phase.kind !== 'confirm') return;
    setBusy(true);
    setError(null);
    try {
      await call(window.dcm.recovery.acknowledge(phase.issued.keyId, groups));
      await onAcknowledged();
    } catch (e) {
      if (e instanceof BridgeError && e.code === 'nothing_to_confirm') {
        // The application was restarted since the code was shown: a new code is needed.
        setPhase({ kind: 'intro' });
      }
      setError(errorMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  if (phase.kind === 'intro') {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex gap-3 rounded-lg bg-muted p-4 text-sm">
          <KeyRound className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
          <div className="flex flex-col gap-2">
            <p>{t('recovery.explain')}</p>
            <p>{t('recovery.custody')}</p>
            {rotation && <p>{t('recovery.rotationNote')}</p>}
          </div>
        </div>
        {error && <FormAlert>{error}</FormAlert>}
        <Button onClick={() => void generate()} disabled={busy}>
          {t(rotation ? 'recovery.generateNew' : 'recovery.generate')}
        </Button>
      </div>
    );
  }

  const code = phase.issued.code;
  if (phase.kind === 'show') {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm">{t('recovery.writeDown')}</p>
        <p
          className="ltr-isolate rounded-lg border-2 border-dashed border-primary/40 bg-card p-4 text-center font-mono text-xl font-semibold tracking-widest select-all"
          dir="ltr"
          data-testid="recovery-code"
        >
          {code}
        </p>
        <div
          role="note"
          className="flex gap-3 rounded-lg bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200"
        >
          <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          <div className="flex flex-col gap-2">
            <p className="font-medium">{t('recovery.warningTitle')}</p>
            <p>{t('recovery.warningLoss')}</p>
            <p>{t('recovery.warningShownOnce')}</p>
          </div>
        </div>
        <Checkbox
          label={t('recovery.ackStored')}
          checked={stored}
          onChange={(e) => setStored(e.target.checked)}
        />
        <Checkbox
          label={t('recovery.ackUnrecoverable')}
          checked={understood}
          onChange={(e) => setUnderstood(e.target.checked)}
        />
        <Button
          disabled={!stored || !understood}
          onClick={() => setPhase({ kind: 'confirm', issued: phase.issued })}
        >
          {t('actions.continue')}
        </Button>
      </div>
    );
  }

  const [g1, g2] = phase.issued.confirmGroups;
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => void confirm(e)}>
      <p className="text-sm">{t('recovery.confirmIntro')}</p>
      <div className="grid grid-cols-2 gap-4">
        {[g1, g2].map((group, i) => (
          <Field key={group} label={t('recovery.groupLabel', { n: group })}>
            {(props) => (
              <Input
                {...props}
                dir="ltr"
                className="font-mono uppercase"
                autoComplete="off"
                spellCheck={false}
                maxLength={20}
                value={groups[i]}
                onChange={(e) =>
                  setGroups((g) => (i === 0 ? [e.target.value, g[1]] : [g[0], e.target.value]))
                }
                required
              />
            )}
          </Field>
        ))}
      </div>
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => setPhase({ kind: 'show', issued: phase.issued })}
        >
          {t('recovery.showAgain')}
        </Button>
        <Button type="submit" disabled={busy || !groups[0] || !groups[1]}>
          {t('recovery.confirm')}
        </Button>
      </div>
    </form>
  );
}
