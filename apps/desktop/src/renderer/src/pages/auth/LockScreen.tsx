import { Lock } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { Field, FormAlert, Input } from '../../components/ui/input';
import { call } from '../../lib/bridge';
import { errorMessage } from '../../lib/errors';
import { usePreferences } from '../../lib/preferences';
import { useSession } from '../../lib/session';
import { AuthLayout } from './AuthLayout';
import { lockMessage } from './LoginPage';

/**
 * Shown when the session is locked (inactivity, OS lock screen, sleep). Nothing of the previous
 * screen stays rendered behind it. Only the logged-in user can unlock; anyone else switches user.
 */
export function LockScreen() {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const { view, refresh } = useSession();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const unlock = async (event: FormEvent) => {
    event.preventDefault();
    if (!password) return;
    setBusy(true);
    setError(null);
    try {
      const outcome = await call(window.dcm.session.unlock(password));
      setPassword('');
      if (outcome.ok) await refresh();
      else if (outcome.code === 'not_locked') await refresh();
      else setError(lockMessage(t, outcome, preferences.language));
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  const switchUser = async () => {
    try {
      await call(window.dcm.session.logout());
    } finally {
      await refresh();
    }
  };

  return (
    <AuthLayout
      title={t('lock.title')}
      description={t('lock.description', { name: view.user?.displayName ?? '' })}
      showLanguage={false}
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => void unlock(e)}>
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Lock className="size-4" aria-hidden="true" />
          <span dir="ltr" className="ltr-isolate">
            {view.user?.username}
          </span>
        </div>
        <Field label={t('password.label')}>
          {(props) => (
            <Input
              {...props}
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          )}
        </Field>
        {error && <FormAlert>{error}</FormAlert>}
        <Button type="submit" disabled={busy}>
          {t('lock.unlock')}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => void switchUser()}>
          {t('lock.switchUser')}
        </Button>
      </form>
    </AuthLayout>
  );
}
