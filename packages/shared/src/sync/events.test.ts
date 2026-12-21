import { describe, expect, it } from 'vitest';
import { ENTITY_REGISTRY, SyncEventSchema, conflictPolicyFor, type EntityType } from './events';
import { uuidv7 } from '../ids';

const base = {
  protocolVersion: 1,
  eventId: uuidv7(),
  deviceId: uuidv7(),
  userId: uuidv7(),
  entityId: uuidv7(),
  baseVersion: 0,
  hlc: '1766000000000-0000-dev1',
  schemaVersion: 1,
  payload: { fields: {} },
} as const;

describe('sync event contract', () => {
  it('never lets clinical or financial data use automatic overwrite', () => {
    for (const [entity, meta] of Object.entries(ENTITY_REGISTRY)) {
      if (meta.dataClass === 'clinical' || meta.dataClass === 'financial') {
        expect(['append-only', 'manual-review'], entity).toContain(meta.policy);
      }
    }
    for (const entity of ['payment', 'invoice', 'invoice_line', 'audit_entry'] as EntityType[]) {
      expect(conflictPolicyFor(entity)).toBe('append-only');
    }
  });

  it('never merges security data (accounts, credentials, roles) automatically', () => {
    for (const [entity, meta] of Object.entries(ENTITY_REGISTRY)) {
      if (meta.dataClass === 'security') {
        expect(['append-only', 'manual-review'], entity).toContain(meta.policy);
      }
    }
    for (const entity of [
      'user_account',
      'user_credential',
      'user_role',
      'role_option',
    ] as EntityType[]) {
      expect(conflictPolicyFor(entity)).toBe('manual-review');
    }
  });

  it('accepts a valid create event', () => {
    expect(
      SyncEventSchema.safeParse({ ...base, entityType: 'patient', operation: 'create' }).success,
    ).toBe(true);
  });

  it('rejects updates and deletes of append-only records', () => {
    const update = SyncEventSchema.safeParse({
      ...base,
      entityType: 'payment',
      operation: 'update',
      baseVersion: 1,
    });
    expect(update.success).toBe(false);
    const del = SyncEventSchema.safeParse({
      ...base,
      entityType: 'invoice',
      operation: 'delete',
      baseVersion: 1,
    });
    expect(del.success).toBe(false);
  });

  it('rejects malformed envelopes', () => {
    expect(
      SyncEventSchema.safeParse({
        ...base,
        entityType: 'patient',
        operation: 'create',
        baseVersion: 2,
      }).success,
    ).toBe(false);
    expect(
      SyncEventSchema.safeParse({ ...base, entityType: 'unknown', operation: 'create' }).success,
    ).toBe(false);
    expect(
      SyncEventSchema.safeParse({
        ...base,
        entityType: 'patient',
        operation: 'create',
        eventId: 'x',
      }).success,
    ).toBe(false);
    expect(
      SyncEventSchema.safeParse({
        ...base,
        entityType: 'patient',
        operation: 'create',
        protocolVersion: 2,
      }).success,
    ).toBe(false);
  });
});
