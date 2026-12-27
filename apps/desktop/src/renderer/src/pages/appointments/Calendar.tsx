import { clinicDateKey, formatDateKey, type Language } from '@dcm/i18n';
import type { CSSProperties, PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  isEditable,
  type AppointmentView,
  type PractitionerView,
} from '../../../../shared/appointments';
import { dayOpening, type DayOpening, type OpeningView } from '../../../../shared/opening';
import { TYPE_COLOUR_CLASS } from '../../components/appointment-type';
import { ClosureName, Periods } from '../../components/opening';
import {
  closedSpans,
  groupByDay,
  MIN_DRAWN_MINUTES,
  placeAppointments,
  timeOfMinutes,
  visibleHours,
} from '../../lib/calendar';
import { usePreferences } from '../../lib/preferences';
import { useNow } from '../../lib/use-now';
import { cn } from '../../lib/utils';
import { patientName, STATUS_STYLE, timeRange, typeLabel } from './display';
import { useAppointmentDrag, type AppointmentMove } from './drag';

export interface Slot {
  date: string;
  time: string;
  practitionerId: string | null;
}

const FOCUS = 'outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50';

function AppointmentLink({
  appointment: a,
  className,
  style,
  compact = false,
  onGrab,
}: {
  appointment: AppointmentView;
  className?: string;
  style?: CSSProperties;
  compact?: boolean;
  /** The mouse was pressed on the appointment, or on its lower edge. */
  onGrab?: ((event: PointerEvent, kind: AppointmentMove['kind']) => void) | null;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const { icon: Icon, block } = STATUS_STYLE[a.status];
  const name = patientName(a, preferences.language);
  const practitioner = a.practitioner.displayName ?? t('appointments.unknownPractitioner');
  const type = a.type && typeLabel(a.type, t);
  const label = [
    timeRange(a),
    name,
    ...(type ? [type] : []),
    practitioner,
    t(`appointments.status.${a.status}`),
  ].join(', ');
  return (
    <Link
      to={`/appointments/${a.id}`}
      aria-label={label}
      title={label}
      data-status={a.status}
      style={style}
      draggable={false}
      {...(onGrab && { onPointerDown: (e: PointerEvent) => onGrab(e, 'move') })}
      className={cn(
        'group relative block overflow-hidden rounded border border-s-4 px-1.5 text-xs leading-4 hover:brightness-95',
        FOCUS,
        block,
        a.type?.colour && 'pe-2.5',
        a.status === 'cancelled' && 'line-through',
        className,
      )}
    >
      <span className="flex items-center gap-1">
        <Icon className="size-3 shrink-0" aria-hidden="true" />
        <span className="ltr-isolate shrink-0 tabular-nums">{timeRange(a).slice(0, 5)}</span>
        <bdi className="truncate font-medium">{name}</bdi>
      </span>
      {!compact && (
        <span className="block truncate text-muted-foreground">
          {type && (
            <>
              <bdi className="text-foreground">{type}</bdi>
              {' · '}
            </>
          )}
          <bdi>{practitioner}</bdi>
        </span>
      )}
      {/* The start edge and the background show the status; the end edge, the type. */}
      {a.type?.colour && (
        <span
          aria-hidden="true"
          data-type-colour={a.type.colour}
          className={cn('absolute inset-y-0 end-0 w-1.5', TYPE_COLOUR_CLASS[a.type.colour])}
        />
      )}
      {onGrab && (
        <span
          aria-hidden="true"
          data-resize
          className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize group-hover:bg-foreground/20"
          onPointerDown={(e) => {
            e.stopPropagation();
            onGrab(e, 'resize');
          }}
        />
      )}
    </Link>
  );
}

export interface Column {
  key: string;
  label: string;
  date: string;
  practitionerId: string | null;
  appointments: AppointmentView[];
}

/** One column per dentist on a day, or per day of a week. */
export function calendarColumns(
  days: string[],
  appointments: AppointmentView[],
  practitioners: PractitionerView[],
  practitionerId: string | null,
  language: Language,
  unknownPractitioner: string,
): Column[] {
  const [day] = days;
  if (days.length === 1 && day && practitionerId === null) {
    // Also the dentists who are no longer offered but still have appointments that day.
    const all = new Map(practitioners.map((p) => [p.id, p.displayName]));
    for (const { practitioner: p } of appointments) {
      if (!all.has(p.id)) all.set(p.id, p.displayName ?? unknownPractitioner);
    }
    return [...all].map(([id, label]) => ({
      key: id,
      label,
      date: day,
      practitionerId: id,
      appointments: appointments.filter((a) => a.practitioner.id === id),
    }));
  }
  const byDay = groupByDay(appointments);
  return days.map((date) => ({
    key: date,
    label: formatDateKey(date, language, { weekday: 'short', day: 'numeric', month: 'short' }),
    date,
    practitionerId,
    appointments: byDay.get(date) ?? [],
  }));
}

const HOUR_REM = 4;
const SLOT_MINUTES = 30;
const rem = (minutes: number) => `${(minutes / 60) * HOUR_REM}rem`;

/** Under the name of a day: the closure, or that the clinic is closed on that weekday. */
function ClosedLabel({ day: { periods, closure } }: { day: DayOpening }) {
  const { t } = useTranslation();
  if (periods?.length !== 0) return null;
  return (
    <span className="block max-w-full truncate text-[0.6875rem] leading-4 font-normal text-muted-foreground">
      {closure ? <ClosureName closure={closure} /> : t('opening.closed')}
    </span>
  );
}

/** Day and week views: appointments drawn on a time scale. */
export function TimeGrid({
  columns,
  opening,
  onSlot,
  proposed = null,
  onMove = null,
}: {
  columns: Column[];
  opening: OpeningView;
  onSlot: ((slot: Slot) => void) | null;
  /** A move that waits for the user's answer. */
  proposed?: AppointmentMove | null;
  /** An appointment was dropped somewhere else. Null: appointments cannot be dragged. */
  onMove?: ((move: AppointmentMove) => void) | null;
}) {
  const { t } = useTranslation();
  const today = clinicDateKey(useNow());
  const placed = columns.map((c) => placeAppointments(c.appointments));
  const openings = columns.map((c) => dayOpening(opening, c.date));
  const { first, last } = visibleHours(placed.flat(), openings);
  const hours = Array.from({ length: last - first }, (_, i) => first + i);
  const height = { height: rem((last - first) * 60) };
  const drag = useAppointmentDrag({
    columns,
    hours: { start: first * 60, end: last * 60 },
    today,
    onMove,
  });
  const move = drag.move ?? proposed;
  return (
    <div
      className={cn(
        'overflow-x-auto rounded-lg border bg-card',
        drag.move && 'cursor-grabbing select-none',
      )}
      data-testid="time-grid"
      onClickCapture={drag.onClickCapture}
    >
      <div
        className="grid min-w-max"
        style={{ gridTemplateColumns: `3.5rem repeat(${columns.length}, minmax(7rem, 1fr))` }}
      >
        <div aria-hidden="true">
          <div className="h-10 border-b" />
          <div className="relative" style={height}>
            {hours.map((hour) => (
              <span
                key={hour}
                className="absolute end-2 text-xs text-muted-foreground tabular-nums"
                style={{ top: rem((hour - first) * 60) }}
              >
                {timeOfMinutes(hour * 60)}
              </span>
            ))}
          </div>
        </div>
        {columns.map((column, index) => (
          <section key={column.key} aria-label={column.label} className="min-w-0 border-s">
            <h3
              className={cn(
                'flex h-10 flex-col items-center justify-center border-b px-1 text-center text-xs font-medium',
                column.date === today && 'bg-primary/10 text-primary',
              )}
              {...(column.date === today ? { 'aria-current': 'date' as const } : {})}
            >
              <bdi className="max-w-full truncate">{column.label}</bdi>
              <ClosedLabel day={openings[index]!} />
            </h3>
            {openings[index]!.periods && openings[index]!.periods.length > 0 && (
              <p className="sr-only">
                {t('opening.openFrom')} <Periods periods={openings[index]!.periods} />
              </p>
            )}
            <div className="relative" style={height} ref={drag.columnRef(column.key)}>
              {closedSpans(openings[index]!, first * 60, last * 60).map(({ start, end }) => (
                <div
                  key={start}
                  aria-hidden="true"
                  data-closed
                  className="absolute inset-x-0 bg-muted"
                  style={{ top: rem(start - first * 60), height: rem(end - start) }}
                />
              ))}
              {hours.flatMap((hour) =>
                [0, SLOT_MINUTES].map((minute) => {
                  const minutes = hour * 60 + minute;
                  const className = cn(
                    'absolute inset-x-0 border-b',
                    minute === 0 && 'border-dashed',
                  );
                  const style = { top: rem(minutes - first * 60), height: rem(SLOT_MINUTES) };
                  if (!onSlot || column.date < today) {
                    return <div key={minutes} className={className} style={style} />;
                  }
                  const time = timeOfMinutes(minutes);
                  // A shortcut for the mouse. With the keyboard, "New appointment" does the same
                  // without passing through every half hour of the week.
                  return (
                    <button
                      key={minutes}
                      type="button"
                      tabIndex={-1}
                      aria-label={t('appointments.newAt', { day: column.label, time })}
                      className={cn(className, 'hover:bg-accent', FOCUS)}
                      style={style}
                      onClick={() =>
                        onSlot({ date: column.date, time, practitionerId: column.practitionerId })
                      }
                    />
                  );
                }),
              )}
              <ul>
                {placed[index]!.map(({ appointment, start, end, lane, lanes }) => (
                  <li key={appointment.id}>
                    <AppointmentLink
                      appointment={appointment}
                      compact={end - start < 30}
                      onGrab={
                        onMove && isEditable(appointment.status)
                          ? (e, kind) => drag.grab(e, kind, { appointment, start, end }, column)
                          : null
                      }
                      className={cn(
                        'absolute',
                        move?.appointment.id === appointment.id && 'opacity-40',
                      )}
                      style={{
                        top: rem(start - first * 60),
                        height: rem(Math.max(end - start, MIN_DRAWN_MINUTES)),
                        insetInlineStart: `${(lane / lanes) * 100}%`,
                        width: `${100 / lanes}%`,
                      }}
                    />
                  </li>
                ))}
              </ul>
              {move && move.columnKey === column.key && (
                <div
                  aria-hidden="true"
                  data-testid="move-preview"
                  className="pointer-events-none absolute inset-x-0 z-10 rounded border-2 border-dashed border-primary bg-primary/15 px-1.5 text-xs font-semibold text-primary"
                  style={{
                    top: rem(move.start - first * 60),
                    height: rem(Math.max(move.end - move.start, MIN_DRAWN_MINUTES)),
                  }}
                >
                  <span className="ltr-isolate tabular-nums">
                    {timeOfMinutes(move.start)}–{timeOfMinutes(move.end)}
                  </span>
                </div>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

const MONTH_CELL_ITEMS = 3;

export function MonthGrid({
  days,
  month,
  appointments,
  opening,
  onDay,
}: {
  /** Complete weeks. */
  days: string[];
  /** `YYYY-MM`: days outside it are dimmed. */
  month: string;
  appointments: AppointmentView[];
  opening: OpeningView;
  onDay(date: string): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const language = preferences.language;
  const today = clinicDateKey(useNow());
  const byDay = groupByDay(appointments);
  const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      <table className="w-full min-w-[44rem] table-fixed" data-testid="month-grid">
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            {days.slice(0, 7).map((day) => (
              <th key={day} scope="col" className="px-1 py-2 font-medium">
                {formatDateKey(day, language, { weekday: 'short' })}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {weeks.map((week) => (
            <tr key={week[0]} className="divide-x">
              {week.map((day) => {
                const items = byDay.get(day) ?? [];
                const open = dayOpening(opening, day);
                const hidden = items.length - MONTH_CELL_ITEMS;
                return (
                  <td
                    key={day}
                    className={cn(
                      'h-28 p-1 align-top',
                      !day.startsWith(month) && 'bg-muted/40',
                      open.periods?.length === 0 && 'bg-muted',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onDay(day)}
                      {...(day === today ? { 'aria-current': 'date' as const } : {})}
                      aria-label={`${formatDateKey(day, language, {
                        weekday: 'long',
                        day: 'numeric',
                        month: 'long',
                      })}, ${t('appointments.count', { count: items.length })}`}
                      className={cn(
                        'mb-1 rounded px-1.5 text-xs font-medium hover:bg-accent',
                        FOCUS,
                        day === today && 'bg-primary text-primary-foreground hover:bg-primary/90',
                        !day.startsWith(month) && 'text-muted-foreground',
                      )}
                    >
                      {Number(day.slice(8))}
                    </button>
                    <ClosedLabel day={open} />
                    <ul className="flex flex-col gap-0.5">
                      {items.slice(0, MONTH_CELL_ITEMS).map((a) => (
                        <li key={a.id}>
                          <AppointmentLink appointment={a} compact />
                        </li>
                      ))}
                    </ul>
                    {hidden > 0 && (
                      <button
                        type="button"
                        onClick={() => onDay(day)}
                        className={cn(
                          'mt-0.5 rounded px-1 text-xs text-primary hover:underline',
                          FOCUS,
                        )}
                      >
                        {t('appointments.moreThatDay', { count: hidden })}
                      </button>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
