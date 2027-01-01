/**
 * Tooth identification.
 *
 * The canonical internal identifier of a tooth is its FDI / ISO 3950 two-digit code
 * (for example 11 = permanent upper right central incisor, 55 = primary upper right
 * second molar). FDI is the notation taught and used in Tunisia. Other notations
 * (Universal, Palmer) are display formats only and are never stored.
 */

export type Dentition = 'permanent' | 'primary';
export type Arch = 'upper' | 'lower';
export type Side = 'right' | 'left';
export const TOOTH_NOTATIONS = ['fdi', 'universal', 'palmer'] as const;
export type ToothNotation = (typeof TOOTH_NOTATIONS)[number];

declare const fdiBrand: unique symbol;
/** A validated FDI tooth code. */
export type FdiCode = number & { readonly [fdiBrand]: true };

export const PERMANENT_QUADRANTS = [1, 2, 3, 4] as const;
export const PRIMARY_QUADRANTS = [5, 6, 7, 8] as const;

export function isValidFdi(code: number): code is FdiCode {
  if (!Number.isInteger(code)) return false;
  const quadrant = Math.trunc(code / 10);
  const position = code % 10;
  if (quadrant >= 1 && quadrant <= 4) return position >= 1 && position <= 8;
  if (quadrant >= 5 && quadrant <= 8) return position >= 1 && position <= 5;
  return false;
}

export function fdi(code: number): FdiCode {
  if (!isValidFdi(code)) throw new RangeError(`Invalid FDI tooth code: ${code}`);
  return code;
}

export interface ToothInfo {
  code: FdiCode;
  quadrant: number;
  /** 1 = central incisor, counting distally. */
  position: number;
  dentition: Dentition;
  arch: Arch;
  /** Patient's side (right/left), as in clinical convention. */
  side: Side;
}

export function describeTooth(code: FdiCode): ToothInfo {
  const quadrant = Math.trunc(code / 10);
  const position = code % 10;
  const q = ((quadrant - 1) % 4) + 1; // 1..4 for both dentitions
  return {
    code,
    quadrant,
    position,
    dentition: quadrant <= 4 ? 'permanent' : 'primary',
    arch: q <= 2 ? 'upper' : 'lower',
    side: q === 1 || q === 4 ? 'right' : 'left',
  };
}

function teethFor(quadrants: readonly number[], count: number): FdiCode[] {
  return quadrants.flatMap((q) => Array.from({ length: count }, (_, i) => fdi(q * 10 + i + 1)));
}

/** All 32 permanent teeth, quadrant by quadrant, mesial to distal. */
export const PERMANENT_TEETH: readonly FdiCode[] = teethFor(PERMANENT_QUADRANTS, 8);
/** All 20 primary teeth, quadrant by quadrant, mesial to distal. */
export const PRIMARY_TEETH: readonly FdiCode[] = teethFor(PRIMARY_QUADRANTS, 5);

/**
 * Teeth in chart order as seen by the dentist facing the patient: upper arch from the
 * patient's right (18) to left (28), then lower arch from left (38) to right (48).
 */
export function chartOrder(dentition: Dentition): { upper: FdiCode[]; lower: FdiCode[] } {
  const n = dentition === 'permanent' ? 8 : 5;
  const [q1, q2, q3, q4] = dentition === 'permanent' ? [1, 2, 3, 4] : [5, 6, 7, 8];
  const range = (q: number, reverse: boolean) => {
    const list = Array.from({ length: n }, (_, i) => fdi(q * 10 + i + 1));
    return reverse ? list.reverse() : list;
  };
  return {
    upper: [...range(q1!, true), ...range(q2!, false)],
    lower: [...range(q4!, true), ...range(q3!, false)],
  };
}

/**
 * Universal (ADA) numbering: permanent 1–32 starting at the upper right third molar and
 * continuing clockwise; primary teeth A–T in the same order.
 */
export function toUniversal(code: FdiCode): string {
  const { quadrant, position, dentition } = describeTooth(code);
  const q = ((quadrant - 1) % 4) + 1;
  const perQuadrant = dentition === 'permanent' ? 8 : 5;
  // Quadrants 1 and 3 count down from distal; 2 and 4 count up from mesial.
  const offsetInQuadrant = q === 1 || q === 3 ? perQuadrant - position : position - 1;
  const index = (q - 1) * perQuadrant + offsetInQuadrant; // 0-based
  return dentition === 'permanent' ? String(index + 1) : String.fromCharCode(65 + index);
}

export function fromUniversal(value: string): FdiCode {
  const trimmed = value.trim().toUpperCase();
  let index: number;
  let dentition: Dentition;
  if (/^\d{1,2}$/.test(trimmed)) {
    index = Number(trimmed) - 1;
    dentition = 'permanent';
    if (index < 0 || index > 31) throw new RangeError(`Invalid Universal tooth number: ${value}`);
  } else if (/^[A-T]$/.test(trimmed)) {
    index = trimmed.charCodeAt(0) - 65;
    dentition = 'primary';
  } else {
    throw new RangeError(`Invalid Universal tooth number: ${value}`);
  }
  const perQuadrant = dentition === 'permanent' ? 8 : 5;
  const q = Math.trunc(index / perQuadrant) + 1;
  const offset = index % perQuadrant;
  const position = q === 1 || q === 3 ? perQuadrant - offset : offset + 1;
  return fdi((dentition === 'permanent' ? q : q + 4) * 10 + position);
}

/**
 * Palmer (Zsigmondy–Palmer) notation. Returns the quadrant marker and the tooth label
 * (1–8 for permanent teeth, A–E for primary teeth). Drawing the quadrant bracket is left to the UI.
 */
export function toPalmer(code: FdiCode): { quadrant: 'UR' | 'UL' | 'LL' | 'LR'; label: string } {
  const { quadrant, position, dentition } = describeTooth(code);
  const q = ((quadrant - 1) % 4) + 1;
  const names = ['UR', 'UL', 'LL', 'LR'] as const;
  return {
    quadrant: names[q - 1]!,
    label: dentition === 'permanent' ? String(position) : String.fromCharCode(64 + position),
  };
}

/** Display label for a tooth in the user's configured notation. */
export function formatTooth(code: FdiCode, notation: ToothNotation): string {
  switch (notation) {
    case 'fdi':
      return String(code);
    case 'universal':
      return toUniversal(code);
    case 'palmer': {
      const p = toPalmer(code);
      return `${p.quadrant}${p.label}`;
    }
  }
}
