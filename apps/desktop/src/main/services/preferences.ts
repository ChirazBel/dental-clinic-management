import { DEFAULT_LANGUAGE } from '@dcm/i18n';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from '../db/schema';
import {
  UiPreferencesPatchSchema,
  UiPreferencesSchema,
  type UiPreferences,
} from '../../shared/ipc';

/**
 * Interface preferences of this workstation.
 *
 * Until user accounts exist (Phase 2) these are workstation defaults, also used on the
 * login screen. Phase 2 stores the same preferences per user and keeps these as defaults.
 * Preferences are device-local and are not synchronised.
 */
const KEY = 'ui.preferences';

export const DEFAULT_PREFERENCES: UiPreferences = { language: DEFAULT_LANGUAGE, theme: 'system' };

export async function getPreferences(
  db: Kysely<Database> | Transaction<Database>,
): Promise<UiPreferences> {
  const row = await db
    .selectFrom('app_setting')
    .select('value')
    .where('key', '=', KEY)
    .executeTakeFirst();
  if (!row) return DEFAULT_PREFERENCES;
  const parsed = UiPreferencesSchema.safeParse({
    ...DEFAULT_PREFERENCES,
    ...(JSON.parse(row.value) as object),
  });
  return parsed.success ? parsed.data : DEFAULT_PREFERENCES;
}

export async function updatePreferences(
  db: Kysely<Database>,
  patch: unknown,
  now: Date = new Date(),
): Promise<UiPreferences> {
  const validPatch = UiPreferencesPatchSchema.parse(patch);
  return db.transaction().execute(async (trx) => {
    const current = await getPreferences(trx);
    const next = UiPreferencesSchema.parse({ ...current, ...validPatch });
    await trx
      .insertInto('app_setting')
      .values({ key: KEY, value: JSON.stringify(next), updated_at: now.toISOString() })
      .onConflict((oc) =>
        oc
          .column('key')
          .doUpdateSet({ value: JSON.stringify(next), updated_at: now.toISOString() }),
      )
      .execute();
    return next;
  });
}
