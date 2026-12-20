import { describe, expect, it } from 'vitest';
import {
  MoneyError,
  add,
  allocate,
  applyRate,
  dinars,
  formatMoney,
  millimes,
  negate,
  parseAmount,
  subtract,
} from './money';

describe('parseAmount', () => {
  it.each([
    ['12', 12_000],
    ['12,5', 12_500],
    ['12.5', 12_500],
    ['12,500', 12_500],
    ['0,001', 1],
    ['1 250,750', 1_250_750],
    ['1\u202f250,750', 1_250_750],
    ['1\u00a0250.75', 1_250_750],
    ['-3,2', -3_200],
    ['١٢٫٥', 12_500],
    ['۱۲', 12_000],
    ['  45  ', 45_000],
  ])('parses %j as %i millimes', (input, expected) => {
    expect(parseAmount(input)).toBe(expected);
  });

  it.each(['', 'abc', '1,2,3', '1.250,5', '1,250.5', '12.', ',5', '1e3', '--1'])(
    'rejects %j',
    (input) => {
      expect(() => parseAmount(input)).toThrow(MoneyError);
    },
  );

  it('rejects more than three decimals instead of rounding silently', () => {
    expect(() => parseAmount('1,2345')).toThrowError(/at most 3 decimals/);
  });
});

describe('arithmetic', () => {
  it('works on integers only', () => {
    expect(add(parseAmount('0,1'), parseAmount('0,2'))).toBe(300);
    expect(subtract(dinars(10), parseAmount('0,001'))).toBe(9_999);
    expect(negate(dinars(5))).toBe(-5_000);
  });

  it('rejects non-integer millimes', () => {
    expect(() => millimes(1.5)).toThrow(MoneyError);
  });

  it('applies basis-point rates with half-away-from-zero rounding', () => {
    expect(applyRate(dinars(100), 700)).toBe(7_000); // 7 %
    expect(applyRate(millimes(15), 1_000)).toBe(2); // 1.5 -> 2
    expect(applyRate(millimes(-15), 1_000)).toBe(-2);
    expect(applyRate(millimes(14), 1_000)).toBe(1);
    expect(Object.is(applyRate(millimes(-1), 1), 0)).toBe(true);
  });

  it('allocates without losing millimes', () => {
    const parts = allocate(dinars(100), 3);
    expect(parts).toEqual([33_334, 33_333, 33_333]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(100_000);
    const negative = allocate(millimes(-10), 3);
    expect(negative.reduce((a, b) => a + b, 0)).toBe(-10);
  });
});

describe('formatMoney', () => {
  it('always shows three decimals', () => {
    expect(formatMoney(parseAmount('12,5'), 'en-GB')).toMatch(/12\.500/);
    expect(formatMoney(parseAmount('12,5'), 'fr-TN', { withSymbol: false })).toBe('12,500');
  });

  it('uses Latin digits for Tunisian Arabic', () => {
    expect(formatMoney(parseAmount('1250,5'), 'ar-TN', { withSymbol: false })).toMatch(
      /1.?250,500/,
    );
  });
});
