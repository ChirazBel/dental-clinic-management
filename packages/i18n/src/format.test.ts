import { describe, expect, it } from 'vitest';
import { clinicDateKey, clinicTimeKey, formatDate, formatDateKey, formatTime } from './format';

// 23:30 UTC on 20 Dec 2026 is 00:30 on 21 Dec in Tunis (UTC+1, no DST).
const lateEvening = Date.UTC(2026, 11, 20, 23, 30);

describe('date formatting', () => {
  it('always uses the clinic timezone', () => {
    expect(clinicDateKey(lateEvening)).toBe('2026-12-21');
    expect(clinicTimeKey(lateEvening)).toBe('00:30');
    expect(formatTime(lateEvening, 'fr')).toBe('00:30');
    expect(formatTime(lateEvening, 'en')).toBe('00:30');
  });

  it('uses Latin digits in Arabic, as is usual in Tunisia', () => {
    expect(formatTime(lateEvening, 'ar')).toMatch(/00:30/);
    expect(formatDate(lateEvening, 'ar', 'short')).toMatch(/21/);
  });

  it('uses day-month order in every language', () => {
    expect(formatDate(lateEvening, 'fr', 'short')).toBe('21/12/2026');
    expect(formatDate(lateEvening, 'en', 'short')).toBe('21/12/2026');
  });

  it('formats a calendar date without shifting the day', () => {
    const options = { weekday: 'long', day: 'numeric', month: 'long' } as const;
    expect(formatDateKey('2026-12-21', 'fr', options)).toBe('lundi 21 décembre');
    expect(formatDateKey('2026-12-21', 'ar', options)).toMatch(/21/);
  });
});
