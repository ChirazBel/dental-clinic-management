import { describe, expect, it } from 'vitest';
import { addDays, addMonths, daysBetween, isDateKey, monthWeeks, weekOf } from './dates';

describe('calendar dates', () => {
  it('recognises real dates only', () => {
    expect(['2026-12-25', '2028-02-29'].every(isDateKey)).toBe(true);
    for (const bad of ['2026-02-29', '2026-13-01', '2026-1-1', '', 'today', '2026-12-25T00:00']) {
      expect(isDateKey(bad), bad).toBe(false);
    }
  });

  it('adds days across months and years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(daysBetween('2026-12-30', '2027-01-02')).toBe(3);
    expect(daysBetween('2027-01-02', '2026-12-30')).toBe(-3);
  });

  it('adds months, keeping the day when the month is long enough', () => {
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2027-01-31', -2)).toBe('2026-11-30');
    expect(addMonths('2027-01-31', -13)).toBe('2025-12-31');
  });

  it('starts weeks on Monday', () => {
    const week = weekOf('2026-12-25');
    expect([week[0], week[6]]).toEqual(['2026-12-21', '2026-12-27']);
    expect(weekOf('2026-12-21')).toEqual(week);
    expect(weekOf('2026-12-27')).toEqual(week);
  });

  it('covers a month with complete weeks and no week from outside it', () => {
    const december = monthWeeks('2026-12-25');
    expect(december).toHaveLength(5);
    expect(december[0]![0]).toBe('2026-11-30');
    expect(december[4]![6]).toBe('2027-01-03');
    // February 2027 starts on a Monday and has exactly four weeks; May 2027 needs six.
    expect(monthWeeks('2027-02-10')).toHaveLength(4);
    expect(monthWeeks('2027-05-10')).toHaveLength(6);
  });
});
