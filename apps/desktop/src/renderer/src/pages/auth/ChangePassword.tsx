import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { newPasswordReady, NewPasswordFields } from '../../components/PasswordFields';
import { Button } from '../../components/ui/button';
import { Field, FormAlert, Input } from '../../components/ui/input';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { useSession } from '../../lib/session';
import { AuthLayout } from './AuthLayout';

export function ChangePasswordForm({ onDone }: { onDone(): void | Promise<void> }) {
  const { t } = useTranslation();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!current || !newPasswordReady(password, confirm)) return;
    setBusy(true);
    setError(null);
    try {
      await call(window.dcm.session.changePassword(current, password));
      setCurrent('');
      setPassword('');
      setConfirm('');
      setSubmitted(false);
      await onDone();
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
      <Field label={t('password.current')}>
        {(props) => (
          <Input
            {...props}
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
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
      <Button type="submit" disabled={busy}>
        {t('password.change')}
      </Button>
    </form>
  );
}

/** Forced after an administrator set a temporary password. */
export function ForcedPasswordChangePage() {
  const { t } = useTranslation();
  const { refresh } = useSession();
  const logout = async () => {
    try {
      await call(window.dcm.session.logout());
    } finally {
      await refresh();
    }
  };
  return (
    <AuthLayout title={t('password.mustChangeTitle')} description={t('password.mustChangeBody')}>
      <div className="flex flex-col gap-3">
        <ChangePasswordForm onDone={refresh} />
        <Button variant="ghost" size="sm" onClick={() => void logout()}>
          {t('session.logout')}
        </Button>
      </div>
    </AuthLayout>
  );
}
