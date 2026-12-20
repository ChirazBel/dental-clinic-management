import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { useTempDir } from '../test-utils';
import { KeystoreError, loadOrCreateDatabaseKey, type OsCredentialProtection } from './keystore';

/** Reversible fake of Electron safeStorage. */
function fakeOs(available = true, backend?: string): OsCredentialProtection {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (s) => Buffer.from(`enc:${s}`).reverse(),
    decryptString: (b) => Buffer.from(b).reverse().toString().replace(/^enc:/, ''),
    ...(backend ? { getSelectedStorageBackend: () => backend } : {}),
  };
}

describe('database keystore', () => {
  const tempDir = useTempDir();

  it('creates a random 256-bit key protected by the OS and reloads the same key', () => {
    const file = join(tempDir(), 'keystore.json');
    const first = loadOrCreateDatabaseKey({ file, os: fakeOs(), allowInsecureDevKey: false });
    expect(first.hex).toMatch(/^[0-9a-f]{64}$/);
    expect(first.protection).toBe('os');
    expect(readFileSync(file, 'utf8')).not.toContain(first.hex);
    const again = loadOrCreateDatabaseKey({ file, os: fakeOs(), allowInsecureDevKey: false });
    expect(again.hex).toBe(first.hex);
  });

  it('generates different keys for different installations', () => {
    const a = loadOrCreateDatabaseKey({
      file: join(tempDir(), 'k.json'),
      os: fakeOs(),
      allowInsecureDevKey: false,
    });
    const b = loadOrCreateDatabaseKey({
      file: join(tempDir(), 'k.json'),
      os: fakeOs(),
      allowInsecureDevKey: false,
    });
    expect(a.hex).not.toBe(b.hex);
  });

  it('refuses to run without OS protection unless explicitly in insecure dev mode', () => {
    const file = join(tempDir(), 'keystore.json');
    expect(() =>
      loadOrCreateDatabaseKey({ file, os: fakeOs(false), allowInsecureDevKey: false }),
    ).toThrow(KeystoreError);
    // Linux "basic_text" backend is not real protection.
    expect(() =>
      loadOrCreateDatabaseKey({ file, os: fakeOs(true, 'basic_text'), allowInsecureDevKey: false }),
    ).toThrow(KeystoreError);
    const dev = loadOrCreateDatabaseKey({ file, os: fakeOs(false), allowInsecureDevKey: true });
    expect(dev.protection).toBe('insecure-dev');
  });

  it('does not accept a development key once insecure mode is off', () => {
    const file = join(tempDir(), 'keystore.json');
    loadOrCreateDatabaseKey({ file, os: fakeOs(false), allowInsecureDevKey: true });
    expect(() =>
      loadOrCreateDatabaseKey({ file, os: fakeOs(), allowInsecureDevKey: false }),
    ).toThrowError(expect.objectContaining({ code: 'protection_mismatch' }));
  });

  it('refuses to mint a new key when the database exists but the key file is lost', () => {
    const dir = tempDir();
    const db = join(dir, 'clinic.db');
    writeFileSync(db, 'existing encrypted database');
    expect(() =>
      loadOrCreateDatabaseKey({
        file: join(dir, 'keystore.json'),
        os: fakeOs(),
        allowInsecureDevKey: false,
        existingDatabaseFile: db,
      }),
    ).toThrowError(expect.objectContaining({ code: 'key_missing_for_existing_database' }));
  });

  it('creates a key normally on first start, when no database exists yet', () => {
    const dir = tempDir();
    const key = loadOrCreateDatabaseKey({
      file: join(dir, 'keystore.json'),
      os: fakeOs(),
      allowInsecureDevKey: false,
      existingDatabaseFile: join(dir, 'clinic.db'),
    });
    expect(key.hex).toMatch(/^[0-9a-f]{64}$/);
  });
});
