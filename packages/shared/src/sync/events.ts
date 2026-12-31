/**
 * Synchronisation event contract shared by every desktop installation and the clinic
 * sync server. See docs/SYNCHRONIZATION.md for the full protocol.
 *
 * Every change to a synchronised table produces exactly one event, written to the local
 * outbox in the same SQLite transaction as the change itself.
 */
import { z } from 'zod';

/** Bump when the envelope shape changes incompatibly; peers reject unknown major versions. */
export const SYNC_PROTOCOL_VERSION = 1;

/**
 * How a record category behaves when two devices change it concurrently.
 *
 * - `append-only`: records are never updated in place. Corrections are new records
 *   (reversal / adjustment / amendment) that reference the original. Concurrent changes
 *   cannot conflict. Used for payments, invoices once issued, audit entries.
 * - `manual-review`: concurrent updates are preserved side by side and flagged for an
 *   authorised user to resolve. Used for clinical data. Never resolved automatically.
 * - `field-merge`: concurrent updates to *different* fields merge automatically; updates to
 *   the *same* field are flagged for review. Used for administrative data (contact details,
 *   appointments, inventory metadata).
 */
export const ConflictPolicy = z.enum(['append-only', 'manual-review', 'field-merge']);
export type ConflictPolicy = z.infer<typeof ConflictPolicy>;

export const DataClass = z.enum([
  'clinical',
  'financial',
  'administrative',
  'reference',
  'security',
  'preference',
]);
export type DataClass = z.infer<typeof DataClass>;

/**
 * Registry of synchronised entity types. Adding a table to sync means adding it here;
 * the policy is part of the contract, not a per-device choice.
 */
export const ENTITY_REGISTRY = {
  patient: { dataClass: 'administrative', policy: 'field-merge' },
  patient_medical_profile: { dataClass: 'clinical', policy: 'manual-review' },
  allergy: { dataClass: 'clinical', policy: 'manual-review' },
  appointment: { dataClass: 'administrative', policy: 'field-merge' },
  appointment_type: { dataClass: 'administrative', policy: 'field-merge' },
  waiting_list_entry: { dataClass: 'administrative', policy: 'field-merge' },
  reminder_call: { dataClass: 'administrative', policy: 'append-only' },
  clinical_exam: { dataClass: 'clinical', policy: 'append-only' },
  clinical_note: { dataClass: 'clinical', policy: 'append-only' },
  tooth_condition: { dataClass: 'clinical', policy: 'manual-review' },
  procedure_catalogue: { dataClass: 'reference', policy: 'field-merge' },
  treatment_plan: { dataClass: 'clinical', policy: 'manual-review' },
  treatment_plan_item: { dataClass: 'clinical', policy: 'manual-review' },
  procedure_record: { dataClass: 'clinical', policy: 'append-only' },
  document: { dataClass: 'clinical', policy: 'append-only' },
  document_amendment: { dataClass: 'clinical', policy: 'append-only' },
  invoice: { dataClass: 'financial', policy: 'append-only' },
  invoice_line: { dataClass: 'financial', policy: 'append-only' },
  payment: { dataClass: 'financial', policy: 'append-only' },
  expense: { dataClass: 'financial', policy: 'append-only' },
  inventory_item: { dataClass: 'administrative', policy: 'field-merge' },
  stock_movement: { dataClass: 'administrative', policy: 'append-only' },
  supplier: { dataClass: 'administrative', policy: 'field-merge' },
  user_account: { dataClass: 'security', policy: 'manual-review' },
  user_credential: { dataClass: 'security', policy: 'manual-review' },
  user_role: { dataClass: 'security', policy: 'manual-review' },
  role_option: { dataClass: 'security', policy: 'manual-review' },
  user_preference: { dataClass: 'preference', policy: 'field-merge' },
  clinic_profile: { dataClass: 'administrative', policy: 'field-merge' },
  clinic_hours: { dataClass: 'administrative', policy: 'field-merge' },
  clinic_closure: { dataClass: 'administrative', policy: 'field-merge' },
  clinic_season: { dataClass: 'administrative', policy: 'field-merge' },
  audit_entry: { dataClass: 'security', policy: 'append-only' },
} as const satisfies Record<string, { dataClass: DataClass; policy: ConflictPolicy }>;

export type EntityType = keyof typeof ENTITY_REGISTRY;
export const EntityType = z.enum(Object.keys(ENTITY_REGISTRY) as [EntityType, ...EntityType[]]);

