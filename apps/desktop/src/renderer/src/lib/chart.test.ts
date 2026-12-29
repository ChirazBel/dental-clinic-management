import { fdi, PERMANENT_TEETH, PRIMARY_TEETH } from '@dcm/shared';
import { describe, expect, it } from 'vitest';
import { chartRows, columnOf, neighbour, usualDentition } from './chart';

describe('chart layout', () => {
  it('shows every tooth once', () => {
    const sorted = (teeth: readonly number[]) => [...teeth].sort((a, b) => a - b);
    expect(sorted(chartRows('permanent').flat())).toEqual(sorted(PERMANENT_TEETH));
    expect(sorted(chartRows('primary').flat())).toEqual(sorted(PRIMARY_TEETH));
    expect(sorted(chartRows('mixed').flat())).toEqual(
      sorted([...PERMANENT_TEETH, ...PRIMARY_TEETH]),
    );
  });

  it("puts the patient's right on the left, and opposite teeth in one column", () => {
    expect([18, 11, 21, 28].map((t) => columnOf(fdi(t)))).toEqual([1, 8, 9, 16]);
    expect([55, 85, 15, 45].map((t) => columnOf(fdi(t)))).toEqual([4, 4, 4, 4]);
  });

  it.each([
    ['ArrowRight', 11, 21],
    ['ArrowLeft', 18, 18],
    ['ArrowRight', 28, 28],
    ['Home', 23, 18],
    ['End', 43, 38],
    ['ArrowDown', 15, 55],
    ['ArrowDown', 55, 85],
    // No primary tooth under a first molar.
    ['ArrowDown', 16, 46],
    ['ArrowUp', 46, 16],
    ['ArrowUp', 16, 16],
    ['ArrowUp', 31, 71],
    ['a', 16, 16],
  ])('%s leads from %i to %i', (key, from, to) => {
    expect(neighbour(chartRows('mixed'), fdi(from), key)).toBe(to);
  });

  it.each([
    [null, 'permanent'],
    ['2021-01-01', 'primary'],
    ['2020-12-29', 'mixed'],
    ['2013-12-30', 'mixed'],
    ['2013-12-29', 'permanent'],
  ])('shows the teeth usual at that age (born %s: %s)', (birthDate, expected) => {
    expect(usualDentition(birthDate, '2026-12-29')).toBe(expected);
  });
});
