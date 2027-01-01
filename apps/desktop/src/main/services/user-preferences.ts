/**
 * Per-user interface preferences (language, theme, tooth notation), synchronised so they follow the
 * user to other workstations. Until a user chooses, the workstation defaults apply
 * (./preferences.ts), which are also what the setup and login screens use, and teeth are numbered
 * in FDI.
 */
import type { Kysely, Transaction } from 'kysely';
import {
  DEFAULT_TOOTH_NOTATION,
  UserPreferencesPatchSchema,
  UserPreferencesSchema,
  type UserPreferences,
} from '../../shared/ipc';
import type { Database } from '../db/schema';
import { getPreferences } from './preferences';
import { syncedCreate, syncedUpdate, type WriteContext } from './synced-write';

export async function getUserPreferences(
  db: Kysely<Database> | Transaction<Database>,
  userId: string,
): Promise<UserPreferences> {
  const row = await db
    .selectFrom('user_preference')
    .select(['language', 'theme', 'tooth_notation as toothNotation'])
    .where('user_id', '=', userId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (row) return UserPreferencesSchema.parse(row);
  return { ...(await getPreferences(db)), toothNotation: DEFAULT_TOOTH_NOTATION };
}

export async function setUserPreferences(
  ctx: WriteContext,
  userId: string,
  patch: unknown,
): Promise<UserPreferences> {
  const { language, theme, toothNotation } = UserPreferencesPatchSchema.parse(patch);
  const changes = {
    ...(language !== undefined && { language }),
    ...(theme !== undefined && { theme }),
    ...(toothNotation !== undefined && { tooth_notation: toothNotation }),
  };
  const before = await getUserPreferences(ctx.trx, userId);
  const row = await ctx.trx
    .selectFrom('user_preference')
    .select('version')
    .where('user_id', '=', userId)
    .executeTakeFirst();
  if (!row) {
    const values = {
      language: before.language,
      theme: before.theme,
      tooth_notation: before.toothNotation,
      ...changes,
    };
    const meta = await syncedCreate(ctx, 'user_preference', userId, values);
    await ctx.trx
      .insertInto('user_preference')
      .values({ user_id: userId, ...values, ...meta })
      .execute();
  } else {
    if (Object.keys(changes).length === 0) return before;
    const meta = await syncedUpdate(ctx, 'user_preference', userId, row.version, changes);
    await ctx.trx
      .updateTable('user_preference')
      .set({ ...changes, ...meta })
      .where('user_id', '=', userId)
      .execute();
  }
  return getUserPreferences(ctx.trx, userId);
}
