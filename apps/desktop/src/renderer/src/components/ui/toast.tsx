/**
 * Notifications that confirm an action or report a failure that has no better place (T2.12).
 *
 * - Two live regions, present before any message so that screen readers announce what is added:
 *   `role="status"` (polite) for confirmations, `role="alert"` (assertive) for errors.
 * - Confirmations disappear after a few seconds; errors stay until dismissed, so nobody misses
 *   one by looking away. A new notification never pushes an error out (review finding L2): only
 *   confirmations are limited, and an error already shown is not repeated.
 * - A confirmation never blocks what it covers: clicks go through it, except on its close button.
 *   It used to hide a form's Save button for as long as the pointer waited there.
 * - The countdown pauses while the pointer is over an error or a close button, or focus is inside
 *   the notifications (WCAG 2.2.1), and resumes with the time that was left.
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
/** At most this many confirmations at once; the oldest goes first. Errors are never dropped. */
export const TOAST_LIMIT = 3;

interface Countdown {
  timer: ReturnType<typeof setTimeout> | null;
  /** Time left when paused; the deadline while running. */
  remaining: number;
  deadline: number;
}

const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const timers = useRef(new Map<number, Countdown>());
  const paused = useRef(false);

  const dismiss = useCallback((id: number) => {
    const countdown = timers.current.get(id);
    if (countdown?.timer) clearTimeout(countdown.timer);
    timers.current.delete(id);
    setItems((list) => list.filter((item) => item.id !== id));
  }, []);

  const start = useCallback(
    (id: number, ms: number) => {
      timers.current.set(id, {
        timer: paused.current ? null : setTimeout(() => dismiss(id), ms),
        remaining: ms,
        deadline: Date.now() + ms,
      });
    },
    [dismiss],
  );

  const push = useCallback(
    (tone: ToastTone, message: string) => {
      const id = next.current++;
      setItems((list) => {
        if (tone === 'error') {
          // Shown already and not dismissed: no second copy to dismiss.
          if (list.some((item) => item.tone === 'error' && item.message === message)) return list;
          return [...list, { id, tone, message }];
        }
        const successes = list.filter((item) => item.tone === 'success');
        const dropped = new Set(
          successes.slice(0, Math.max(0, successes.length + 1 - TOAST_LIMIT)).map((i) => i.id),
        );
        for (const old of dropped) {
          const countdown = timers.current.get(old);
          if (countdown?.timer) clearTimeout(countdown.timer);
          timers.current.delete(old);
        }
        return [...list.filter((item) => !dropped.has(item.id)), { id, tone, message }];
      });
      if (tone === 'success') start(id, TOAST_SUCCESS_MS);
    },
    [start],
  );

  const pause = useCallback(() => {
    if (paused.current) return;
    paused.current = true;
    const now = Date.now();
    for (const [id, countdown] of timers.current) {
      if (countdown.timer) clearTimeout(countdown.timer);
      const remaining = Math.max(0, countdown.deadline - now);
      timers.current.set(id, { timer: null, remaining, deadline: countdown.deadline });
    }
  }, []);

  const resume = useCallback(() => {
    if (!paused.current) return;
    paused.current = false;
    const now = Date.now();
    for (const [id, { remaining }] of timers.current) {
      timers.current.set(id, {
        timer: setTimeout(() => dismiss(id), remaining),
        remaining,
        deadline: now + remaining,
      });
    }
  }, [dismiss]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const countdown of pending.values()) {
        if (countdown.timer) clearTimeout(countdown.timer);
      }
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
            'flex w-80 max-w-[calc(100vw-2rem)] items-start gap-3 rounded-lg border bg-card p-3 text-sm shadow-lg',
            tone === 'error' ? 'pointer-events-auto border-destructive/40' : 'border-success/40',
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
            className="pointer-events-auto shrink-0 rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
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
        onMouseEnter={pause}
        onMouseLeave={resume}
        onFocus={pause}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) resume();
        }}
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
