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
import type { AppointmentStatus, AppointmentView } from '../../../../shared/appointments';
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

export const timeRange = (a: AppointmentView) =>
  `${clinicTimeKey(Date.parse(a.startsAt))}–${clinicTimeKey(Date.parse(a.endsAt))}`;

export const patientName = (a: AppointmentView, language: Language) =>
  patientNames(a.patient, language).primary;

/** Lists the appointments already at that time; nothing was saved until the user confirms. */
export function OverlapWarning({
  overlaps,
  busy,
  onConfirm,
}: {
  overlaps: AppointmentView[];
  busy: boolean;
  onConfirm(): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-lg border border-warning bg-warning/10 p-4"
      data-testid="overlap-warning"
    >
      <p className="text-sm font-semibold">{t('appointments.overlap.title')}</p>
      <p className="text-sm">{t('appointments.overlap.description')}</p>
      <ul className="divide-y rounded-lg border bg-card text-sm">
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
