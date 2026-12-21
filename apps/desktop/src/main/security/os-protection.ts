/**
 * Checks that the operating system really protects a secret (T2.33), instead of trusting the
 * backend name that Electron reports.
 *
 * Chromium has key providers whose key is a published constant: they encrypt, decrypt and look
 * like OS protection, but anyone holding the file can decrypt it.
 * - Linux: `PosixKeyProvider` ("peanuts", tag `v10`), used whenever the Secret Service or KWallet
 *   provider is not available: `--password-store=basic`, `--password-store=kwallet*` without
 *   KWallet, or a GNOME session whose keyring is not unlocked. In the last two cases Electron
 *   still reports `kwallet6` or `gnome_libsecret` as the backend.
 * - macOS: `--use-mock-keychain` replaces the Keychain with a fake one whose password is the
 *   constant "mock_password".
 * - All: the decryption fallback of Chromium's AES-128-CBC encryptor ("empty" password).
 *
 * The check encrypts a random probe with the OS, decrypts it back, and refuses the protection if
 * the ciphertext uses the Linux fixed-key format or decrypts with any published key. The same
 * inspection is applied to every key file written or read (see keystore.ts), so a provider that
 * changes between calls cannot slip a weak key file through.
 *
 * Sources (Chromium 156.0.8078.159): components/os_crypt/async/browser/posix_key_provider.cc,
 * keychain_key_provider.mm, crypto/apple/fake_keychain_v2.mm,
 * components/os_crypt/async/common/encryptor.cc.
 */
import { createDecipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';

/** Why the OS protection was refused. Codes only: safe for the diagnostic log. */
export type OsProtectionRejection =
  /** safeStorage reports that encryption is not available at all. */
  | 'encryption_unavailable'
  /** Linux: Electron reports the hard-coded `basic_text` store. */
  | 'basic_text_backend'
  /** The OS ciphertext does not decrypt back to the probe. */
  | 'roundtrip_failed'
  /** Linux: `v10` ciphertext, which is always the fixed-key fallback provider. */
  | 'weak_format'
  /** The ciphertext decrypts with a key published in Chromium's source. */
  | 'public_key';

export type OsProtectionAssessment =
  { usable: true } | { usable: false; reason: OsProtectionRejection };

/** The part of Electron's safeStorage that the assessment needs. */
export interface ProtectionProbeTarget {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plainText: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<{ shouldReEncrypt: boolean; result: string }>;
  getSelectedStorageBackend?: () => string;
}

/** Chromium's fixed initialisation vector for its AES-128-CBC formats: 16 spaces. */
const CBC_IV = Buffer.alloc(16, 0x20);
const TAG_LENGTH = 3;

/**
 * Keys derived from passwords that are published in Chromium's source, with the two PBKDF2
 * iteration counts Chromium uses (1 on Linux, 1003 on macOS) for each of them.
 */
const PUBLIC_PASSWORDS = ['peanuts', '', 'mock_password'] as const;
const ITERATIONS = [1, 1003] as const;

let publicKeys: Buffer[] | null = null;
/** Derived on first use (six PBKDF2 runs, a few milliseconds). */
export function publicChromiumKeys(): readonly Buffer[] {
  publicKeys ??= PUBLIC_PASSWORDS.flatMap((password) =>
    ITERATIONS.map((iterations) => pbkdf2Sync(password, 'saltysalt', iterations, 16, 'sha1')),
  );
  return publicKeys;
}

/** True when `ciphertext` (with its 3-byte version tag) decrypts to `plaintext` with a public key. */
export function decryptsWithPublicKey(ciphertext: Buffer, plaintext: string): boolean {
  const body = ciphertext.subarray(TAG_LENGTH);
  if (body.length === 0 || body.length % 16 !== 0) return false;
  for (const key of publicChromiumKeys()) {
    try {
      const decipher = createDecipheriv('aes-128-cbc', key, CBC_IV);
      const result = Buffer.concat([decipher.update(body), decipher.final()]);
      if (result.toString('latin1') === plaintext) return true;
    } catch {
      // Wrong key: the padding check failed.
    }
  }
  return false;
}

/** Linux `v10` is the fixed-key fallback provider; real Linux stores use other tags. */
export function isWeakFormat(ciphertext: Buffer, platform: NodeJS.Platform): boolean {
  return platform === 'linux' && ciphertext.subarray(0, TAG_LENGTH).toString('latin1') === 'v10';
}

/** Why this OS ciphertext of `plaintext` is not real protection, or null if it is. */
export function weaknessOf(
  ciphertext: Buffer,
  plaintext: string,
  platform: NodeJS.Platform,
): OsProtectionRejection | null {
  if (decryptsWithPublicKey(ciphertext, plaintext)) return 'public_key';
  if (isWeakFormat(ciphertext, platform)) return 'weak_format';
  return null;
}

/**
 * Encrypts a random probe with the OS and decides whether the OS really protects it. Never
 * falls back to anything: a refusal is reported with its reason and the caller stops.
 */
export async function assessOsProtection(
  os: ProtectionProbeTarget,
  platform: NodeJS.Platform = process.platform,
): Promise<OsProtectionAssessment> {
  if (!(await os.isAsyncEncryptionAvailable())) {
    return { usable: false, reason: 'encryption_unavailable' };
  }
  if (os.getSelectedStorageBackend?.() === 'basic_text') {
    return { usable: false, reason: 'basic_text_backend' };
  }
  const probe = randomBytes(32).toString('hex');
  let ciphertext: Buffer;
  try {
    ciphertext = await os.encryptStringAsync(probe);
    const back = await os.decryptStringAsync(ciphertext);
    if (back.result !== probe) return { usable: false, reason: 'roundtrip_failed' };
  } catch {
    return { usable: false, reason: 'roundtrip_failed' };
  }
  const weakness = weaknessOf(ciphertext, probe, platform);
  return weakness ? { usable: false, reason: weakness } : { usable: true };
}
