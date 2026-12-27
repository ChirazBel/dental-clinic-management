/**
 * Appointment types (T3.13): the only writer of `appointment_type`. Every write goes through
 * recordChange() in the same transaction. A type that is removed is no longer offered, but the
 * appointments that have it keep its name and colour. Changing its duration changes no
 * appointment.
 */
import { uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import type { AppointmentTypeData, AppointmentTypeView } from '../../shared/appointment-types';
import type { Database } from '../db/schema';
import { syncedCreate, syncedDelete, syncedUpdate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;

export class AppointmentTypeError extends Error {
  constructor(
    readonly code: 'stale_version' | 'appointment_type_not_found' | 'appointment_type_exists',
  ) {
    super(code);
    this.name = 'AppointmentTypeError';
  }
}

const byName = new Intl.Collator('fr', { numeric: true });
/** Ignores case, but not accents: "Contrôle" and "Controle" may be told apart by the clinic. */
const sameName = (a: string, b: string) => a.toLocaleLowerCase('fr') === b.toLocaleLowerCase('fr');

/** The types that can be chosen, by name. */
export async function listAppointmentTypes(db: Db): Promise<AppointmentTypeView[]> {
  const types = await db
    .selectFrom('appointment_type')
    .select(['id', 'name', 'duration_minutes as durationMinutes', 'colour', 'version'])
    .where('deleted_at', 'is', null)
    .orderBy('id')
    .execute();
  return types.sort((a, b) => byName.compare(a.name, b.name));
}

/** Two types with the same name could not be told apart in the form. */
async function refuseSameName(ctx: WriteContext, name: string, id: string | null) {
  const types = await listAppointmentTypes(ctx.trx);
  if (types.some((type) => type.id !== id && sameName(type.name, name))) {
    throw new AppointmentTypeError('appointment_type_exists');
  }
}

async function currentVersion(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
): Promise<AppointmentTypeView> {
  const current = (await listAppointmentTypes(ctx.trx)).find((type) => type.id === id);
  if (!current) throw new AppointmentTypeError('appointment_type_not_found');
  if (current.version !== baseVersion) throw new AppointmentTypeError('stale_version');
  return current;
}

export async function addAppointmentType(
  ctx: WriteContext,
  input: AppointmentTypeData,
): Promise<void> {
  await refuseSameName(ctx, input.name, null);
  const values = {
    name: input.name,
    duration_minutes: input.durationMinutes,
    colour: input.colour,
  };
  const id = uuidv7(ctx.now.getTime());
  const meta = await syncedCreate(ctx, 'appointment_type', id, values);
  await ctx.trx
    .insertInto('appointment_type')
    .values({ id, ...values, ...meta })
    .execute();
}

export async function updateAppointmentType(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
  input: AppointmentTypeData,
): Promise<void> {
  const current = await currentVersion(ctx, id, baseVersion);
  await refuseSameName(ctx, input.name, id);
  const changes = {
    ...(input.name !== current.name && { name: input.name }),
    ...(input.durationMinutes !== current.durationMinutes && {
      duration_minutes: input.durationMinutes,
    }),
    ...(input.colour !== current.colour && { colour: input.colour }),
  };
  if (Object.keys(changes).length === 0) return;
  const meta = await syncedUpdate(ctx, 'appointment_type', id, baseVersion, changes);
  await ctx.trx
    .updateTable('appointment_type')
    .set({ ...changes, ...meta })
    .where('id', '=', id)
    .execute();
}

export async function removeAppointmentType(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
): Promise<void> {
  await currentVersion(ctx, id, baseVersion);
  const meta = await syncedDelete(ctx, 'appointment_type', id, baseVersion);
  await ctx.trx.updateTable('appointment_type').set(meta).where('id', '=', id).execute();
}
