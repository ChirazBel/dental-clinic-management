import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../test-utils';
import { DEFAULT_PREFERENCES, getPreferences, updatePreferences } from './preferences';

describe('preferences', () => {
  const openDb = useTestDatabase();

  it('defaults to French and the system theme', async () => {
    const { db } = await openDb();
    expect(await getPreferences(db)).toEqual(DEFAULT_PREFERENCES);
    expect(DEFAULT_PREFERENCES.language).toBe('fr');
  });

  it('persists partial updates', async () => {
    const { db } = await openDb();
    await updatePreferences(db, { language: 'ar' });
    await updatePreferences(db, { theme: 'dark' });
    expect(await getPreferences(db)).toEqual({ language: 'ar', theme: 'dark' });
  });

  it('rejects invalid input from the renderer', async () => {
    const { db } = await openDb();
    await expect(updatePreferences(db, { language: 'de' })).rejects.toThrow();
    await expect(updatePreferences(db, { theme: 'dark', extra: 1 })).rejects.toThrow();
    await expect(updatePreferences(db, 'ar')).rejects.toThrow();
    expect(await getPreferences(db)).toEqual(DEFAULT_PREFERENCES);
  });
});
