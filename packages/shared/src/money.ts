/**
 * Money handling for Tunisian Dinar (TND).
 *
 * The dinar is divided into 1000 millimes. Every amount in the system is stored and
 * computed as an integer number of millimes. Floating point is never used for money:
 * values are only converted to a decimal representation for display.
 */

declare const millimesBrand: unique symbol;

/** An integer amount of millimes (1 TND = 1000 millimes). */
export type Millimes = number & { readonly [millimesBrand]: true };

export const MILLIMES_PER_DINAR = 1000;
export const CURRENCY_CODE = 'TND';

/** Largest amount accepted anywhere in the system (1 billion TND), well inside the safe-integer range. */
export const MAX_MILLIMES = 1_000_000_000 * MILLIMES_PER_DINAR;

export class MoneyError extends Error {
  constructor(
    message: string,
    readonly code: 'invalid_format' | 'too_many_decimals' | 'out_of_range' | 'not_integer',
  ) {
    super(message);
    this.name = 'MoneyError';
  }
}

/** Validates and brands an integer millimes value. */
export function millimes(value: number): Millimes {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(`Amount must be an integer number of millimes: ${value}`, 'not_integer');
  }
  if (Math.abs(value) > MAX_MILLIMES) {
    throw new MoneyError(`Amount out of range: ${value}`, 'out_of_range');
  }
  return value as Millimes;
}

export const ZERO: Millimes = millimes(0);

/** Converts a whole number of dinars to millimes. */
export function dinars(value: number): Millimes {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError('Use parseAmount for fractional dinar amounts', 'not_integer');
  }
  return millimes(value * MILLIMES_PER_DINAR);
}

// Spaces users may type or paste as thousands separators, including the
// non-breaking and narrow non-breaking spaces produced by Intl for French.
const GROUP_SEPARATORS = /[\s\u00a0\u202f]/g;
// Arabic-Indic and Eastern Arabic-Indic digits, accepted on input.
const ARABIC_DIGITS = /[\u0660-\u0669\u06f0-\u06f9]/g;

function normalizeDigits(input: string): string {
  return input.replace(ARABIC_DIGITS, (ch) => {
    const code = ch.charCodeAt(0);
    const base = code >= 0x06f0 ? 0x06f0 : 0x0660;
    return String(code - base);
  });
}

/**
 * Parses a user-entered amount in dinars (for example "12,500", "12.5", "1 250,000",
 * "١٢٫٥") into millimes. Exactly one decimal separator ("," "." or the Arabic "٫") is
 * accepted, followed by at most three digits. Thousands separators may only be spaces,
 * because "," and "." are ambiguous between French and English conventions.
 */
export function parseAmount(input: string): Millimes {
  const normalized = normalizeDigits(input.trim())
    .replace(GROUP_SEPARATORS, '')
    .replace('\u066b', '.')
    .replace(',', '.');
  const match = /^(-)?(\d+)(?:\.(\d{1,}))?$/.exec(normalized);
  if (!match) {
    throw new MoneyError(`Invalid amount: "${input}"`, 'invalid_format');
  }
  const [, sign, whole = '0', fraction = ''] = match;
  if (fraction.length > 3) {
    throw new MoneyError(
      `Amounts have at most 3 decimals (millimes): "${input}"`,
      'too_many_decimals',
    );
  }
  const value = Number(whole) * MILLIMES_PER_DINAR + Number(fraction.padEnd(3, '0'));
  return millimes(sign ? -value : value);
}

export function add(...amounts: Millimes[]): Millimes {
  return millimes(amounts.reduce<number>((sum, a) => sum + a, 0));
}

export function subtract(a: Millimes, b: Millimes): Millimes {
  return millimes(a - b);
}

export function negate(a: Millimes): Millimes {
  return millimes(-a);
}

/**
 * Applies a rate expressed in basis points (1 bp = 0.01 %, so 7 % = 700 bp) and rounds
 * half away from zero to the nearest millime. Rounding rules for Tunisian invoices are an
 * open business question (see docs/REQUIREMENTS.md); this is the documented default.
 */
export function applyRate(amount: Millimes, basisPoints: number): Millimes {
  if (!Number.isSafeInteger(basisPoints)) {
    throw new MoneyError(
      `Rate must be an integer number of basis points: ${basisPoints}`,
      'not_integer',
    );
  }
  const raw = (amount * basisPoints) / 10_000;
  const rounded = Math.sign(raw) * Math.round(Math.abs(raw));
  return millimes(rounded === 0 ? 0 : rounded);
}

/**
 * Splits an amount into `parts` instalments whose sum is exactly the original amount.
 * Remainder millimes go to the first instalments.
 */
export function allocate(amount: Millimes, parts: number): Millimes[] {
  if (!Number.isSafeInteger(parts) || parts < 1) {
    throw new MoneyError(`Cannot allocate into ${parts} parts`, 'out_of_range');
  }
  const base = Math.trunc(amount / parts);
  const remainder = amount - base * parts;
  const step = Math.sign(remainder);
  return Array.from({ length: parts }, (_, i) =>
    millimes(base + (i < Math.abs(remainder) ? step : 0)),
  );
}

export interface FormatMoneyOptions {
  /** Hide the currency symbol, e.g. inside a table column already labelled "TND". */
  withSymbol?: boolean;
}

/** Formats millimes for display using Intl with the three TND decimal places. */
export function formatMoney(
  amount: Millimes,
  locale: string,
  options: FormatMoneyOptions = {},
): string {
  const formatter = new Intl.NumberFormat(locale, {
    ...(options.withSymbol === false ? {} : { style: 'currency', currency: CURRENCY_CODE }),
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  });
  // Divide only at the display boundary; 3-decimal values are exactly representable for display.
  return formatter.format(amount / MILLIMES_PER_DINAR);
}
