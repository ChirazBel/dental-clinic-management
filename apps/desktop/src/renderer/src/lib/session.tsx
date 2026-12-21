import type { Permission } from '@dcm/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { SessionView } from '../../../shared/ipc';
import { call } from './bridge';

interface SessionContextValue {
  view: SessionView;
  /** Re-reads the session from the main process. */
  refresh(): Promise<void>;
  /**
   * Hides controls the user may not use. Display only: the main process enforces every
   * permission again on each call.
   */
  can(permission: Permission): boolean;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside <SessionProvider>');
  return value;
}

export function SessionProvider({
  initial,
  children,
}: {
  initial: SessionView;
  children: ReactNode;
}) {
  const [view, setView] = useState(initial);

  const refresh = useCallback(async () => {
    try {
      setView(await call(window.dcm.session.state()));
    } catch {
      // Keep the last known state; the next change notification retries.
    }
  }, []);

  // The main process notifies this window on login, lock, expiry, disabled account…
  useEffect(() => window.dcm.session.onChanged(() => void refresh()), [refresh]);

  const value = useMemo<SessionContextValue>(
    () => ({
      view,
      refresh,
      can: (permission) =>
        view.status === 'active' &&
        view.user !== null &&
        view.user.permissions.includes(permission),
    }),
    [view, refresh],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export async function loadSessionView(): Promise<SessionView> {
  return call(window.dcm.session.state());
}
