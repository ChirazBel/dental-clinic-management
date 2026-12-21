/**
 * Simulation of Windows safeStorage for the first-run tests (T2.32): the OS master key lives in
 * a `Local State` file that is written lazily, some time after the first encryption. A process
 * that starts before it is written generates a different master key, so key files written by
 * the earlier process cannot be decrypted, exactly like DPAPI-wrapped os_crypt keys that
 * Chromium had not yet saved. Test-only; AES-256-GCM over the key file content.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { OsCredentialProtection } from '../security/keystore';

export interface LazyOs extends OsCredentialProtection {
  /** Writes the master key to disk (what Chromium does about 12 s after the first launch). */
  persist(): void;
}

export function lazyPersistingOs(stateFile: string): LazyOs {
  const master = existsSync(stateFile)
    ? Buffer.from(readFileSync(stateFile, 'utf8').trim(), 'hex')
    : randomBytes(32);
  const key = createHash('sha256').update(master).digest();
  return {
    isAsyncEncryptionAvailable: () => Promise.resolve(true),
    encryptStringAsync: (plain) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      return Promise.resolve(Buffer.concat([iv, cipher.getAuthTag(), body]));
    },
    decryptStringAsync: (data) => {
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
        decipher.setAuthTag(data.subarray(12, 28));
        const plain = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
        return Promise.resolve({ shouldReEncrypt: false, result: plain.toString('utf8') });
      } catch {
        return Promise.reject(new Error('cannot decrypt'));
      }
    },
    persist: () => writeFileSync(stateFile, master.toString('hex')),
  };
}
