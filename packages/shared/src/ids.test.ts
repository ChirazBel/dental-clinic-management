import { describe, expect, it } from 'vitest';
import { isUuid, uuidv7, uuidv7Timestamp } from './ids';

describe('uuidv7', () => {
  it('produces valid, unique RFC 9562 v7 identifiers', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => uuidv7()));
    expect(ids.size).toBe(1000);
    for (const id of ids) {
      expect(isUuid(id)).toBe(true);
      expect(id[14]).toBe('7');
    }
  });

  it('embeds and sorts by creation time', () => {
    const t = Date.UTC(2026, 11, 20, 10, 0, 0);
    const a = uuidv7(t);
    const b = uuidv7(t + 1);
    expect(uuidv7Timestamp(a)).toBe(t);
    expect(a < b).toBe(true);
  });
});
