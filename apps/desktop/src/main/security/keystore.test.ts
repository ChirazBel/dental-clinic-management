import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { useTempDir } from '../test-utils';
import { KeystoreError, loadOrCreateDatabaseKey, type OsCredentialProtection } from './keystore';

/**
 * Reversible fake of Electron's asynchronous safeStorage API. `generation` simulates an OS
 * key rotation: ciphertext from an older generation still decrypts but asks to be re-encrypted,
 * like Electron's `shouldReEncrypt`.
 */
function fakeOs(
  options: {
    available?: boolean;
    backend?: string;
    generation?: number;
    failEncrypt?: boolean;
  } = {},
): OsCredentialProtection & { encryptCalls: number } {
  const generation = options.generation ?? 1;
  const os = {
    encryptCalls: 0,
    isAsyncEncryptionAvailable: () => Promise.resolve(options.available ?? true),
    encryptStringAsync: (s: string) => {
      os.encryptCalls += 1;
      if (options.failEncrypt) return Promise.reject(new Error('os failure'));
      return Promise.resolve(Buffer.from(`g${generation}:${s}`).reverse());
    },
    decryptStringAsync: (b: Buffer) => {
      const text = Buffer.from(b).reverse().toString();
      const match = /^g(\d+):(.*)$/.exec(text);
      if (!match) return Promise.reject(new Error('cannot decrypt'));
      return Promise.resolve({
        shouldReEncrypt: Number(match[1]) < generation,
        result: match[2]!,
      });
    },
    ...(options.backend ? { getSelectedStorageBackend: () => options.backend! } : {}),
  };
  return os;
}

