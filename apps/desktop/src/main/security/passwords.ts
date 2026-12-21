/**
 * Password hashing and password policy (docs/PHASE2_PLAN.md §5.1–5.2).
 *
 * - Argon2id via @node-rs/argon2 (N-API, runs on the libuv thread pool, works in Node and
 *   Electron). Parameters are stored in the PHC string, so they can be raised later; older
 *   hashes are upgraded at the next successful login (`needsRehash`).
 * - Passwords are normalised to Unicode NFC first, so an Arabic or accented password typed on
 *   Windows and on macOS produces the same hash.
 * - Plaintext passwords are never stored, logged or returned. Only this module sees them.
 */
import { randomBytes } from 'node:crypto';
import { hash, verify, type Algorithm } from '@node-rs/argon2';
import { COMMON_PASSWORDS } from './common-passwords';

/** `Algorithm.Argon2id`; the package exports a const enum, unusable with verbatimModuleSyntax. */
export const ARGON2ID = 2 as Algorithm;

export const ARGON2_PARAMS = {
  algorithm: ARGON2ID,
  memoryCost: 65536, // KiB = 64 MiB
  timeCost: 3,
  parallelism: 1,
  outputLen: 32,
} as const;

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export function normalizePassword(password: string): string {
  return password.normalize('NFC');
}

export async function hashPassword(password: string): Promise<string> {
  return hash(normalizePassword(password), ARGON2_PARAMS);
}

/** Parameters encoded in a PHC string, e.g. `$argon2id$v=19$m=65536,t=3,p=1$salt$hash`. */
function phcParams(phc: string): { m: number; t: number; p: number } | null {
  const match = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(phc);
  if (!match) return null;
  return { m: Number(match[1]), t: Number(match[2]), p: Number(match[3]) };
}

export function needsRehash(phc: string): boolean {
  const params = phcParams(phc);
  return (
    params === null ||
    params.m < ARGON2_PARAMS.memoryCost ||
    params.t < ARGON2_PARAMS.timeCost ||
    params.p !== ARGON2_PARAMS.parallelism
  );
}

export async function verifyPassword(phc: string, password: string): Promise<boolean> {
  if (phcParams(phc) === null) return false;
  try {
    return await verify(phc, normalizePassword(password));
  } catch {
    return false;
  }
}

/**
 * Known-answer test for the native Argon2id module, with the production parameters. The
 * expected PHC string was produced by @node-rs/argon2 and cross-checked against the reference
 * implementation (argon2-cffi / libargon2) for the same synthetic password and fixed salt.
 * Run once at startup: it proves that the packaged native binary for this operating system and
 * CPU architecture loads, can allocate 64 MiB and computes correct hashes.
 */
export const ARGON2_KNOWN_ANSWER = {
  password: 'Contro\u0302le-\u0643\u0644\u0645\u0629-Self-Test', // NFD on purpose: tests NFC
  phc: '$argon2id$v=19$m=65536,t=3,p=1$ZGNtLWFyZ29uMi1rYXQtdjE$HZ1kRIMuJ45DFhpgnlyXaO3Sryx6yu4ZVQm6bYnYn1E',
} as const;

export async function argon2SelfTest(): Promise<boolean> {
  const { password, phc } = ARGON2_KNOWN_ANSWER;
  return (await verifyPassword(phc, password)) && !(await verifyPassword(phc, `${password}x`));
}

let dummyHash: Promise<string> | null = null;

/**
 * Runs a full verification against a fixed hash, so that a login for an unknown or disabled
 * user takes as long as one for an existing user and does not reveal which usernames exist.
 */
export async function burnVerification(password: string): Promise<void> {
  dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
  await verifyPassword(await dummyHash, password);
}

export type PasswordIssue =
  | 'too_short'
  | 'too_long'
  | 'contains_username'
  | 'contains_clinic_name'
  | 'common_password'
  | 'repetitive';

/** Length in user-perceived characters (code points after NFC), not UTF-16 units. */
export function passwordLength(password: string): number {
  return Array.from(normalizePassword(password)).length;
}

/**
 * NIST SP 800-63B style policy: long passwords, any characters (spaces, Arabic, accents), no
 * composition rules, no periodic expiry; reject obvious and common choices.
 */
export function checkPasswordPolicy(
  password: string,
  context: { username?: string; clinicNames?: readonly (string | null | undefined)[] } = {},
): PasswordIssue[] {
  const issues: PasswordIssue[] = [];
  const normalized = normalizePassword(password);
  const length = passwordLength(normalized);
  if (length < PASSWORD_MIN_LENGTH) issues.push('too_short');
  if (length > PASSWORD_MAX_LENGTH) issues.push('too_long');
  const lower = normalized.toLocaleLowerCase();
  const compact = lower.replace(/[\s._-]+/g, '');
  if (context.username && context.username.length >= 3 && lower.includes(context.username)) {
    issues.push('contains_username');
  }
  for (const name of context.clinicNames ?? []) {
    const n = name
      ?.normalize('NFC')
      .toLocaleLowerCase()
      .replace(/[\s._-]+/g, '');
    if (n && n.length >= 4 && compact.includes(n)) {
      issues.push('contains_clinic_name');
      break;
    }
  }
  if (COMMON_PASSWORDS.has(lower) || COMMON_PASSWORDS.has(compact)) issues.push('common_password');
  if (new Set(Array.from(compact)).size <= 2 || isSequence(compact)) issues.push('repetitive');
  return issues;
}

function isSequence(text: string): boolean {
  if (text.length < 6) return false;
  const codes = Array.from(text).map((c) => c.codePointAt(0)!);
  const step = codes[1]! - codes[0]!;
  if (Math.abs(step) !== 1) return false;
  return codes.every((c, i) => i === 0 || c - codes[i - 1]! === step);
}
