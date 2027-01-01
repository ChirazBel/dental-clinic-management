/** Preferences of a user, with the notation of teeth (T4.8). Synthetic data only. */
import { join } from 'node:path';
import Sqlite from 'better-sqlite3-multiple-ciphers';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { describe, expect, it } from 'vitest';
import { keyConnection, openDatabase } from '../db/connection';
import { bundledMigrationProvider } from '../db/migrations';
import { TEST_KEY, useTempDir, useTestDatabase } from '../test-utils';
import { createUser } from './accounts';
import { DeviceContext } from './device';
import { updatePreferences } from './preferences';
import type { WriteContext } from './synced-write';
import { getUserPreferences, setUserPreferences } from './user-preferences';

describe('user preferences', () => {
  const openDb = useTestDatabase();

  async function setup() {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    const write = <T>(fn: (w: WriteContext) => Promise<T>) =>
      db.transaction().execute((trx) => fn({ trx, device, userId: null, now: new Date() }));
    const user = (username: string) =>
      write((w) =>
        createUser(w, {
          username,
          displayName: username,
          password: 'olivier-sable-nuage',
          roles: ['dentist'],
          mustChangePassword: false,
        }),
      );
    return {
      db,
      first: await user('premier'),
      second: await user('second'),
      set: (id: string, patch: unknown) => write((w) => setUserPreferences(w, id, patch)),
    };
  }

  it('number teeth in FDI until the user chooses, each for themselves', async () => {
    const c = await setup();
    await updatePreferences(c.db, { language: 'ar' });
    const initial = { language: 'ar', theme: 'system', toothNotation: 'fdi' };
    expect(await getUserPreferences(c.db, c.first)).toEqual(initial);
    const chosen = { ...initial, toothNotation: 'palmer' };
    expect(await c.set(c.first, { toothNotation: 'palmer' })).toEqual(chosen);
    expect(await getUserPreferences(c.db, c.first)).toEqual(chosen);
    expect(await getUserPreferences(c.db, c.second)).toEqual(initial);
    // Another change leaves it alone, and an empty one changes nothing.
    expect(await c.set(c.first, { theme: 'dark' })).toEqual({ ...chosen, theme: 'dark' });
    expect(await c.set(c.first, { toothNotation: 'universal' })).toMatchObject({ theme: 'dark' });
    await c.set(c.first, {});
    const events = await c.db
      .selectFrom('sync_outbox')
      .select('operation')
      .where('entity_type', '=', 'user_preference')
      .execute();
    expect(events.map((e) => e.operation)).toEqual(['create', 'update', 'update']);
  });

  it('refuse another notation, which the workstation does not have either', async () => {
    const c = await setup();
    await expect(c.set(c.first, { toothNotation: 'other' })).rejects.toThrow();
    await expect(c.set(c.first, { other: 1 })).rejects.toThrow();
    await expect(updatePreferences(c.db, { toothNotation: 'fdi' })).rejects.toThrow();
    await c.set(c.first, {});
    await expect(
      c.db
        .updateTable('user_preference')
        .set({ tooth_notation: 'other' as never })
        .execute(),
    ).rejects.toThrow('CHECK');
  });
});

describe('migration 0020', () => {
  const tempDir = useTempDir();

  it('keeps the preferences of existing users, with FDI numbers', async () => {
    const file = join(tempDir(), 'clinic.db');
    const raw = new Sqlite(file);
    keyConnection(raw, TEST_KEY);
    const old = new Kysely({ dialect: new SqliteDialect({ database: raw }) });
    const { error } = await new Migrator({
      db: old,
      provider: bundledMigrationProvider,
    }).migrateTo('0019_clinical_exam');
    expect(error).toBeUndefined();
    const id = '01900000-0000-7000-8000-0000000000a1';
    raw.pragma('foreign_keys = off');
    raw.exec(`insert into user_preference (user_id, language, theme, version, created_at,
      updated_at, origin_device_id, last_hlc)
      values ('${id}', 'en', 'dark', 3, '2026-12-20', '2026-12-20', 'd', 'h')`);
    raw.exec('pragma foreign_keys = on');
    await old.destroy();
    const { db, close } = await openDatabase({ file, keyHex: TEST_KEY });
    try {
      expect(await getUserPreferences(db, id)).toEqual({
        ...{ language: 'en', theme: 'dark', toothNotation: 'fdi' },
      });
    } finally {
      await close();
    }
  });
});
