/**
 * Notifications that confirm an action or report a failure that has no better place (T2.12).
 *
 * - Two live regions, present before any message so that screen readers announce what is added:
 *   `role="status"` (polite) for confirmations, `role="alert"` (assertive) for errors.
 * - Confirmations disappear after a few seconds; errors stay until dismissed, so nobody misses
 *   one by looking away.
 * - Positioned with logical properties (`end-*`): bottom-right in French and English, bottom-left
 *   in Arabic.
 * - Messages are translated strings built by the caller: never data from a patient record.
 */
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';

export type ToastTone = 'success' | 'error';

interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
}

export interface ToastApi {
  success(message: string): void;
  error(message: string): void;
}

/** How long a confirmation stays on screen. Errors stay until dismissed. */
export const TOAST_SUCCESS_MS = 5000;
/** At most this many notifications at once; the oldest goes first. */
export const TOAST_LIMIT = 3;

const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
    setItems((list) => list.filter((item) => item.id !== id));
  }, []);

  const push = useCallback(
    (tone: ToastTone, message: string) => {
      const id = next.current++;
      setItems((list) => [...list, { id, tone, message }].slice(-TOAST_LIMIT));
      if (tone === 'success') {
        timers.current.set(
          id,
          setTimeout(() => dismiss(id), TOAST_SUCCESS_MS),
        );
      }
    },
    [dismiss],
  );

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      success: (message) => push('success', message),
      error: (message) => push('error', message),
    }),
    [push],
  );

  const render = (tone: ToastTone) =>
    items
      .filter((item) => item.tone === tone)
      .map((item) => (
        <div
          key={item.id}
          data-testid={`toast-${tone}`}
          className={cn(
            'pointer-events-auto flex w-80 max-w-[calc(100vw-2rem)] items-start gap-3 rounded-lg border bg-card p-3 text-sm shadow-lg',
            tone === 'error' ? 'border-destructive/40' : 'border-success/40',
          )}
        >
          {tone === 'error' ? (
            <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
          ) : (
            <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
          )}
          <p className="min-w-0 flex-1">{item.message}</p>
          <button
            type="button"
            className="shrink-0 rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
            aria-label={t('toast.dismiss')}
            onClick={() => dismiss(item.id)}
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>
      ));

  return (
    <ToastContext.Provider value={api}>
      {children}
      <section
        aria-label={t('toast.region')}
        className="pointer-events-none fixed end-4 bottom-4 z-50 flex flex-col items-end gap-2"
      >
        <div role="alert" aria-live="assertive" className="flex flex-col items-end gap-2">
          {render('error')}
        </div>
        <div role="status" aria-live="polite" className="flex flex-col items-end gap-2">
          {render('success')}
        </div>
      </section>
    </ToastContext.Provider>
  );
}

/** The notification API. Outside a provider (tests of isolated components) it does nothing. */
export function useToast(): ToastApi {
  return useContext(ToastContext) ?? NOOP;
}

const NOOP: ToastApi = { success: () => undefined, error: () => undefined };
