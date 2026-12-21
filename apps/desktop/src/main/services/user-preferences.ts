/**
 * Per-user interface preferences (language, theme), synchronised so they follow the user to
 * other workstations. Until a user chooses, the workstation defaults apply
 * (./preferences.ts), which are also what the setup and login screens use.
 */
import type { Kysely, Transaction } from 'kysely';
import {
  UiPreferencesPatchSchema,
  UiPreferencesSchema,
  type UiPreferences,
} from '../../shared/ipc';
import type { Database } from '../db/schema';
import { getPreferences } from './preferences';
import { syncedCreate, syncedUpdate, type WriteContext } from './synced-write';

export async function getUserPreferences(
  db: Kysely<Database> | Transaction<Database>,
  userId: string,
): Promise<UiPreferences> {
  const row = await db
    .selectFrom('user_preference')
    .select(['language', 'theme'])
    .where('user_id', '=', userId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (row) return UiPreferencesSchema.parse(row);
  return getPreferences(db);
}

export async function setUserPreferences(
  ctx: WriteContext,
  userId: string,
  patch: unknown,
): Promise<UiPreferences> {
  const valid = UiPreferencesPatchSchema.parse(patch);
  const next = UiPreferencesSchema.parse({
    ...(await getUserPreferences(ctx.trx, userId)),
    ...valid,
  });
  const row = await ctx.trx
    .selectFrom('user_preference')
    .select('version')
    .where('user_id', '=', userId)
    .executeTakeFirst();
  if (!row) {
    const meta = await syncedCreate(ctx, 'user_preference', userId, { ...next });
    await ctx.trx
      .insertInto('user_preference')
      .values({ user_id: userId, ...next, ...meta })
      .execute();
  } else {
    const changes = Object.fromEntries(
      Object.entries(valid).filter(([, v]) => v !== undefined),
    ) as Partial<UiPreferences>;
    if (Object.keys(changes).length === 0) return next;
    const meta = await syncedUpdate(ctx, 'user_preference', userId, row.version, changes);
    await ctx.trx
      .updateTable('user_preference')
      .set({ ...changes, ...meta })
      .where('user_id', '=', userId)
      .execute();
  }
  return next;
}
