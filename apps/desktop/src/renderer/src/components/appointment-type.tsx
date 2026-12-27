/** Colours of appointment types (T3.13). Always next to a name: colour alone is not enough. */
import type { TypeColour } from '../../../shared/appointment-types';
import { cn } from '../lib/utils';

export const TYPE_COLOUR_CLASS: Record<TypeColour, string> = {
  blue: 'bg-blue-600 dark:bg-blue-400',
  teal: 'bg-teal-600 dark:bg-teal-400',
  green: 'bg-green-600 dark:bg-green-400',
  yellow: 'bg-yellow-400 dark:bg-yellow-300',
  orange: 'bg-orange-500 dark:bg-orange-400',
  red: 'bg-red-600 dark:bg-red-400',
  pink: 'bg-pink-500 dark:bg-pink-400',
  violet: 'bg-violet-600 dark:bg-violet-400',
};

export function ColourSwatch({ colour }: { colour: TypeColour }) {
  return (
    <span
      aria-hidden="true"
      className={cn('size-3 shrink-0 rounded-full border', TYPE_COLOUR_CLASS[colour])}
    />
  );
}
