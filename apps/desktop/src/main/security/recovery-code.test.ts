import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createRecoveryKey,
  generateRecoveryCode,
  openWithRecoveryCode,
  parseRecoveryCode,
  pickConfirmationGroups,
  unwrapKey,
  wrapKey,
} from './recovery-code';

describe('recovery code', () => {
  it('has 5 groups of 6 Crockford base32 characters and is random', () => {
    const codes = new Set(Array.from({ length: 50 }, () => generateRecoveryCode()));
    expect(codes.size).toBe(50);
    for (const code of codes) {
      expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{6}-){4}[0-9A-HJKMNP-TV-Z]{6}$/);
      expect(parseRecoveryCode(code)).toEqual({ ok: true, canonical: code });
    }
  });

  it('accepts the code as people type it: case, spaces, O/0, I/L/1, Arabic-Indic digits', () => {
    const code = generateRecoveryCode();
    const typed = ` ${code.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l')} `;
    expect(parseRecoveryCode(typed)).toEqual({ ok: true, canonical: code });
    const arabicDigits = code.replace(/[0-9]/g, (d) => String.fromCharCode(0x0660 + Number(d)));
    expect(parseRecoveryCode(arabicDigits)).toEqual({ ok: true, canonical: code });
  });

  it('detects a typo and says which group is wrong', () => {
    const code = generateRecoveryCode();
    const chars = code.split('');
    const i = 8; // inside group 2
    chars[i] = chars[i] === 'A' ? 'B' : 'A';
    expect(parseRecoveryCode(chars.join(''))).toEqual({ ok: false, error: 'checksum', group: 2 });
    expect(parseRecoveryCode('too short')).toEqual({ ok: false, error: 'invalid_format' });
  });

  it('wraps the backup master key so that only the right code opens it', async () => {
    const key = await createRecoveryKey('key-1');
    const stored = { keyId: key.keyId, kdf: key.kdf, wrappedBmk: key.wrappedBmk };
    expect(JSON.stringify(stored)).not.toContain(key.code);
    expect(JSON.stringify(stored)).not.toContain(key.bmk.toString('base64'));
    expect((await openWithRecoveryCode(key.code.toLowerCase(), stored))?.equals(key.bmk)).toBe(
      true,
    );
    expect(await openWithRecoveryCode(generateRecoveryCode(), stored)).toBeNull();
    // Bound to its key id: the wrapped key cannot be replayed under another id.
    expect(await openWithRecoveryCode(key.code, { ...stored, keyId: 'key-2' })).toBeNull();
  });

  it('keeps the same master key when the code is rotated', async () => {
    const first = await createRecoveryKey('key-1');
    const rotated = await createRecoveryKey('key-2', first.bmk);
    expect(rotated.code).not.toBe(first.code);
    expect(rotated.bmk.equals(first.bmk)).toBe(true);
  });

  it('detects any modification of the wrapped key', () => {
    const kek = randomBytes(32);
    const bmk = randomBytes(32);
    const wrapped = wrapKey(kek, bmk, 'k');
    const flipped = Buffer.from(wrapped.ciphertext, 'base64');
    flipped[0]! ^= 1;
    expect(unwrapKey(kek, { ...wrapped, ciphertext: flipped.toString('base64') }, 'k')).toBeNull();
    expect(unwrapKey(randomBytes(32), wrapped, 'k')).toBeNull();
    expect(unwrapKey(kek, wrapped, 'k')?.equals(bmk)).toBe(true);
  });

  it('asks for two different groups to confirm', () => {
    for (let i = 0; i < 50; i++) {
      const [a, b] = pickConfirmationGroups();
      expect(a).toBeLessThan(b);
      expect(a).toBeGreaterThanOrEqual(1);
      expect(b).toBeLessThanOrEqual(5);
    }
  });
});
