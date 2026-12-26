import { describe, expect, it } from 'vitest';
import { HOLIDAYS, tunisianHolidays } from './holidays';

const lunar = (year: number) =>
  tunisianHolidays(year)
    .filter((h) => h.estimated)
    .map((h) => [h.holiday, h.from, h.to]);

describe('Tunisian public holidays', () => {
  it('estimates the religious ones as in the calendars published for 2026 and 2027', () => {
    expect(lunar(2026)).toEqual([
      ['eid_fitr', '2026-03-20', '2026-03-22'],
      ['eid_adha', '2026-05-27', '2026-05-28'],
      ['hijri_new_year', '2026-06-16', '2026-06-16'],
      ['mouled', '2026-08-25', '2026-08-25'],
    ]);
    expect(lunar(2027)).toEqual([
      ['eid_fitr', '2027-03-09', '2027-03-11'],
      ['eid_adha', '2027-05-16', '2027-05-17'],
      ['hijri_new_year', '2027-06-06', '2027-06-06'],
      ['mouled', '2027-08-14', '2027-08-14'],
    ]);
  });

  it('gives every holiday, in order, with fixed dates not marked as estimates', () => {
    const all = tunisianHolidays(2027);
    expect(new Set(all.map((h) => h.holiday))).toEqual(new Set(HOLIDAYS));
    expect(all.map((h) => h.from)).toEqual(all.map((h) => h.from).toSorted());
    expect(all.at(-1)).toEqual({
      holiday: 'revolution',
      from: '2027-12-17',
      to: '2027-12-17',
      estimated: false,
    });
  });

  it('gives a lunar holiday twice when it falls twice in the year', () => {
    expect(lunar(2030).filter(([h]) => h === 'eid_fitr')).toHaveLength(1);
    expect(lunar(2033).filter(([h]) => h === 'eid_fitr')).toHaveLength(2);
  });
});
