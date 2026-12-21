import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import type { OsCredentialProtection } from '../security/keystore';

/**
 * A key provider that writes Chromium's real ciphertext format: a 3-byte tag, then AES-128-CBC
 * with the fixed IV of 16 spaces (components/os_crypt/async/common/encryptor.cc).
 */
export interface ChromiumProvider {
  tag: string;
  key: Buffer;
}

const IV = Buffer.alloc(16, 0x20);

/** Linux PosixKeyProvider: PBKDF2-HMAC-SHA1("peanuts", "saltysalt", 1), tag v10. */
export function posixFallbackProvider(): ChromiumProvider {
  return { tag: 'v10', key: pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1') };
}

/** macOS KeychainKeyProvider under `--use-mock-keychain`: "mock_password", 1003 iterations. */
export function macMockKeychainProvider(): ChromiumProvider {
  return { tag: 'v10', key: pbkdf2Sync('mock_password', 'saltysalt', 1003, 16, 'sha1') };
}

/** A provider with a secret random key, as a real keyring or Keychain gives. */
export function secretProvider(tag: string): ChromiumProvider {
  return { tag, key: randomBytes(16) };
}

/**
 * Fake of Electron's asynchronous safeStorage built from Chromium-format providers. Decryption
 * uses the provider named by the ciphertext's tag (like Chromium's key ring); encryption uses
 * `encryptWith(call)` for each call (0-based), so a provider can change between two calls.
 */
export function chromiumOs(options: {
  providers: ChromiumProvider[];
  encryptWith?: (call: number) => string;
  backend?: string;
}): OsCredentialProtection {
  const byTag = new Map(options.providers.map((p) => [p.tag, p]));
  const first = options.providers[0]!.tag;
  const pick = options.encryptWith ?? (() => first);
  let calls = 0;
  return {
    isAsyncEncryptionAvailable: () => Promise.resolve(true),
    encryptStringAsync: (plain: string) => {
      const provider = byTag.get(pick(calls++))!;
      const cipher = createCipheriv('aes-128-cbc', provider.key, IV);
      const body = Buffer.concat([cipher.update(plain, 'latin1'), cipher.final()]);
      return Promise.resolve(Buffer.concat([Buffer.from(provider.tag, 'latin1'), body]));
    },
    decryptStringAsync: (encrypted: Buffer) => {
      const tag = encrypted.subarray(0, 3).toString('latin1');
      const provider = byTag.get(tag);
      if (!provider) return Promise.reject(new Error('no key for this tag'));
      try {
        const decipher = createDecipheriv('aes-128-cbc', provider.key, IV);
        const plain = Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()]);
        return Promise.resolve({
          shouldReEncrypt: tag !== first,
          result: plain.toString('latin1'),
        });
      } catch {
        return Promise.reject(new Error('cannot decrypt'));
      }
    },
    ...(options.backend ? { getSelectedStorageBackend: () => options.backend! } : {}),
  };
}
