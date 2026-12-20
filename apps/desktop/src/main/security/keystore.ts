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

/** The subset of Electron's safeStorage used here, injectable for tests. */
export interface OsCredentialProtection {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  /** Linux only in Electron; returns e.g. 'basic_text' when no real secret store exists. */
  getSelectedStorageBackend?: () => string;
}

export type KeyProtection = 'os' | 'insecure-dev';

export interface DatabaseKey {
  /** 64 hexadecimal characters (256 bits). */
  hex: string;
  protection: KeyProtection;
}

export class KeystoreError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'os_protection_unavailable'
      | 'corrupt_key_file'
      | 'protection_mismatch'
      | 'key_missing_for_existing_database',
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

function osProtectionUsable(os: OsCredentialProtection): boolean {
  if (!os.isEncryptionAvailable()) return false;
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

export function loadOrCreateDatabaseKey(options: KeystoreOptions): DatabaseKey {
  const { file, os, allowInsecureDevKey } = options;
  const usable = osProtectionUsable(os);

  if (existsSync(file)) {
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
    if (parsed.protection === 'os') {
      if (!usable) {
        throw new KeystoreError(
          'Key is OS-protected but OS protection is unavailable',
          'os_protection_unavailable',
        );
      }
      hex = os.decryptString(Buffer.from(parsed.data, 'base64'));
    } else if (parsed.protection === 'insecure-dev') {
      if (!allowInsecureDevKey) {
        throw new KeystoreError('Refusing an unprotected development key', 'protection_mismatch');
      }
      hex = parsed.data;
    } else {
      throw new KeystoreError('Unknown key protection', 'corrupt_key_file');
    }
    if (!KEY_RE.test(hex)) throw new KeystoreError('Key has an invalid format', 'corrupt_key_file');
    return { hex, protection: parsed.protection };
  }

  if (options.existingDatabaseFile && existsSync(options.existingDatabaseFile)) {
    throw new KeystoreError(
      'The database exists but its key file is missing',
      'key_missing_for_existing_database',
    );
  }

  const hex = randomBytes(32).toString('hex');
  let keyFile: KeyFile;
  if (usable) {
    keyFile = { version: 1, protection: 'os', data: os.encryptString(hex).toString('base64') };
  } else if (allowInsecureDevKey) {
    keyFile = { version: 1, protection: 'insecure-dev', data: hex };
  } else {
    throw new KeystoreError(
      'The operating system cannot protect the database key (no credential store available)',
      'os_protection_unavailable',
    );
  }
  atomicWrite(file, JSON.stringify(keyFile));
  return { hex, protection: keyFile.protection };
}