describe('database keystore', () => {
  const tempDir = useTempDir();

  it('creates a random 256-bit key protected by the OS and reloads the same key', async () => {
    const file = join(tempDir(), 'keystore.json');
    const first = await loadOrCreateDatabaseKey({ file, os: fakeOs(), allowInsecureDevKey: false });
    expect(first.hex).toMatch(/^[0-9a-f]{64}$/);
    expect(first.protection).toBe('os');
    expect(first.rewrap).toBe('none');
    expect(readFileSync(file, 'utf8')).not.toContain(first.hex);
    const again = await loadOrCreateDatabaseKey({ file, os: fakeOs(), allowInsecureDevKey: false });
    expect(again.hex).toBe(first.hex);
  });

  it('generates different keys for different installations', async () => {
    const a = await loadOrCreateDatabaseKey({
      file: join(tempDir(), 'k.json'),
      os: fakeOs(),
      allowInsecureDevKey: false,
    });
    const b = await loadOrCreateDatabaseKey({
      file: join(tempDir(), 'k.json'),
      os: fakeOs(),
      allowInsecureDevKey: false,
    });
    expect(a.hex).not.toBe(b.hex);
  });

  it('refuses to run without OS protection unless explicitly in insecure dev mode', async () => {
    const file = join(tempDir(), 'keystore.json');
    await expect(
      loadOrCreateDatabaseKey({
        file,
        os: fakeOs({ available: false }),
        allowInsecureDevKey: false,
      }),
    ).rejects.toThrow(KeystoreError);
    // Linux "basic_text" backend is not real protection.
    await expect(
      loadOrCreateDatabaseKey({
        file,
        os: fakeOs({ backend: 'basic_text' }),
        allowInsecureDevKey: false,
      }),
    ).rejects.toMatchObject({ code: 'os_protection_unavailable' });
    const dev = await loadOrCreateDatabaseKey({
      file,
      os: fakeOs({ available: false }),
      allowInsecureDevKey: true,
    });
    expect(dev.protection).toBe('insecure-dev');
  });

  it('does not accept a development key once insecure mode is off', async () => {
    const file = join(tempDir(), 'keystore.json');
    await loadOrCreateDatabaseKey({
      file,
      os: fakeOs({ available: false }),
      allowInsecureDevKey: true,
    });
    await expect(
      loadOrCreateDatabaseKey({ file, os: fakeOs(), allowInsecureDevKey: false }),
    ).rejects.toMatchObject({ code: 'protection_mismatch' });
  });

  it('refuses to mint a new key when the database exists but the key file is lost', async () => {
    const dir = tempDir();
    const db = join(dir, 'clinic.db');
    writeFileSync(db, 'existing encrypted database');
    await expect(
      loadOrCreateDatabaseKey({
        file: join(dir, 'keystore.json'),
        os: fakeOs(),
        allowInsecureDevKey: false,
        existingDatabaseFile: db,
      }),
    ).rejects.toMatchObject({ code: 'key_missing_for_existing_database' });
  });

  it('creates a key normally on first start, when no database exists yet', async () => {
    const dir = tempDir();
    const key = await loadOrCreateDatabaseKey({
      file: join(dir, 'keystore.json'),
      os: fakeOs(),
      allowInsecureDevKey: false,
      existingDatabaseFile: join(dir, 'clinic.db'),
    });
    expect(key.hex).toMatch(/^[0-9a-f]{64}$/);
  });

  describe('migration to the asynchronous safeStorage API', () => {
    it('reads a key file written before the migration (same version-1 format)', async () => {
      // Exactly what the previous synchronous build wrote: { version, protection, data }.
      const file = join(tempDir(), 'keystore.json');
      const hex = '0123456789abcdef'.repeat(4);
      const legacy = (await fakeOs().encryptStringAsync(hex)).toString('base64');
      writeFileSync(file, JSON.stringify({ version: 1, protection: 'os', data: legacy }));
      const key = await loadOrCreateDatabaseKey({ file, os: fakeOs(), allowInsecureDevKey: false });
      expect(key).toEqual({ hex, protection: 'os', rewrap: 'none' });
    });

    it('re-encrypts the key when the OS asks for it, keeping the same key', async () => {
      const file = join(tempDir(), 'keystore.json');
      const created = await loadOrCreateDatabaseKey({
        file,
        os: fakeOs({ generation: 1 }),
        allowInsecureDevKey: false,
      });
      const before = readFileSync(file, 'utf8');
      const rotated = await loadOrCreateDatabaseKey({
        file,
        os: fakeOs({ generation: 2 }),
        allowInsecureDevKey: false,
      });
      expect(rotated).toEqual({ hex: created.hex, protection: 'os', rewrap: 'done' });
      const after = readFileSync(file, 'utf8');
      expect(after).not.toBe(before);
      expect(after).not.toContain(created.hex);
      // The rewritten file opens without a further re-encryption request.
      const reloaded = await loadOrCreateDatabaseKey({
        file,
        os: fakeOs({ generation: 2 }),
        allowInsecureDevKey: false,
      });
      expect(reloaded).toEqual({ hex: created.hex, protection: 'os', rewrap: 'none' });
    });

    it('keeps the previous key file when re-encryption fails', async () => {
      const file = join(tempDir(), 'keystore.json');
      const created = await loadOrCreateDatabaseKey({
        file,
        os: fakeOs({ generation: 1 }),
        allowInsecureDevKey: false,
      });
      const before = readFileSync(file, 'utf8');
      const key = await loadOrCreateDatabaseKey({
        file,
        os: fakeOs({ generation: 2, failEncrypt: true }),
        allowInsecureDevKey: false,
      });
      expect(key).toEqual({ hex: created.hex, protection: 'os', rewrap: 'failed' });
      expect(readFileSync(file, 'utf8')).toBe(before);
    });

    it('reports an OS decryption failure as a code, without minting a new key', async () => {
      const file = join(tempDir(), 'keystore.json');
      writeFileSync(file, JSON.stringify({ version: 1, protection: 'os', data: 'AAAA' }));
      const before = readFileSync(file, 'utf8');
      await expect(
        loadOrCreateDatabaseKey({ file, os: fakeOs(), allowInsecureDevKey: false }),
      ).rejects.toMatchObject({
        code: 'os_decrypt_failed',
        message: expect.not.stringContaining('os failure'),
      });
      expect(readFileSync(file, 'utf8')).toBe(before);
    });

    it('never writes a key file that does not decrypt back to the key', async () => {
      const file = join(tempDir(), 'keystore.json');
      const broken = fakeOs();
      broken.decryptStringAsync = () => Promise.resolve({ shouldReEncrypt: false, result: 'x' });
      await expect(
        loadOrCreateDatabaseKey({ file, os: broken, allowInsecureDevKey: false }),
      ).rejects.toMatchObject({ code: 'os_decrypt_failed' });
      expect(() => readFileSync(file)).toThrow();
    });
  });

  it('never puts the key in error messages', async () => {
    const file = join(tempDir(), 'keystore.json');
    const hex = 'f'.repeat(63) + 'g'; // invalid: one character out of range
    writeFileSync(file, JSON.stringify({ version: 1, protection: 'insecure-dev', data: hex }));
    const error = await loadOrCreateDatabaseKey({
      file,
      os: fakeOs({ available: false }),
      allowInsecureDevKey: true,
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'corrupt_key_file' });
    expect(String((error as Error).message)).not.toContain(hex);
  });
});
