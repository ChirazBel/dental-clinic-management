/**
 * Recovery code and backup master key (docs/PHASE2_PLAN.md §6.2).
 *
 * The recovery code is generated once at setup and shown once. The clinic owner keeps it
 * securely outside the computer. Together with a backup file it restores the clinic's data on
 * any computer and operating system, and it lets an owner reset an administrator password when
 * every administrator is locked out. If it is lost while no administrator can log in, nobody can
 * recover the data: there is deliberately no other key.
 *
 * Format: 5 groups of 5 random Crockford base32 characters (125 bits) plus one check character
 * per group, e.g. `K7Q2M4-9XH4TR-...`. Latin letters and digits only; input is forgiving
 * (case, spaces, hyphens, O/0, I/L/1, Arabic-Indic digits).
 *
 * Key wrapping: KEK = Argon2id(code, salt); wrapped BMK = AES-256-GCM(KEK, BMK).
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { hashRaw } from '@node-rs/argon2';
import { ARGON2ID } from './passwords';
import { z } from 'zod';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32
const GROUPS = 5;
const GROUP_DATA = 5;

function checkChar(group: string, index: number): string {
  let sum = index + 1;
  for (let i = 0; i < group.length; i++) sum += ALPHABET.indexOf(group[i]!) * (i + 2);
  return ALPHABET[sum % 32]!;
}

export function generateRecoveryCode(): string {
  const bytes = randomBytes(GROUPS * GROUP_DATA);
  const groups: string[] = [];
  for (let g = 0; g < GROUPS; g++) {
    let group = '';
    for (let i = 0; i < GROUP_DATA; i++) group += ALPHABET[bytes[g * GROUP_DATA + i]! % 32];
    groups.push(group + checkChar(group, g));
  }
  return groups.join('-');
}

export type RecoveryCodeParse =
  | { ok: true; canonical: string }
  | { ok: false; error: 'invalid_format' | 'checksum'; group?: number };

/** Accepts the code as typed by a person and returns its canonical form, or why it is wrong. */
/** Applies the forgiving input rules (case, separators, O/0, I/L/1, Arabic digits). */
export function cleanCodeInput(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .toUpperCase()
    .replace(/[\s\-_.]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

export function parseRecoveryCode(input: string): RecoveryCodeParse {
  const cleaned = cleanCodeInput(input);
  if (
    cleaned.length !== GROUPS * (GROUP_DATA + 1) ||
    [...cleaned].some((c) => !ALPHABET.includes(c))
  ) {
    return { ok: false, error: 'invalid_format' };
  }
  const groups: string[] = [];
  for (let g = 0; g < GROUPS; g++) {
    const chunk = cleaned.slice(g * (GROUP_DATA + 1), (g + 1) * (GROUP_DATA + 1));
    const data = chunk.slice(0, GROUP_DATA);
    if (checkChar(data, g) !== chunk[GROUP_DATA])
      return { ok: false, error: 'checksum', group: g + 1 };
    groups.push(chunk);
  }
  return { ok: true, canonical: groups.join('-') };
}

export const KdfParamsSchema = z.object({
  alg: z.literal('argon2id'),
  memoryCost: z.number().int().min(19456),
  timeCost: z.number().int().min(2),
  parallelism: z.number().int().min(1),
  salt: z.string().min(16),
});
export type KdfParams = z.infer<typeof KdfParamsSchema>;

export const WrappedKeySchema = z.object({
  nonce: z.string(),
  ciphertext: z.string(),
  tag: z.string(),
});
export type WrappedKey = z.infer<typeof WrappedKeySchema>;

const KDF_DEFAULTS = { memoryCost: 65536, timeCost: 3, parallelism: 1 } as const;

export async function deriveKek(canonicalCode: string, kdf: KdfParams): Promise<Buffer> {
  return hashRaw(canonicalCode, {
    algorithm: ARGON2ID,
    memoryCost: kdf.memoryCost,
    timeCost: kdf.timeCost,
    parallelism: kdf.parallelism,
    outputLen: 32,
    salt: Buffer.from(kdf.salt, 'base64'),
  });
}

function aad(keyId: string): Buffer {
  return Buffer.from(`dcm-bmk-v1:${keyId}`, 'utf8');
}

export function wrapKey(kek: Buffer, key: Buffer, keyId: string): WrappedKey {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', kek, nonce);
  cipher.setAAD(aad(keyId));
  const ciphertext = Buffer.concat([cipher.update(key), cipher.final()]);
  return {
    nonce: nonce.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

/** Returns the key, or null if the KEK is wrong or the wrapped key was modified. */
export function unwrapKey(kek: Buffer, wrapped: WrappedKey, keyId: string): Buffer | null {
  try {
    const decipher = createDecipheriv('aes-256-gcm', kek, Buffer.from(wrapped.nonce, 'base64'));
    decipher.setAAD(aad(keyId));
    decipher.setAuthTag(Buffer.from(wrapped.tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(wrapped.ciphertext, 'base64')),
      decipher.final(),
    ]);
  } catch {
    return null;
  }
}

export interface NewRecoveryKey {
  code: string;
  keyId: string;
  kdf: KdfParams;
  wrappedBmk: WrappedKey;
  bmk: Buffer;
}

/** Creates a recovery code and a new backup master key wrapped by it. */
export async function createRecoveryKey(
  keyId: string,
  existingBmk?: Buffer,
): Promise<NewRecoveryKey> {
  const code = generateRecoveryCode();
  const kdf: KdfParams = {
    alg: 'argon2id',
    ...KDF_DEFAULTS,
    salt: randomBytes(16).toString('base64'),
  };
  const bmk = existingBmk ?? randomBytes(32);
  const kek = await deriveKek(code, kdf);
  return { code, keyId, kdf, wrappedBmk: wrapKey(kek, bmk, keyId), bmk };
}

/** Unwraps the backup master key with a recovery code as typed by a person. */
export async function openWithRecoveryCode(
  input: string,
  stored: { keyId: string; kdf: KdfParams; wrappedBmk: WrappedKey },
): Promise<Buffer | null> {
  const parsed = parseRecoveryCode(input);
  if (!parsed.ok) return null;
  const kek = await deriveKek(parsed.canonical, stored.kdf);
  return unwrapKey(kek, stored.wrappedBmk, stored.keyId);
}

/** Picks two distinct group numbers (1-based) the user must retype to confirm they saved the code. */
export function pickConfirmationGroups(): [number, number] {
  const a = (randomBytes(1)[0]! % GROUPS) + 1;
  let b = (randomBytes(1)[0]! % GROUPS) + 1;
  if (b === a) b = (a % GROUPS) + 1;
  return a < b ? [a, b] : [b, a];
}

export function groupOf(canonicalCode: string, group: number): string {
  return canonicalCode.split('-')[group - 1] ?? '';
}
