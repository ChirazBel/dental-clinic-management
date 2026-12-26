import type { Permission } from '@dcm/shared';
import {
  Boxes,
  CalendarDays,
  FileText,
  HardDriveDownload,
  LayoutDashboard,
  LockKeyhole,
  type LucideIcon,
  ScrollText,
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
  /** Shown only to users holding at least one of these (display only; enforced in main). */
  anyOf?: Permission[];
  /** The page has its own sub-routes (`/patients/:id`). */
  nested?: boolean;
  /** Reachable by path but not listed in the sidebar. */
  hidden?: boolean;
}

/** Modules in the order clinic staff use them most. Paths are stable identifiers. */
export const NAV_ITEMS: NavItem[] = [
  { path: '/', labelKey: 'dashboard', icon: LayoutDashboard, plannedPhase: null },
  {
    path: '/patients',
    labelKey: 'patients',
    icon: Users,
    plannedPhase: null,
    anyOf: ['patient.admin.read'],
    nested: true,
  },
  {
    path: '/appointments',
    labelKey: 'appointments',
    icon: CalendarDays,
    plannedPhase: null,
    anyOf: ['appointment.read'],
    nested: true,
  },
  { path: '/dental-records', labelKey: 'dentalRecords', icon: Smile, plannedPhase: 4 },
  { path: '/finance', labelKey: 'finance', icon: Wallet, plannedPhase: 5 },
  { path: '/documents', labelKey: 'documents', icon: FileText, plannedPhase: 8 },
  { path: '/inventory', labelKey: 'inventory', icon: Boxes, plannedPhase: 7 },
  {
    path: '/administration',
    labelKey: 'administration',
    icon: ShieldCheck,
    plannedPhase: null,
    anyOf: ['admin.users', 'admin.settings', 'admin.recovery'],
  },
  {
    path: '/security',
    labelKey: 'security',
    icon: LockKeyhole,
    plannedPhase: null,
    anyOf: ['admin.settings'],
  },
  {
    path: '/audit',
    labelKey: 'audit',
    icon: ScrollText,
    plannedPhase: null,
    anyOf: ['admin.audit'],
  },
  {
    path: '/backups',
    labelKey: 'backups',
    icon: HardDriveDownload,
    plannedPhase: null,
    anyOf: ['admin.backup.run'],
  },
  { path: '/settings', labelKey: 'settings', icon: Settings, plannedPhase: null },
];
