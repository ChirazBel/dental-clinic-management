import type { TFunction } from 'i18next';
import { clinicTimeKey, type Language } from '@dcm/i18n';
import {
  Armchair,
  CalendarClock,
  CheckCheck,
  CircleCheck,
  CircleSlash,
  DoorOpen,
  type LucideIcon,
  UserX,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  AppointmentSaveResult,
  AppointmentStatus,
  AppointmentView,
} from '../../../../shared/appointments';
import type { ClosedNotice } from '../../../../shared/opening';
import { ColourSwatch } from '../../components/appointment-type';
import { ClosureName, Periods } from '../../components/opening';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { patientNames } from '../../lib/patient-display';
import { usePreferences } from '../../lib/preferences';

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

/** Each status has its own icon: colour alone would not be enough. */
export const STATUS_STYLE: Record<
  AppointmentStatus,
  { icon: LucideIcon; tone: Tone; block: string }
> = {
  scheduled: { icon: CalendarClock, tone: 'info', block: 'border-s-primary bg-primary/10' },
  confirmed: { icon: CircleCheck, tone: 'success', block: 'border-s-success bg-success/10' },
  arrived: { icon: DoorOpen, tone: 'warning', block: 'border-s-warning bg-warning/15' },
  in_chair: { icon: Armchair, tone: 'warning', block: 'border-s-warning bg-warning/25' },
  completed: { icon: CheckCheck, tone: 'neutral', block: 'border-s-muted-foreground bg-muted' },
  cancelled: { icon: CircleSlash, tone: 'neutral', block: 'border-s-border bg-card opacity-70' },
  no_show: { icon: UserX, tone: 'danger', block: 'border-s-destructive bg-destructive/10' },
};

export function StatusBadge({ status }: { status: AppointmentStatus }) {
  const { t } = useTranslation();
  const { icon: Icon, tone } = STATUS_STYLE[status];
  return (
    <Badge tone={tone} data-testid="appointment-status" data-status={status}>
      <Icon className="size-3" aria-hidden="true" />
      {t(`appointments.status.${status}`)}
    </Badge>
  );
}

export const typeLabel = (type: NonNullable<AppointmentView['type']>, t: TFunction) =>
  type.name ?? t('appointments.unknownType');

export function TypeName({ type }: { type: NonNullable<AppointmentView['type']> }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-2">
      {type.colour && <ColourSwatch colour={type.colour} />}
      <bdi>{typeLabel(type, t)}</bdi>
    </span>
  );
}

/** Answer to a booking that was not saved. */
export type BookingQuestion = Extract<AppointmentSaveResult, { status: 'confirm' }>;

export const timeRange = (a: AppointmentView) =>
  `${clinicTimeKey(Date.parse(a.startsAt))}–${clinicTimeKey(Date.parse(a.endsAt))}`;

export const patientName = (a: AppointmentView, language: Language) =>
  patientNames(a.patient, language).primary;

/** The clinic is closed at that time: which closure, or the hours of that day. */
function ClosedText({ closed }: { closed: ClosedNotice }) {
  const { t } = useTranslation();
  if (closed.kind === 'closure') {
    return (
      <>
        {t('opening.closedOn')} <ClosureName closure={closed.closure} />
      </>
    );
  }
  if (closed.kind === 'closed_day') return t('opening.closedWeekday');
  return (
    <>
      {t('opening.outsideHours')} <Periods periods={closed.periods} />
    </>
  );
}

/** What is unusual about that time; nothing was saved until the user confirms. */
export function BookingWarning({
  question: { overlaps, closed },
  busy,
  onConfirm,
}: {
  question: BookingQuestion;
  busy: boolean;
  onConfirm(): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-lg border border-warning bg-warning/10 p-4"
      data-testid="booking-warning"
    >
      {closed && (
        <p className="text-sm font-semibold" data-testid="closed-notice">
          <ClosedText closed={closed} />
        </p>
      )}
      {overlaps.length > 0 && (
        <p className="text-sm font-semibold">{t('appointments.overlap.title')}</p>
      )}
      <p className="text-sm">
        {t('appointments.notSavedYet')}
        {overlaps.length > 0 && ` ${t('appointments.overlap.description')}`}
      </p>
      <ul className="divide-y rounded-lg border bg-card text-sm empty:hidden">
        {overlaps.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3">
            <span className="ltr-isolate font-medium">{timeRange(a)}</span>
            <bdi>{patientName(a, preferences.language)}</bdi>
            <bdi className="text-muted-foreground">
              {a.practitioner.displayName ?? t('appointments.unknownPractitioner')}
            </bdi>
          </li>
        ))}
      </ul>
      <div>
        <Button type="button" disabled={busy} onClick={onConfirm}>
          {t('appointments.overlap.confirm')}
        </Button>
      </div>
    </div>
  );
}
