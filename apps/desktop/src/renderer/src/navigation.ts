import {
  Boxes,
  CalendarDays,
  FileText,
  LayoutDashboard,
  type LucideIcon,
  Settings,
  ShieldCheck,
  Smile,
  Users,
  Wallet,
} from 'lucide-react';

export interface NavItem {
  path: string;
  /** i18n key under `nav.` */
  labelKey: string;
  icon: LucideIcon;
  /** Roadmap phase in which the module becomes available; null when available now. */
  plannedPhase: number | null;
}

/** Modules in the order clinic staff use them most. Paths are stable identifiers. */
export const NAV_ITEMS: NavItem[] = [
  { path: '/', labelKey: 'dashboard', icon: LayoutDashboard, plannedPhase: null },
  { path: '/patients', labelKey: 'patients', icon: Users, plannedPhase: 3 },
  { path: '/appointments', labelKey: 'appointments', icon: CalendarDays, plannedPhase: 3 },
  { path: '/dental-records', labelKey: 'dentalRecords', icon: Smile, plannedPhase: 4 },
  { path: '/finance', labelKey: 'finance', icon: Wallet, plannedPhase: 5 },
  { path: '/documents', labelKey: 'documents', icon: FileText, plannedPhase: 3 },
  { path: '/inventory', labelKey: 'inventory', icon: Boxes, plannedPhase: 7 },
  { path: '/administration', labelKey: 'administration', icon: ShieldCheck, plannedPhase: 2 },
  { path: '/settings', labelKey: 'settings', icon: Settings, plannedPhase: null },
];
