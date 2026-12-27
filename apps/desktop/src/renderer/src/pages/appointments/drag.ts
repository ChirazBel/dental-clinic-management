import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import type { AppointmentView } from '../../../../shared/appointments';
import { movedSpan, resizedSpan, type DaySpan } from '../../lib/calendar';
import type { Column } from './Calendar';

/** Where an appointment was dropped. Nothing is saved before the user confirms it. */
export interface AppointmentMove extends DaySpan {
  kind: 'move' | 'resize';
  appointment: AppointmentView;
  /** Column of the calendar, to draw it there. */
  columnKey: string;
  date: string;
  practitionerId: string;
  /** Dropped in the lower half of the window: the question must not cover it. */
  low: boolean;
}

/** A click that trembles is not a drag. */
const THRESHOLD_PX = 5;

/**
 * Moves appointments, and changes their duration, with the mouse or a pen (FR-APT-2). Not with a
 * finger, which scrolls the calendar; the form does the same, with the keyboard too.
 */
export function useAppointmentDrag({
  columns,
  hours,
  today,
  onMove,
}: {
  columns: Column[];
  /** The hours drawn. */
  hours: DaySpan;
  today: string;
  onMove: ((move: AppointmentMove) => void) | null;
}) {
  const [move, setMove] = useState<AppointmentMove | null>(null);
  const elements = useRef(new Map<string, HTMLElement>());
  const stop = useRef<(() => void) | null>(null);
  const dropped = useRef(false);
  // Leaving the page in the middle of a drag.
  useEffect(() => () => stop.current?.(), []);

  const columnRef = (key: string) => (element: HTMLElement | null) => {
    if (element) elements.current.set(key, element);
    else elements.current.delete(key);
  };

  const minutesAt = (key: string, y: number) => {
    const box = elements.current.get(key)?.getBoundingClientRect();
    if (!box || box.height === 0) return 0;
    return hours.start + ((y - box.top) / box.height) * (hours.end - hours.start);
  };

  const grab = (
    event: PointerEvent,
    kind: AppointmentMove['kind'],
    { appointment, start, end }: DaySpan & { appointment: AppointmentView },
    origin: Column,
  ) => {
    if (!onMove || event.button !== 0 || event.pointerType === 'touch') return;
    stop.current?.();
    const { clientX, clientY, pointerId } = event;
    // From here on, so that scrolling during the drag changes nothing.
    const grabbedAt = minutesAt(origin.key, clientY);
    let started = false;
    let current: AppointmentMove | null = null;

    const target = (x: number, y: number): AppointmentMove | null => {
      const column =
        kind === 'resize'
          ? origin
          : columns.find((c) => {
              const box = elements.current.get(c.key)?.getBoundingClientRect();
              return box && x >= box.left && x < box.right;
            });
      // No appointment can be moved to an earlier day.
      if (!column || (kind === 'move' && column.date < today)) return null;
      const delta = minutesAt(origin.key, y) - grabbedAt;
      return {
        kind,
        appointment,
        columnKey: column.key,
        date: column.date,
        practitionerId: column.practitionerId ?? appointment.practitioner.id,
        low: y > window.innerHeight / 2,
        ...(kind === 'resize'
          ? resizedSpan({ start, end }, delta)
          : movedSpan({ start, end }, delta, hours)),
      };
    };

    const listeners = new AbortController();
    const finish = () => {
      listeners.abort();
      stop.current = null;
      setMove(null);
    };
    stop.current = finish;
    const listen = <K extends keyof WindowEventMap>(
      type: K,
      listener: (event: WindowEventMap[K]) => void,
    ) => window.addEventListener(type, listener, { signal: listeners.signal, capture: true });

    listen('pointermove', (e) => {
      if (e.pointerId !== pointerId) return;
      started ||= Math.hypot(e.clientX - clientX, e.clientY - clientY) >= THRESHOLD_PX;
      if (!started) return;
      current = target(e.clientX, e.clientY);
      setMove(current);
    });
    listen('pointerup', (e) => {
      if (e.pointerId !== pointerId) return;
      finish();
      if (!started) return;
      // The click that follows would open the appointment. It comes before the next task.
      dropped.current = true;
      setTimeout(() => (dropped.current = false));
      const changed =
        current &&
        (current.columnKey !== origin.key || current.start !== start || current.end !== end);
      if (current && changed) onMove(current);
    });
    listen('pointercancel', finish);
    listen('blur', finish);
    listen('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      finish();
    });
  };

  const onClickCapture = useCallback((event: MouseEvent) => {
    if (!dropped.current) return;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  return { move, columnRef, grab, onClickCapture };
}
