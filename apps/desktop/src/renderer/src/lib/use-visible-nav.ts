import { NAV_ITEMS, type NavItem } from '../navigation';
import { useSession } from './session';

/** Modules the current user may open (display only; the main process enforces access). */
export function useVisibleNav(): NavItem[] {
  const { can } = useSession();
  return NAV_ITEMS.filter((item) => !item.anyOf || item.anyOf.some((p) => can(p)));
}
