import { useCallback, useEffect, useState } from 'react';

export type Loaded<T> =
  { kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; data: T };

/**
 * Loads data from the bridge on mount and on `reload()`. `fetch` must be stable. `replace` shows
 * data that a write returned at once, without the outdated state that a reload leaves meanwhile.
 */
export function useLoader<T>(fetch: () => Promise<T>): [Loaded<T>, () => void, (data: T) => void] {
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
  const replace = useCallback((data: T) => setState({ kind: 'ready', data }), []);
  return [state, reload, replace];
}
