import { clinicDateKey, formatDateKey } from '@dcm/i18n';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PractitionerView } from '../../../../shared/appointments';
import { Button } from '../../components/ui/button';
import { useToast } from '../../components/ui/toast';
import { call } from '../../lib/bridge';
import { timeOfMinutes } from '../../lib/calendar';
import { errorMessage } from '../../lib/errors';
import { cn } from '../../lib/utils';
import { usePreferences } from '../../lib/preferences';
import { BookingWarning, patientName, timeRange, type BookingQuestion } from './display';
import type { AppointmentMove } from './drag';

/**
 * Asks before saving an appointment that was dragged: a slip of the mouse must not change the
 * time that a patient was given. It then asks about an occupied or closed time, as the form does.
 */
export function MoveConfirmation({
  move,
  practitioners,
  onDone,
  onCancel,
}: {
  move: AppointmentMove;
  practitioners: PractitionerView[];
  /** Saved, or refused: the calendar must be loaded again. */
  onDone(): void;
  onCancel(): void;
}) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const toast = useToast();
  const [question, setQuestion] = useState<BookingQuestion | null>(null);
  const [busy, setBusy] = useState(false);
  const title = useId();
  const details = useId();
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => confirm.current?.focus({ preventScroll: true }), []);

  const { appointment: a, kind } = move;
  const unknown = t('appointments.unknownPractitioner');
  const otherDentist = move.practitionerId !== a.practitioner.id;
  const day = (date: string) =>
    formatDateKey(date, preferences.language, { weekday: 'long', day: 'numeric', month: 'long' });
  const moved = kind === 'move';

  const save = async (confirmed: boolean) => {
    setBusy(true);
    try {
      const result = await call(
        window.dcm.appointments.update(
          a.id,
          a.version,
          {
            practitionerId: move.practitionerId,
            date: move.date,
            time: timeOfMinutes(move.start),
            durationMinutes: move.end - move.start,
            typeId: a.type?.id ?? null,
            notes: a.notes ?? '',
          },
          { confirmed },
        ),
      );
      if (result.status === 'saved') {
        toast.success(t('appointments.saved'));
        onDone();
        return;
      }
      setQuestion(result);
    } catch (e) {
      toast.error(errorMessage(t, e));
      onDone();
      return;
    }
    setBusy(false);
  };

  const rows = [
    {
      name: 'from',
      date: clinicDateKey(Date.parse(a.startsAt)),
      time: timeRange(a),
      dentist: a.practitioner.displayName ?? unknown,
    },
    {
      name: 'to',
      date: move.date,
      time: `${timeOfMinutes(move.start)}–${timeOfMinutes(move.end)}`,
      dentist: practitioners.find((p) => p.id === move.practitionerId)?.displayName ?? unknown,
    },
  ];
  return (
    // In the half of the window where the appointment is not, wherever the calendar is scrolled
    // to. Buttons at the start: confirmations of earlier actions appear at the end.
    <div
      role="group"
      aria-labelledby={title}
      data-testid="move-confirmation"
      className={cn(
        'fixed inset-x-4 z-20 mx-auto flex max-h-[60vh] max-w-xl flex-col gap-3 overflow-y-auto rounded-lg border bg-card p-4 shadow-lg',
        move.low ? 'top-20' : 'bottom-12',
      )}
    >
      <p id={title} className="text-sm font-semibold">
        {t(moved ? 'appointments.drag.moveQuestion' : 'appointments.drag.resizeQuestion')}{' '}
        <bdi>{patientName(a, preferences.language)}</bdi>
      </p>
      <div id={details} className="flex flex-col gap-2 text-sm">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          {rows.map((row) => (
            <div key={row.name} className="contents">
              <dt className="text-muted-foreground">{t(`appointments.drag.${row.name}`)}</dt>
              <dd>
                {day(row.date)} <span className="ltr-isolate font-medium">{row.time}</span>
                {otherDentist && (
                  <>
                    {' · '}
                    <bdi>{row.dentist}</bdi>
                  </>
                )}
              </dd>
            </div>
          ))}
        </dl>
        {moved && a.status === 'confirmed' && (
          <p className="text-muted-foreground">{t('appointments.moveResetsConfirmation')}</p>
        )}
      </div>
      {question && (
        <BookingWarning question={question} busy={busy} onConfirm={() => void save(true)} />
      )}
      <div className="flex gap-2">
        {!question && (
          <Button
            ref={confirm}
            type="button"
            disabled={busy}
            aria-describedby={details}
            onClick={() => void save(false)}
          >
            {t(`appointments.drag.${kind}`)}
          </Button>
        )}
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          {t('actions.cancel')}
        </Button>
      </div>
    </div>
  );
}
