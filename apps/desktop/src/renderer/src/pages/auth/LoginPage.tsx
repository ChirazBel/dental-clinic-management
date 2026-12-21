import { formatTime } from '@dcm/i18n';
import type { TFunction } from 'i18next';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { LoginOutcome, PasswordCheckOutcome } from '../../../../shared/ipc';
import { newPasswordReady, NewPasswordFields } from '../../components/PasswordFields';
import { Button } from '../../components/ui/button';
import { Field, FormAlert, Input } from '../../components/ui/input';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { AuthLayout } from './AuthLayout';

export function LoginPage() {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'login' | 'recover'>('login');
  const [notice, setNotice] = useState<string | null>(null);
  if (mode === 'recover') {
    return (
      <AuthLayout title={t('recovery.resetTitle')} description={t('recovery.resetDescription')}>
        <RecoveryResetForm
          onCancel={() => setMode('login')}
          onDone={() => {
            setNotice(t('recovery.resetDone'));
            setMode('login');
          }}
        />
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title={t('login.title')} description={t('login.description')}>
      <LoginForm notice={notice} onForgot={() => setMode('recover')} />
    </AuthLayout>
  );
}

export function lockMessage(
  t: TFunction,
  outcome: Exclude<LoginOutcome | PasswordCheckOutcome, { ok: true }>,
  language: Parameters<typeof formatTime>[1],
): string {
  return outcome.code === 'locked'
    ? t('login.locked', { time: formatTime(new Date(outcome.lockedUntil), language) })
    : t('errors.codes.invalid_credentials');
}

function LoginForm({ notice, onForgot }: { notice: string | null; onForgot(): void }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const { refresh } = useSession();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !password) return;
    setBusy(true);
    setError(null);
    try {
      const outcome = await call(window.dcm.session.login(username, password));
      if (!outcome.ok) {
        setError(lockMessage(t, outcome, preferences.language));
        setPassword('');
        setBusy(false);
        return;
      }
      await refresh();
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
      {notice && (
        <p role="status" className="rounded-lg bg-primary/10 p-3 text-sm text-primary">
          {notice}
        </p>
      )}
      <Field label={t('users.username')}>
        {(props) => (
          <Input
            {...props}
            dir="ltr"
            autoComplete="username"
            spellCheck={false}
            autoFocus
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
        )}
      </Field>
      <Field label={t('password.label')}>
        {(props) => (
          <Input
            {...props}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        )}
      </Field>
      {error && <FormAlert>{error}</FormAlert>}
      <Button type="submit" disabled={busy}>
        {t('login.submit')}
      </Button>
      <p className="text-xs text-muted-foreground">{t('login.forgotHint')}</p>
      <Button type="button" variant="ghost" size="sm" onClick={onForgot}>
        {t('login.forgotAdmin')}
      </Button>
    </form>
  );
}

function RecoveryResetForm({ onCancel, onDone }: { onCancel(): void; onDone(): void }) {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!code.trim() || !username.trim() || !newPasswordReady(password, confirm)) return;
    setBusy(true);
    setError(null);
    try {
      await call(
        window.dcm.recovery.resetAdministrator({
          recoveryCode: code,
          username,
          newPassword: password,
        }),
      );
      onDone();
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
    }
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
      <Field label={t('recovery.codeLabel')} hint={t('recovery.codeHint')}>
        {(props) => (
          <Input
            {...props}
            dir="ltr"
            className="font-mono uppercase"
            autoComplete="off"
            spellCheck={false}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            required
          />
        )}
      </Field>
      <Field label={t('recovery.adminUsername')}>
        {(props) => (
          <Input
            {...props}
            dir="ltr"
            autoComplete="username"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
        )}
      </Field>
      <NewPasswordFields
        password={password}
        confirm={confirm}
        onPassword={setPassword}
        onConfirm={setConfirm}
        showMismatch={submitted}
      />
      {error && <FormAlert>{error}</FormAlert>}
      <div className="flex justify-between gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('actions.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('recovery.resetSubmit')}
        </Button>
      </div>
    </form>
  );
}
