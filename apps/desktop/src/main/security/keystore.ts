/**
 * Database encryption key management.
 *
 * Each installation generates a random 256-bit key on first start. The key is stored in a
 * small file inside the user-data directory, itself encrypted with the operating system's
 * credential protection (Electron safeStorage: DPAPI on Windows, Keychain on macOS).
 * Copying the database and the key file to another computer or user account is therefore
 * not enough to read the data.
 *
 * Losing the key means losing the local database. Recovery relies on encrypted backups and
 * on re-synchronisation from the clinic server (see docs/SECURITY_REVIEW.md).
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * The subset of Electron's safeStorage used here, injectable for tests.
 *
 * Only the asynchronous API is used. The synchronous encryptString/decryptString functions
 * are deprecated since Electron 45; Electron documents that data written by the synchronous
 * encryptString can be read by decryptStringAsync, so key files created by earlier builds
 * keep working (verified by the E2E test on Windows and macOS).
 */
export interface OsCredentialProtection {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plainText: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<{ shouldReEncrypt: boolean; result: string }>;
  /** Linux only in Electron; returns e.g. 'basic_text' when no real secret store exists. */
  getSelectedStorageBackend?: () => string;
}

export type KeyProtection = 'os' | 'insecure-dev';

export interface DatabaseKey {
  /** 64 hexadecimal characters (256 bits). Never logged, never sent to the renderer. */
  hex: string;
  protection: KeyProtection;
  /**
   * Outcome of a re-encryption requested by the OS (key rotation or a stronger protection
   * level). 'failed' is not fatal: the previous, still valid key file is kept.
   */
  rewrap: 'none' | 'done' | 'failed';
}

export class KeystoreError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'os_protection_unavailable'
      | 'corrupt_key_file'
      | 'protection_mismatch'
      | 'key_missing_for_existing_database'
      | 'os_decrypt_failed',
  ) {
    super(message);
    this.name = 'KeystoreError';
  }
}

interface KeyFile {
  version: 1;
  protection: KeyProtection;
  /** base64 of the safeStorage ciphertext, or the hex key itself for insecure-dev. */
  data: string;
}

const KEY_RE = /^[0-9a-f]{64}$/;

export interface KeystoreOptions {
  file: string;
  os: OsCredentialProtection;
  /**
   * Allow a plaintext key file when the OS cannot protect it. Only for development and
   * automated tests on machines without a credential store; never enabled in packaged builds.
   */
  allowInsecureDevKey: boolean;
  /**
   * The database the key is for. If it already exists while the key file does not, the key
   * was lost: generating a new key would only produce a key that cannot open it, and would
   * hide the real problem. Startup must stop and point to recovery from backup instead.
   */
  existingDatabaseFile?: string;
}

/** True when the OS can really protect a key (not Linux's hard-coded `basic_text` fallback). */
export async function osProtectionUsable(os: OsCredentialProtection): Promise<boolean> {
  if (!(await os.isAsyncEncryptionAvailable())) return false;
  // On Linux without a keyring Electron falls back to a hard-coded password: not real protection.
  const backend = os.getSelectedStorageBackend?.();
  return backend === undefined || backend !== 'basic_text';
}

function atomicWrite(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  renameSync(tmp, file);
}

/** Decrypts with the OS; any failure becomes a code without the underlying message. */
async function osDecrypt(
  os: OsCredentialProtection,
  data: string,
): Promise<{ shouldReEncrypt: boolean; result: string }> {
  try {
    return await os.decryptStringAsync(Buffer.from(data, 'base64'));
  } catch {
    throw new KeystoreError('The OS could not decrypt the key file', 'os_decrypt_failed');
  }
}

/**
 * Re-encrypts the key when the OS asks for it. The new ciphertext is decrypted again and
 * compared before the file is replaced, and the replacement is atomic, so a failure at any
 * point leaves the previous, working key file in place.
 */
async function rewrapKey(os: OsCredentialProtection, file: string, hex: string): Promise<boolean> {
  try {
    const data = (await os.encryptStringAsync(hex)).toString('base64');
    const check = await os.decryptStringAsync(Buffer.from(data, 'base64'));
    if (check.result !== hex) return false;
    const keyFile: KeyFile = { version: 1, protection: 'os', data };
    atomicWrite(file, JSON.stringify(keyFile));
    return true;
  } catch {
    return false;
  }
}

