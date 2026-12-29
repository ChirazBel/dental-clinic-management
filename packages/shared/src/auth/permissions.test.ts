import { describe, expect, it } from 'vitest';
import {
  effectivePermissions,
  isAllowedRoleOption,
  PERMISSIONS,
  ROLE_OPTIONS,
  ROLE_PERMISSIONS,
  ROLES,
  type Permission,
  type Role,
} from './permissions';

/**
 * The approved matrix (docs/PHASE2_PLAN.md §3.4), written out independently of the code so that
 * any change to ROLE_PERMISSIONS or ROLE_OPTIONS must be made in both places and reviewed.
 * 'Y' = granted, 'O' = optional for the role, '-' = never.
 */
const APPROVED: Record<Permission, Record<Role, 'Y' | 'O' | '-'>> = {
  'patient.admin.read': { dentist: 'Y', assistant: 'Y', receptionist: 'Y', administrator: '-' },
  'patient.admin.write': { dentist: 'Y', assistant: '-', receptionist: 'Y', administrator: '-' },
  'patient.merge': { dentist: 'Y', assistant: '-', receptionist: '-', administrator: '-' },
  'clinical.history.read': { dentist: 'Y', assistant: 'Y', receptionist: '-', administrator: '-' },
  'clinical.history.write': { dentist: 'Y', assistant: 'O', receptionist: '-', administrator: '-' },
  'clinical.chart.read': { dentist: 'Y', assistant: 'Y', receptionist: '-', administrator: '-' },
  'clinical.chart.write': { dentist: 'Y', assistant: 'O', receptionist: '-', administrator: '-' },
  'clinical.notes.read': { dentist: 'Y', assistant: 'Y', receptionist: '-', administrator: '-' },
  'clinical.notes.write': { dentist: 'Y', assistant: 'O', receptionist: '-', administrator: '-' },
  'clinical.plan.read': { dentist: 'Y', assistant: 'Y', receptionist: '-', administrator: '-' },
  'clinical.plan.write': { dentist: 'Y', assistant: '-', receptionist: '-', administrator: '-' },
  'clinical.documents.read': {
    dentist: 'Y',
    assistant: 'Y',
    receptionist: '-',
    administrator: '-',
  },
  'clinical.documents.write': {
    dentist: 'Y',
    assistant: 'Y',
    receptionist: '-',
    administrator: '-',
  },
  'appointment.read': { dentist: 'Y', assistant: 'Y', receptionist: 'Y', administrator: '-' },
  'appointment.write': { dentist: 'Y', assistant: '-', receptionist: 'Y', administrator: '-' },
  'finance.invoice.read': { dentist: 'Y', assistant: '-', receptionist: 'Y', administrator: '-' },
  'finance.invoice.issue': { dentist: 'Y', assistant: '-', receptionist: 'Y', administrator: '-' },
  'finance.payment.record': { dentist: 'Y', assistant: '-', receptionist: 'Y', administrator: '-' },
  'finance.payment.reverse': {
    dentist: 'Y',
    assistant: '-',
    receptionist: '-',
    administrator: '-',
  },
  'finance.cash.close': { dentist: 'Y', assistant: '-', receptionist: '-', administrator: '-' },
  'finance.reports': { dentist: 'Y', assistant: '-', receptionist: '-', administrator: '-' },
  'inventory.read': { dentist: 'Y', assistant: 'Y', receptionist: '-', administrator: '-' },
  'inventory.write': { dentist: 'Y', assistant: 'Y', receptionist: '-', administrator: '-' },
  'admin.users': { dentist: '-', assistant: '-', receptionist: '-', administrator: 'Y' },
  'admin.settings': { dentist: '-', assistant: '-', receptionist: '-', administrator: 'Y' },
  'admin.audit': { dentist: '-', assistant: '-', receptionist: '-', administrator: 'Y' },
  'admin.backup.run': { dentist: '-', assistant: '-', receptionist: '-', administrator: 'Y' },
  'admin.backup.restore': { dentist: '-', assistant: '-', receptionist: '-', administrator: 'Y' },
  'admin.recovery': { dentist: '-', assistant: '-', receptionist: '-', administrator: 'Y' },
};

describe('permission matrix', () => {
  it('covers every permission and every role exactly as approved', () => {
    expect(Object.keys(APPROVED).sort()).toEqual([...PERMISSIONS].sort());
    for (const permission of PERMISSIONS) {
      for (const role of ROLES) {
        const granted = ROLE_PERMISSIONS[role].includes(permission);
        const optional = ROLE_OPTIONS[role].includes(permission);
        const expected = APPROVED[permission][role];
        expect({ permission, role, granted, optional }).toEqual({
          permission,
          role,
          granted: expected === 'Y',
          optional: expected === 'O',
        });
      }
    }
  });

  it('keeps the receptionist away from all clinical data (history, allergies, odontogram, notes)', () => {
    const perms = effectivePermissions(['receptionist']);
    for (const p of perms) expect(p.startsWith('clinical.')).toBe(false);
  });

  it('keeps the administrator away from patient and clinical data', () => {
    const perms = effectivePermissions(['administrator']);
    for (const p of perms) expect(p.startsWith('admin.')).toBe(true);
  });

  it('never gives the assistant finance reports, user administration or backups, even with every option on', () => {
    const allOptions = ROLE_OPTIONS.assistant.map((permission) => ({
      role: 'assistant' as const,
      permission,
    }));
    const perms = effectivePermissions(['assistant'], allOptions);
    for (const forbidden of [
      'finance.reports',
      'admin.users',
      'admin.backup.run',
      'admin.backup.restore',
      'admin.settings',
      'admin.recovery',
    ] as const) {
      expect(perms.has(forbidden)).toBe(false);
    }
    expect(perms.has('clinical.notes.write')).toBe(true);
  });

  it('ignores options outside the allow-list or for roles the user does not hold', () => {
    expect(isAllowedRoleOption('assistant', 'admin.users')).toBe(false);
    expect(isAllowedRoleOption('receptionist', 'clinical.history.read')).toBe(false);
    const perms = effectivePermissions(
      ['receptionist'],
      [
        { role: 'receptionist', permission: 'clinical.history.read' },
        { role: 'assistant', permission: 'clinical.notes.write' },
        { role: 'assistant', permission: 'admin.users' },
      ],
    );
    expect(perms).toEqual(effectivePermissions(['receptionist']));
  });

  it('unions the permissions of a clinic owner who is dentist and administrator', () => {
    const perms = effectivePermissions(['dentist', 'administrator']);
    expect(perms.has('clinical.notes.write')).toBe(true);
    expect(perms.has('admin.users')).toBe(true);
  });

  it('grants nothing without a role', () => {
    expect(effectivePermissions([]).size).toBe(0);
  });
});
