import { describe, expect, it } from 'vitest';
import { TEST_KEY, useTestDatabase } from '../test-utils';
import { getSystemStatus } from './system-status';

describe('system status sent to the renderer', () => {
  const openDb = useTestDatabase();

  it('reports the key protection mode but never the key, even if one is passed by mistake', async () => {
    const { db } = await openDb();
    const contextWithKey = {
      appVersion: '0.1.0',
      deviceId: 'device-1',
      keyProtection: 'os' as const,
      hex: TEST_KEY,
      keyHex: TEST_KEY,
    };
    const status = await getSystemStatus(db, contextWithKey);
    expect(status.database.keyProtection).toBe('os');
    expect(JSON.stringify(status)).not.toContain(TEST_KEY);
    expect(Object.keys(status).sort()).toEqual(['appVersion', 'database', 'deviceId', 'sync']);
  });
});