/** Reads and decrypts an existing key file. Never creates or rewrites anything. */
async function readKeyFile(
  file: string,
  os: OsCredentialProtection,
  allowInsecureDevKey: boolean,
  usable: boolean,
): Promise<{ hex: string; protection: KeyProtection; shouldReEncrypt: boolean }> {
  let parsed: KeyFile;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as KeyFile;
  } catch {
    throw new KeystoreError('Key file is not valid JSON', 'corrupt_key_file');
  }
  if (parsed.version !== 1 || typeof parsed.data !== 'string') {
    throw new KeystoreError('Unsupported key file', 'corrupt_key_file');
  }
  let hex: string;
  let shouldReEncrypt = false;
  if (parsed.protection === 'os') {
    if (!usable) {
      throw new KeystoreError(
        'Key is OS-protected but OS protection is unavailable',
        'os_protection_unavailable',
      );
    }
    ({ result: hex, shouldReEncrypt } = await osDecrypt(os, parsed.data));
  } else if (parsed.protection === 'insecure-dev') {
    if (!allowInsecureDevKey) {
      throw new KeystoreError('Refusing an unprotected development key', 'protection_mismatch');
    }
    hex = parsed.data;
  } else {
    throw new KeystoreError('Unknown key protection', 'corrupt_key_file');
  }
  if (!KEY_RE.test(hex)) throw new KeystoreError('Key has an invalid format', 'corrupt_key_file');
  return { hex, protection: parsed.protection, shouldReEncrypt };
}

/**
 * Reads the key of an existing key file without ever creating, re-encrypting or rewriting it
 * (used by the first-run key verification, which runs in a separate process).
 */
export async function readDatabaseKey(options: {
  file: string;
  os: OsCredentialProtection;
  allowInsecureDevKey: boolean;
}): Promise<{ hex: string; protection: KeyProtection }> {
  if (!existsSync(options.file)) {
    throw new KeystoreError('The key file is missing', 'key_missing_for_existing_database');
  }
  const usable = await osProtectionUsable(options.os);
  const { hex, protection } = await readKeyFile(
    options.file,
    options.os,
    options.allowInsecureDevKey,
    usable,
  );
  return { hex, protection };
}

export async function loadOrCreateDatabaseKey(options: KeystoreOptions): Promise<DatabaseKey> {
  const { file, os, allowInsecureDevKey } = options;
  const usable = await osProtectionUsable(os);

  if (existsSync(file)) {
    const { hex, protection, shouldReEncrypt } = await readKeyFile(
      file,
      os,
      allowInsecureDevKey,
      usable,
    );
    let rewrap: DatabaseKey['rewrap'] = 'none';
    if (shouldReEncrypt) rewrap = (await rewrapKey(os, file, hex)) ? 'done' : 'failed';
    return { hex, protection, rewrap };
  }

  if (options.existingDatabaseFile && existsSync(options.existingDatabaseFile)) {
    throw new KeystoreError(
      'The database exists but its key file is missing',
      'key_missing_for_existing_database',
    );
  }

  const hex = randomBytes(32).toString('hex');
  const keyFile = await protectKey(os, usable, allowInsecureDevKey, hex);
  atomicWrite(file, JSON.stringify(keyFile));
  return { hex, protection: keyFile.protection, rewrap: 'none' };
}

async function protectKey(
  os: OsCredentialProtection,
  usable: boolean,
  allowInsecureDevKey: boolean,
  hex: string,
): Promise<KeyFile> {
  if (usable) {
    const data = (await os.encryptStringAsync(hex)).toString('base64');
    // Never write a key file that cannot be read back: the database would be lost with it.
    const check = await osDecrypt(os, data);
    if (check.result !== hex) {
      throw new KeystoreError('The OS returned an unreadable key file', 'os_decrypt_failed');
    }
    return { version: 1, protection: 'os', data };
  }
  if (allowInsecureDevKey) return { version: 1, protection: 'insecure-dev', data: hex };
  throw new KeystoreError(
    'The operating system cannot protect the database key (no credential store available)',
    'os_protection_unavailable',
  );
}

/**
 * Writes a key file for a given key (a restored database gets a new key, staged next to it
 * until the restore journal swaps both in). Same protection rules as a new installation.
 */
export async function writeProtectedKeyFile(options: {
  file: string;
  os: OsCredentialProtection;
  allowInsecureDevKey: boolean;
  hex: string;
}): Promise<KeyProtection> {
  if (!KEY_RE.test(options.hex)) {
    throw new KeystoreError('Key has an invalid format', 'corrupt_key_file');
  }
  const usable = await osProtectionUsable(options.os);
  const keyFile = await protectKey(options.os, usable, options.allowInsecureDevKey, options.hex);
  atomicWrite(options.file, JSON.stringify(keyFile));
  return keyFile.protection;
}
