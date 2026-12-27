import { describe, expect, it } from 'vitest';
import type { AppointmentView } from '../../../shared/appointments';
import {
  closedSpans,
  movedSpan,
  normalizeTime,
  placeAppointments,
  resizedSpan,
  stepDate,
  visibleDays,
  visibleHours,
} from './calendar';

/** Clinic time on 21 December 2026 (UTC+1). */
function at(id: string, from: string, minutes: number): AppointmentView {
  const start = Date.parse(`2026-12-21T${from}:00+01:00`);
  return {
    id,
    patient: {
      id: 'p',
      fileNumber: 'A-00001',
      lastName: 'Exemple',
      firstName: 'Test',
      lastNameAr: null,
      firstNameAr: null,
      birthDate: null,
      phonePrimary: null,
    },
    practitioner: { id: 'd', displayName: 'Dr Test' },
    type: null,
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(start + minutes * 60_000).toISOString(),
    status: 'scheduled',
    cancelReason: null,
    notes: null,
    version: 1,
  };
}
const lanes = (list: AppointmentView[]) =>
  placeAppointments(list).map((p) => `${p.appointment.id}:${p.lane}/${p.lanes}`);

describe('calendar layout', () => {
  it('shares the width between overlapping appointments only', () => {
    expect(
      lanes([
        at('a', '09:00', 60),
        at('b', '09:30', 60),
        at('c', '10:00', 30),
        at('d', '11:00', 30),
      ]),
    ).toEqual(['a:0/2', 'b:1/2', 'c:0/2', 'd:0/1']);
  });

  it('never draws a very short appointment under the next one', () => {
    expect(lanes([at('a', '09:00', 5), at('b', '09:10', 30)])).toEqual(['a:0/2', 'b:1/2']);
    expect(lanes([at('a', '09:00', 20), at('b', '09:20', 30)])).toEqual(['a:0/1', 'b:0/1']);
  });

  it('extends the hours so that no appointment is left out', () => {
    expect(visibleHours([])).toEqual({ first: 8, last: 18 });
    const placed = placeAppointments([at('a', '06:45', 30), at('b', '23:50', 5)]);
    expect(visibleHours(placed)).toEqual({ first: 6, last: 24 });
  });

  it('draws every opening hour, and marks what is closed between them', () => {
    const day = {
      closure: null,
      periods: [
        { from: '07:30', to: '13:00' },
        { from: '15:00', to: '19:30' },
      ],
    };
    expect(visibleHours([], [day])).toEqual({ first: 7, last: 20 });
    expect(closedSpans(day, 7 * 60, 20 * 60)).toEqual([
      { start: 420, end: 450 },
      { start: 780, end: 900 },
      { start: 1170, end: 1200 },
    ]);
    expect(closedSpans({ ...day, periods: [] }, 480, 1080)).toEqual([{ start: 480, end: 1080 }]);
    expect(closedSpans({ ...day, periods: null }, 480, 1080)).toEqual([]);
  });

  it('knows the days of each view and how to page', () => {
    expect(visibleDays('day', '2026-12-25')).toEqual(['2026-12-25']);
    expect(visibleDays('week', '2026-12-25')).toHaveLength(7);
    expect(visibleDays('month', '2026-12-25')).toHaveLength(35);
    expect(stepDate('day', '2026-12-31', 1)).toBe('2027-01-01');
    expect(stepDate('week', '2026-12-25', -1)).toBe('2026-12-18');
    expect(stepDate('month', '2026-12-31', 1)).toBe('2027-01-31');
  });
});

describe('time as typed', () => {
  it.each([
    ['9:30', '09:30'],
    ['9h30', '09:30'],
    ['930', '09:30'],
    ['14', '14:00'],
    ['8h', '08:00'],
    [' 14 : 05 ', '14:05'],
    ['٩:٣٠', '09:30'],
    ['1430', '14:30'],
  ])('reads %s as %s', (typed, time) => expect(normalizeTime(typed)).toBe(time));

  it.each(['', '9:3', 'midi', '14:000'])('leaves %j for the validation to refuse', (typed) =>
    expect(normalizeTime(typed)).toBe(typed),
  );
});

describe('dragging', () => {
  const hours = { start: 8 * 60, end: 18 * 60 };
  const span = (start: number, end: number) => ({ start, end });

  it('moves by quarters of an hour and keeps the duration', () => {
    expect(movedSpan(span(600, 640), 22, hours)).toEqual(span(615, 655));
    expect(movedSpan(span(600, 640), -23, hours)).toEqual(span(570, 610));
    // From an odd time to a round one, but not when only the day changes.
    expect(movedSpan(span(610, 640), 14, hours)).toEqual(span(630, 660));
    expect(movedSpan(span(610, 640), 7, hours)).toEqual(span(610, 640));
  });

  it('stays within the hours drawn, and ends on the same day', () => {
    expect(movedSpan(span(600, 660), -500, hours)).toEqual(span(480, 540));
    expect(movedSpan(span(600, 660), 900, hours)).toEqual(span(1020, 1080));
    expect(movedSpan(span(1300, 1360), 900, span(480, 1440)).end).toBe(1439);
  });

  it('changes the duration to one the form accepts, whatever the start is', () => {
    expect(resizedSpan(span(607, 637), 20)).toEqual(span(607, 652));
    expect(resizedSpan(span(600, 630), 3)).toEqual(span(600, 630));
    expect(resizedSpan(span(600, 630), -200)).toEqual(span(600, 615));
    expect(resizedSpan(span(600, 630), 2000)).toEqual(span(600, 1080)); // eight hours
    const late = resizedSpan(span(1402, 1417), 500);
    expect(late.end).toBeLessThan(1440);
    expect((late.end - late.start) % 5).toBe(0);
  });
});
