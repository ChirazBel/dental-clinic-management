import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { recoveryReasonFor } from '../startup-checks';
import {
  chromiumOs,
  macMockKeychainProvider,
  posixFallbackProvider,
  secretProvider,
} from '../test-fixtures/chromium-os';
import { fakeOs, useTempDir } from '../test-utils';
import {
  KeystoreError,
  loadOrCreateDatabaseKey,
  readDatabaseKey,
  writeProtectedKeyFile,
} from './keystore';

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
      // The protection probe already fails its round trip (T2.33).
      await expect(
        loadOrCreateDatabaseKey({ file, os: broken, allowInsecureDevKey: false }),
      ).rejects.toMatchObject({ code: 'os_protection_unavailable', reason: 'roundtrip_failed' });
      expect(() => readFileSync(file)).toThrow();

      // The probe passes but the key's own read-back does not.
      const flaky = fakeOs();
      const decrypt = flaky.decryptStringAsync;
      let calls = 0;
      flaky.decryptStringAsync = async (b) => {
        calls += 1;
        return calls === 1 ? decrypt(b) : { shouldReEncrypt: false, result: 'x' };
      };
      await expect(
        loadOrCreateDatabaseKey({ file, os: flaky, allowInsecureDevKey: false }),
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

  it('writes a key file for a given key that loads back, refusing invalid keys', async () => {
    const dir = tempDir();
    const file = join(dir, 'staged.json');
    const hex = 'cd'.repeat(32);
    expect(
      await writeProtectedKeyFile({ file, os: fakeOs(), allowInsecureDevKey: false, hex }),
    ).toBe('os');
    expect(readFileSync(file, 'utf8')).not.toContain(hex);
    const loaded = await loadOrCreateDatabaseKey({
      file,
      os: fakeOs(),
      allowInsecureDevKey: false,
    });
    expect(loaded.hex).toBe(hex);
    await expect(
      writeProtectedKeyFile({ file, os: fakeOs(), allowInsecureDevKey: false, hex: 'zz' }),
    ).rejects.toMatchObject({ code: 'corrupt_key_file' });
    await expect(
      writeProtectedKeyFile({
        file: join(dir, 'other.json'),
        os: fakeOs({ available: false }),
        allowInsecureDevKey: false,
        hex,
      }),
    ).rejects.toMatchObject({ code: 'os_protection_unavailable' });
  });

  describe('fallback key providers whose key is published (T2.33)', () => {
    const gnomeLocked = () =>
      chromiumOs({ providers: [posixFallbackProvider()], backend: 'gnome_libsecret' });
    const kwalletSwitch = () =>
      chromiumOs({ providers: [posixFallbackProvider()], backend: 'kwallet6' });
    const macMock = () => chromiumOs({ providers: [macMockKeychainProvider()] });

    it('first-run key creation writes no key file under any of them', async () => {
      for (const [os, platform] of [
        [gnomeLocked(), 'linux'],
        [kwalletSwitch(), 'linux'],
        [macMock(), 'darwin'],
      ] as const) {
        const file = join(tempDir(), 'keystore.json');
        // Packaged rules: no unprotected development key is allowed.
        await expect(
          loadOrCreateDatabaseKey({ file, os, allowInsecureDevKey: false, platform }),
        ).rejects.toMatchObject({ code: 'os_protection_unavailable', reason: 'public_key' });
        expect(existsSync(file)).toBe(false);
      }
    });

    it('backup restoration writes no key file under them', async () => {
      const file = join(tempDir(), 'staged.json');
      await expect(
        writeProtectedKeyFile({
          file,
          os: macMock(),
          allowInsecureDevKey: false,
          hex: 'cd'.repeat(32),
          platform: 'darwin',
        }),
      ).rejects.toMatchObject({ code: 'os_protection_unavailable', reason: 'public_key' });
      await expect(
        writeProtectedKeyFile({
          file,
          os: gnomeLocked(),
          allowInsecureDevKey: false,
          hex: 'cd'.repeat(32),
          platform: 'linux',
        }),
      ).rejects.toMatchObject({ code: 'os_protection_unavailable', reason: 'public_key' });
      expect(existsSync(file)).toBe(false);
    });

    it('an existing key is not read through them: a fatal stop, never recovery or restore', async () => {
      const file = join(tempDir(), 'keystore.json');
      const strong = secretProvider('v10');
      await loadOrCreateDatabaseKey({
        file,
        os: chromiumOs({ providers: [strong] }),
        allowInsecureDevKey: false,
        platform: 'darwin',
      });
      const before = readFileSync(file, 'utf8');
      // The mock keychain could not decrypt the real key anyway; the point is the code.
      const error = await loadOrCreateDatabaseKey({
        file,
        os: chromiumOs({ providers: [macMockKeychainProvider()] }),
        allowInsecureDevKey: false,
        platform: 'darwin',
      }).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'os_protection_unavailable', reason: 'public_key' });
      expect(recoveryReasonFor(error)).toBeNull();
      expect(readFileSync(file, 'utf8')).toBe(before);
    });

    it('a key file already wrapped by a published key is never used, even by a real keyring', async () => {
      // Written by an earlier launch under the Posix fallback; the keyring is now unlocked and
      // Chromium's key ring would still decrypt v10.
      const file = join(tempDir(), 'keystore.json');
      const hex = 'ab'.repeat(32);
      const weak = chromiumOs({ providers: [posixFallbackProvider()] });
      const data = (await weak.encryptStringAsync(hex)).toString('base64');
      writeFileSync(file, JSON.stringify({ version: 1, protection: 'os', data }));
      const before = readFileSync(file, 'utf8');
      const unlocked = chromiumOs({
        providers: [secretProvider('v11'), posixFallbackProvider()],
        backend: 'gnome_libsecret',
      });
      const error = await loadOrCreateDatabaseKey({
        file,
        os: unlocked,
        allowInsecureDevKey: false,
        platform: 'linux',
      }).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'weak_key_protection', reason: 'public_key' });
      // It has been readable by anyone: recovery (restore with a new key), not a silent rewrap.
      expect(recoveryReasonFor(error)).toBe('key_unavailable');
      expect(readFileSync(file, 'utf8')).toBe(before);
      // The first-run verification process refuses it too.
      await expect(
        readDatabaseKey({ file, os: unlocked, allowInsecureDevKey: false, platform: 'linux' }),
      ).rejects.toMatchObject({ code: 'weak_key_protection' });
      // The error never carries the key.
      expect(String((error as Error).message)).not.toContain(hex);
    });

    it('key re-wrapping never replaces the key file with a weakly wrapped one', async () => {
      const file = join(tempDir(), 'keystore.json');
      const v11 = secretProvider('v11');
      await loadOrCreateDatabaseKey({
        file,
        os: chromiumOs({ providers: [v11], backend: 'gnome_libsecret' }),
        allowInsecureDevKey: false,
        platform: 'linux',
      });
      const before = readFileSync(file, 'utf8');
      // The OS asks for re-encryption (preferred provider v12); the probe is encrypted by v12,
      // the key itself by the Posix fallback (the provider changed between the two calls).
      const os = chromiumOs({
        providers: [secretProvider('v12'), v11, posixFallbackProvider()],
        encryptWith: (call) => (call === 0 ? 'v12' : 'v10'),
        backend: 'gnome_libsecret',
      });
      const key = await loadOrCreateDatabaseKey({
        file,
        os,
        allowInsecureDevKey: false,
        platform: 'linux',
      });
      expect(key.rewrap).toBe('failed');
      expect(readFileSync(file, 'utf8')).toBe(before);
    });

    it('a provider that turns weak after the probe cannot get a new key file written', async () => {
      const file = join(tempDir(), 'keystore.json');
      const os = chromiumOs({
        providers: [secretProvider('v11'), posixFallbackProvider()],
        encryptWith: (call) => (call === 0 ? 'v11' : 'v10'),
        backend: 'gnome_libsecret',
      });
      await expect(
        loadOrCreateDatabaseKey({ file, os, allowInsecureDevKey: false, platform: 'linux' }),
      ).rejects.toMatchObject({ code: 'os_protection_unavailable', reason: 'public_key' });
      expect(existsSync(file)).toBe(false);
    });

    it('development builds fall back only when explicitly allowed, and label the key as such', async () => {
      const file = join(tempDir(), 'keystore.json');
      const key = await loadOrCreateDatabaseKey({
        file,
        os: macMock(),
        allowInsecureDevKey: true,
        platform: 'darwin',
      });
      expect(key.protection).toBe('insecure-dev');
      expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ protection: 'insecure-dev' });
    });
  });
});
