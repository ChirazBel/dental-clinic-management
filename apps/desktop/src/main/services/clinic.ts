/**
 * Clinic identity, profile and first-run setup state (docs/PHASE2_PLAN.md §7).
 *
 * Setup is complete when the clinic profile exists, at least one administrator exists and the
 * recovery code has been acknowledged. Anonymous setup steps (profile, first administrator) are
 * refused as soon as any user account exists, so setup can never be re-run to take over an
 * installed clinic.
 */
import { uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import { ClinicProfileSchema, type ClinicProfile, type SetupStep } from '../../shared/ipc';
import type { Database } from '../db/schema';
import { countUsers } from './accounts';
import { syncedCreate, syncedUpdate, type WriteContext } from './synced-write';

export async function ensureClinic(
  db: Kysely<Database> | Transaction<Database>,
  now: Date,
): Promise<string> {
  const row = await db.selectFrom('clinic').select('clinic_id').executeTakeFirst();
  if (row) return row.clinic_id;
  const clinicId = uuidv7(now.getTime());
  await db
    .insertInto('clinic')
    .values({
      singleton: 1,
      clinic_id: clinicId,
      created_at: now.toISOString(),
      setup_completed_at: null,
    })
    .onConflict((oc) => oc.doNothing())
    .execute();
  return (await db.selectFrom('clinic').select('clinic_id').executeTakeFirstOrThrow()).clinic_id;
}

export async function getClinicProfile(
  db: Kysely<Database> | Transaction<Database>,
): Promise<ClinicProfile | null> {
  const row = await db
    .selectFrom('clinic_profile')
    .selectAll()
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!row) return null;
  return {
    nameFr: row.name_fr,
    nameAr: row.name_ar,
    addressFr: row.address_fr,
    addressAr: row.address_ar,
    city: row.city,
    phone: row.phone,
    email: row.email,
    taxId: row.tax_id,
    cnamConventionNumber: row.cnam_convention_number,
  };
}

export async function saveClinicProfile(ctx: WriteContext, input: unknown): Promise<ClinicProfile> {
  const p = ClinicProfileSchema.parse(input);
  const values = {
    name_fr: p.nameFr ?? null,
    name_ar: p.nameAr ?? null,
    address_fr: p.addressFr ?? null,
    address_ar: p.addressAr ?? null,
    city: p.city ?? null,
    phone: p.phone ?? null,
    email: p.email ?? null,
    tax_id: p.taxId ?? null,
    cnam_convention_number: p.cnamConventionNumber ?? null,
  };
  await ensureClinic(ctx.trx, ctx.now);
  const existing = await ctx.trx
    .selectFrom('clinic_profile')
    .select(['id', 'version'])
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!existing) {
    const id = uuidv7(ctx.now.getTime());
    const meta = await syncedCreate(ctx, 'clinic_profile', id, values);
    await ctx.trx
      .insertInto('clinic_profile')
      .values({ id, ...values, ...meta })
      .execute();
  } else {
    const meta = await syncedUpdate(ctx, 'clinic_profile', existing.id, existing.version, values);
    await ctx.trx
      .updateTable('clinic_profile')
      .set({ ...values, ...meta })
      .where('id', '=', existing.id)
      .execute();
  }
  return (await getClinicProfile(ctx.trx))!;
}

export interface SetupStatus {
  step: SetupStep;
  /** True once any user exists: anonymous setup routes are then closed. */
  hasUsers: boolean;
}

export async function getSetupStatus(
  db: Kysely<Database> | Transaction<Database>,
): Promise<SetupStatus> {
  const clinic = await db.selectFrom('clinic').select('setup_completed_at').executeTakeFirst();
  const hasUsers = (await countUsers(db)) > 0;
  if (clinic?.setup_completed_at) return { step: 'complete', hasUsers };
  if (hasUsers) return { step: 'recovery', hasUsers };
  if (!(await getClinicProfile(db))) return { step: 'profile', hasUsers };
  return { step: 'administrator', hasUsers };
}

export async function markSetupComplete(
  db: Kysely<Database> | Transaction<Database>,
  now: Date,
): Promise<void> {
  await db
    .updateTable('clinic')
    .set({ setup_completed_at: now.toISOString() })
    .where('singleton', '=', 1)
    .where('setup_completed_at', 'is', null)
    .execute();
}
