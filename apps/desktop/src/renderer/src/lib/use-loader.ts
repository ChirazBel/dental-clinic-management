import { useCallback, useEffect, useState } from 'react';

export type Loaded<T> =
  { kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; data: T };

/** Loads data from the bridge on mount and on `reload()`. `fetch` must be stable. */
export function useLoader<T>(fetch: () => Promise<T>): [Loaded<T>, () => void] {
  const [state, setState] = useState<Loaded<T>>({ kind: 'loading' });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let cancelled = false;
    fetch().then(
      (data) => !cancelled && setState({ kind: 'ready', data }),
      (error: unknown) => !cancelled && setState({ kind: 'error', error }),
    );
    return () => {
      cancelled = true;
    };
  }, [fetch, version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return [state, reload];
}
