/**
 * Roles and permissions (approved matrix: docs/PHASE2_PLAN.md §3.4).
 *
 * Roles and their base permissions are code, not data: identical on every computer, versioned
 * and reviewed. Data holds only which roles a user has and the clinic's choice of optional
 * permissions for a role, restricted to the allow-list `ROLE_OPTIONS` below.
 *
 * Deny by default: a permission is granted only if it appears here for one of the user's roles.
 * The main process enforces this on every IPC call; the renderer uses it only to hide controls.
 */
import { z } from 'zod';

export const PERMISSIONS = [
  'patient.admin.read',
  'patient.admin.write',
  'patient.merge',
  'clinical.history.read',
  'clinical.history.write',
  'clinical.chart.read',
  'clinical.chart.write',
  'clinical.notes.read',
  'clinical.notes.write',
  'clinical.plan.read',
  'clinical.plan.write',
  'clinical.documents.read',
  'clinical.documents.write',
  'appointment.read',
  'appointment.write',
  'finance.invoice.read',
  'finance.invoice.issue',
  'finance.payment.record',
  'finance.payment.reverse',
  'finance.cash.close',
  'finance.reports',
  'inventory.read',
  'inventory.write',
  'admin.users',
  'admin.settings',
  'admin.audit',
  'admin.backup.run',
  'admin.backup.restore',
  'admin.recovery',
] as const;
export const Permission = z.enum(PERMISSIONS);
export type Permission = z.infer<typeof Permission>;

export const ROLES = ['dentist', 'assistant', 'receptionist', 'administrator'] as const;
export const Role = z.enum(ROLES);
export type Role = z.infer<typeof Role>;

/** Base permissions of each role (✓ in the approved matrix). */
export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  dentist: [
    'patient.admin.read',
    'patient.admin.write',
    'patient.merge',
    'clinical.history.read',
    'clinical.history.write',
    'clinical.chart.read',
    'clinical.chart.write',
    'clinical.notes.read',
    'clinical.notes.write',
    'clinical.plan.read',
    'clinical.plan.write',
    'clinical.documents.read',
    'clinical.documents.write',
    'appointment.read',
    'appointment.write',
    'finance.invoice.read',
    'finance.invoice.issue',
    'finance.payment.record',
    'finance.payment.reverse',
    'finance.cash.close',
    'finance.reports',
    'inventory.read',
    'inventory.write',
  ],
  assistant: [
    'patient.admin.read',
    'clinical.history.read',
    'clinical.chart.read',
    'clinical.notes.read',
    'clinical.plan.read',
    'clinical.documents.read',
    'clinical.documents.write',
    'appointment.read',
    'inventory.read',
    'inventory.write',
  ],
  receptionist: [
    'patient.admin.read',
    'patient.admin.write',
    'appointment.read',
    'appointment.write',
    'finance.invoice.read',
    'finance.invoice.issue',
    'finance.payment.record',
  ],
  administrator: [
    'admin.users',
    'admin.settings',
    'admin.audit',
    'admin.backup.run',
    'admin.backup.restore',
    'admin.recovery',
  ],
};

/**
 * Optional permissions an administrator may switch on for a role (○ in the matrix). Nothing
 * outside this allow-list can ever be granted through settings.
 */
export const ROLE_OPTIONS: Readonly<Record<Role, readonly Permission[]>> = {
  dentist: [],
  assistant: ['clinical.history.write', 'clinical.chart.write', 'clinical.notes.write'],
  receptionist: [],
  administrator: [],
};

export function isAllowedRoleOption(role: Role, permission: string): permission is Permission {
  return (ROLE_OPTIONS[role] as readonly string[]).includes(permission);
}

export interface EnabledRoleOption {
  role: Role;
  permission: Permission;
}

/**
 * Effective permissions of a user: the union of the base permissions of their roles and of the
 * enabled options that are allow-listed for those roles. Options for roles the user does not
 * hold, or outside the allow-list, are ignored.
 */
export function effectivePermissions(
  roles: readonly Role[],
  enabledOptions: readonly EnabledRoleOption[] = [],
): ReadonlySet<Permission> {
  const result = new Set<Permission>();
  for (const role of roles) {
    for (const p of ROLE_PERMISSIONS[role]) result.add(p);
  }
  for (const option of enabledOptions) {
    if (roles.includes(option.role) && isAllowedRoleOption(option.role, option.permission)) {
      result.add(option.permission);
    }
  }
  return result;
}

export function isClinicalPermission(permission: Permission): boolean {
  return permission.startsWith('clinical.');
}
