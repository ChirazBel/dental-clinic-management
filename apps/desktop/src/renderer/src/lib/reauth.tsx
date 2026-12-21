import { ShieldCheck } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/button';
import { Field, FormAlert, Input } from '../components/ui/input';
import { BridgeError, call } from './bridge';
import { errorMessage } from './errors';
import { usePreferences } from './preferences';
import { lockMessage } from '../pages/auth/LoginPage';

/** Runs `action`; if the main process asks for re-authentication, asks for the password and retries once. Resolves to `undefined` if the user cancels. */
type WithReauth = <T>(action: () => Promise<T>) => Promise<T | undefined>;

const ReauthContext = createContext<WithReauth | null>(null);

export function useReauth(): WithReauth {
  const value = useContext(ReauthContext);
  if (!value) throw new Error('useReauth must be used inside <ReauthProvider>');
  return value;
}

export function ReauthProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<((ok: boolean) => void) | null>(null);

  const withReauth = useCallback<WithReauth>(async (action) => {
    try {
      return await action();
    } catch (error) {
      if (!(error instanceof BridgeError) || error.code !== 'reauth_required') throw error;
      const confirmed = await new Promise<boolean>((resolve) => setPending(() => resolve));
      setPending(null);
      if (!confirmed) return undefined;
      return action();
    }
  }, []);

  return (
    <ReauthContext.Provider value={withReauth}>
      {children}
      {pending && <ReauthDialog onClose={pending} />}
    </ReauthContext.Provider>
  );
}

function ReauthDialog({ onClose }: { onClose(ok: boolean): void }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!password) return;
    setBusy(true);
    setError(null);
    try {
      const outcome = await call(window.dcm.session.reauth(password));
      if (outcome.ok) {
        onClose(true);
        return;
      }
      setPassword('');
      setError(lockMessage(t, outcome, preferences.language));
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reauth-title"
        className="w-full max-w-sm rounded-xl border bg-card p-6 shadow-lg"
      >
        <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-5 text-primary" aria-hidden="true" />
            <h2 id="reauth-title" className="text-base font-semibold">
              {t('reauth.title')}
            </h2>
          </div>
          <p className="text-sm text-muted-foreground">{t('reauth.description')}</p>
          <Field label={t('password.label')}>
            {(props) => (
              <Input
                {...props}
                ref={input}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            )}
          </Field>
          {error && <FormAlert>{error}</FormAlert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onClose(false)}>
              {t('actions.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {t('reauth.confirm')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
