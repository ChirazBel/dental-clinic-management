import type { OsCredentialProtection } from '../security/keystore';

/**
 * Reversible fake of Electron's asynchronous safeStorage API. `generation` simulates an OS
 * key rotation: ciphertext from an older generation still decrypts but asks to be re-encrypted,
 * like Electron's `shouldReEncrypt`.
 */
export function fakeOs(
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
