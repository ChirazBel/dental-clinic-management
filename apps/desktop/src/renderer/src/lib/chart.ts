/** Layout of the dental chart: which teeth are shown, and how the arrow keys move between them. */
import { ageInYears, chartOrder, describeTooth, type FdiCode } from '@dcm/shared';

export const DENTITIONS = ['permanent', 'mixed', 'primary'] as const;
export type ShownDentition = (typeof DENTITIONS)[number];

/** Rows from top to bottom, each from the patient's right to their left (the dentist's view). */
export function chartRows(shown: ShownDentition): FdiCode[][] {
  const permanent = chartOrder('permanent');
  const primary = chartOrder('primary');
  if (shown === 'permanent') return [permanent.upper, permanent.lower];
  if (shown === 'primary') return [primary.upper, primary.lower];
  return [permanent.upper, primary.upper, primary.lower, permanent.lower];
}

/** Usual ages: the first permanent teeth come at about 6, the last primary ones go at about 12. */
export function usualDentition(birthDate: string | null, today: string): ShownDentition {
  const age = birthDate ? ageInYears(birthDate, today) : null;
  if (age === null || age >= 13) return 'permanent';
  return age < 6 ? 'primary' : 'mixed';
}

/** Column 1 to 16: teeth at the same distance from the midline are one above the other. */
export function columnOf(tooth: FdiCode): number {
  const { side, position } = describeTooth(tooth);
  return side === 'right' ? 9 - position : 8 + position;
}

/** The tooth an arrow key leads to; the same one at the edge of the chart. */
export function neighbour(rows: readonly FdiCode[][], from: FdiCode, key: string): FdiCode {
  const row = rows.findIndex((teeth) => teeth.includes(from));
  const teeth = rows[row];
  if (!teeth) return from;
  const index = teeth.indexOf(from);
  switch (key) {
    // The chart is the same picture in every language, so left is left in Arabic too.
    case 'ArrowLeft':
      return teeth[index - 1] ?? from;
    case 'ArrowRight':
      return teeth[index + 1] ?? from;
    case 'Home':
      return teeth[0] ?? from;
    case 'End':
      return teeth.at(-1) ?? from;
    case 'ArrowUp':
    case 'ArrowDown': {
      const others = key === 'ArrowUp' ? rows.slice(0, row).reverse() : rows.slice(row + 1);
      const column = columnOf(from);
      // Primary teeth stop before the edges: a molar may have to skip their rows.
      return others.flat().find((tooth) => columnOf(tooth) === column) ?? from;
    }
    default:
      return from;
  }
}
