import { describe, expect, it } from 'vitest';
import {
  ENTITY_REGISTRY,
  LOCAL_ONLY_ENTITIES,
  SyncEventSchema,
  conflictPolicyFor,
  findSecretMaterial,
  type EntityType,
} from './events';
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

  it('keeps password hashes off the wire until a reviewed account-sync design exists (T6.7)', () => {
    // Removing user_credential from this list requires the reviewed end-to-end encrypted
    // account-synchronisation design (T6.12). Do not edit this expectation without it.
    expect([...LOCAL_ONLY_ENTITIES]).toEqual(['user_credential']);
    const credential = SyncEventSchema.safeParse({
      ...base,
      entityType: 'user_credential',
      operation: 'create',
      payload: {},
    });
    expect(credential.success).toBe(false);
  });

  it('rejects any event carrying secret material, whatever the entity type', () => {
    const phc = '$argon2id$v=19$m=65536,t=3,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo';
    const payloads = [
      { password_hash: 'x' },
      { changes: { password_hash: 'x' } },
      { fields: { note: phc } },
      { changes: { list: ['a', { nested: phc }] } },
      { password: 'x' },
      { recovery_code: 'x' },
      { wrapped_key: 'x' },
      { changes: { api_secret: 'x' } },
      { hash: '$2b$12$abcdefghijklmnopqrstuv' },
    ];
    for (const payload of payloads) {
      expect(findSecretMaterial(payload), JSON.stringify(Object.keys(payload))).not.toBeNull();
      const result = SyncEventSchema.safeParse({
        ...base,
        entityType: 'user_account',
        operation: 'create',
        payload,
      });
      expect(result.success).toBe(false);
      // The error names the field, never the value.
      expect(JSON.stringify(result.error)).not.toContain('$argon2');
    }
    // Password metadata on the account is not secret.
    const account = {
      fields: { must_change_password: true, password_changed_at: '2026-12-21T09:00:00.000Z' },
    };
    expect(findSecretMaterial(account)).toBeNull();
    expect(
      SyncEventSchema.safeParse({
        ...base,
        entityType: 'user_account',
        operation: 'create',
        payload: account,
      }).success,
    ).toBe(true);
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
