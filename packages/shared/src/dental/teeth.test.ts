import { describe, expect, it } from 'vitest';
import {
  PERMANENT_TEETH,
  PRIMARY_TEETH,
  chartOrder,
  describeTooth,
  fdi,
  formatTooth,
  fromUniversal,
  isValidFdi,
  toPalmer,
  toUniversal,
} from './teeth';

describe('FDI tooth codes', () => {
  it('has 32 permanent and 20 primary teeth', () => {
    expect(PERMANENT_TEETH).toHaveLength(32);
    expect(PRIMARY_TEETH).toHaveLength(20);
    expect(new Set([...PERMANENT_TEETH, ...PRIMARY_TEETH]).size).toBe(52);
  });

  it.each([10, 19, 59, 0, 90, 11.5, 49])('rejects %d', (code) => {
    expect(isValidFdi(code)).toBe(false);
  });

  it('describes teeth', () => {
    expect(describeTooth(fdi(36))).toMatchObject({
      dentition: 'permanent',
      arch: 'lower',
      side: 'left',
      position: 6,
    });
    expect(describeTooth(fdi(55))).toMatchObject({
      dentition: 'primary',
      arch: 'upper',
      side: 'right',
      position: 5,
    });
    expect(describeTooth(fdi(84))).toMatchObject({
      dentition: 'primary',
      arch: 'lower',
      side: 'right',
    });
  });

  it('lays out the chart as the dentist sees it', () => {
    const { upper, lower } = chartOrder('permanent');
    expect(upper.slice(0, 3)).toEqual([18, 17, 16]);
    expect(upper.slice(7, 9)).toEqual([11, 21]);
    expect(lower.at(0)).toBe(48);
    expect(lower.at(-1)).toBe(38);
    expect(chartOrder('primary').upper).toEqual([55, 54, 53, 52, 51, 61, 62, 63, 64, 65]);
  });
});

describe('Universal notation', () => {
  it.each([
    [18, '1'],
    [11, '8'],
    [21, '9'],
    [28, '16'],
    [38, '17'],
    [31, '24'],
    [41, '25'],
    [48, '32'],
    [55, 'A'],
    [65, 'J'],
    [75, 'K'],
    [85, 'T'],
  ])('FDI %i <-> Universal %s', (code, universal) => {
    expect(toUniversal(fdi(code))).toBe(universal);
    expect(fromUniversal(universal)).toBe(code);
  });

  it('round-trips every tooth', () => {
    for (const t of [...PERMANENT_TEETH, ...PRIMARY_TEETH]) {
      expect(fromUniversal(toUniversal(t))).toBe(t);
    }
  });

  it('rejects invalid values', () => {
    expect(() => fromUniversal('33')).toThrow(RangeError);
    expect(() => fromUniversal('U')).toThrow(RangeError);
  });
});

describe('Palmer notation', () => {
  it('labels permanent teeth with numbers and primary teeth with letters', () => {
    expect(toPalmer(fdi(16))).toEqual({ quadrant: 'UR', label: '6' });
    expect(toPalmer(fdi(73))).toEqual({ quadrant: 'LL', label: 'C' });
    expect(formatTooth(fdi(46), 'palmer')).toBe('LR6');
    expect(formatTooth(fdi(46), 'fdi')).toBe('46');
    expect(formatTooth(fdi(46), 'universal')).toBe('30');
  });
});