/**
 * Entity types that are versioned and audited locally but are never queued for synchronisation
 * and never accepted on the wire: their content is secret material (a password hash is
 * offline-crackable if it leaves the encrypted database). Each workstation keeps its own
 * credentials until an explicitly reviewed end-to-end encrypted account-synchronisation design
 * exists (TASKS.md T6.12, docs/SECURITY_REVIEW.md §5, OPEN_QUESTIONS.md R11). Removing an entry requires that
 * review: the contract tests pin this list.
 */
export const LOCAL_ONLY_ENTITIES: ReadonlySet<EntityType> = new Set<EntityType>([
  'user_credential',
]);

export function isSynchronised(entity: EntityType): boolean {
  return !LOCAL_ONLY_ENTITIES.has(entity);
}

/** Field names that hold secrets. `password_changed_at` and similar metadata are allowed. */
const SECRET_FIELD =
  /^(?:password|password_hash|passphrase|pin|pin_hash|secret|[a-z_]*_secret|kek|bmk|key_hex|wrapped_key|recovery_code)$/i;
/** Password-hash encodings (PHC Argon2, scrypt, bcrypt), wherever they appear. */
const SECRET_VALUE = /\$argon2(?:id|i|d)\$|\$scrypt\$|\$2[aby]\$\d\d\$/;

/**
 * Returns the path (field names only, never the value) of the first secret found in a payload,
 * or null. Used by the contract so that no event carrying secret material can be built, queued
 * or accepted, whatever the entity type.
 */
export function findSecretMaterial(value: unknown, path: string[] = []): string | null {
  if (typeof value === 'string') return SECRET_VALUE.test(value) ? path.join('.') || '$' : null;
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const found = findSecretMaterial(item, [...path, String(i)]);
      if (found !== null) return found;
    }
    return null;
  }
  if (value !== null && typeof value === 'object') {
    for (const [name, item] of Object.entries(value)) {
      if (SECRET_FIELD.test(name)) return [...path, name].join('.');
      const found = findSecretMaterial(item, [...path, name]);
      if (found !== null) return found;
    }
  }
  return null;
}

export function conflictPolicyFor(entity: EntityType): ConflictPolicy {
  return ENTITY_REGISTRY[entity].policy;
}

/**
 * - `create`: a new record.
 * - `update`: changed fields of an existing record (`payload.changes`), with the version
 *   the device based its edit on (`baseVersion`) so the receiver can detect concurrency.
 * - `delete`: a tombstone. Physical deletion is governed by retention rules, never by sync.
 * Append-only entities only accept `create`.
 */
export const SyncOperation = z.enum(['create', 'update', 'delete']);
export type SyncOperation = z.infer<typeof SyncOperation>;

const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const hlc = z.string().regex(/^\d{13}-[0-9a-f]{4}-[A-Za-z0-9_-]{1,64}$/);

export const SyncEventSchema = z
  .object({
    protocolVersion: z.literal(SYNC_PROTOCOL_VERSION),
    /** Globally unique; the idempotency key. Replaying an event with a known id is a no-op. */
    eventId: uuid,
    /** Registered device that produced the event. */
    deviceId: uuid,
    /** Authenticated user on that device, for the audit trail. */
    userId: uuid.nullable(),
    entityType: EntityType,
    entityId: uuid,
    operation: SyncOperation,
    /** Per-entity version this edit was based on (0 for create). */
    baseVersion: z.number().int().nonnegative(),
    /** Hybrid logical clock timestamp; orders events across devices. */
    hlc,
    /** Schema version of the payload for this entity type. */
    schemaVersion: z.number().int().positive(),
    payload: z.record(z.string(), z.unknown()),
  })
  .superRefine((event, ctx) => {
    if (!isSynchronised(event.entityType)) {
      ctx.addIssue({
        code: 'custom',
        message: `${event.entityType} is local-only and never synchronised`,
        path: ['entityType'],
      });
    }
    const secret = findSecretMaterial(event.payload);
    if (secret !== null) {
      ctx.addIssue({
        code: 'custom',
        message: `payload field ${secret} holds secret material`,
        path: ['payload'],
      });
    }
    if (event.operation === 'create' && event.baseVersion !== 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'create events must have baseVersion 0',
        path: ['baseVersion'],
      });
    }
    if (conflictPolicyFor(event.entityType) === 'append-only' && event.operation !== 'create') {
      ctx.addIssue({
        code: 'custom',
        message: `${event.entityType} is append-only; corrections must be new records`,
        path: ['operation'],
      });
    }
  });

export type SyncEvent = z.infer<typeof SyncEventSchema>;
