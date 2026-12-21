import { describe, expect, it } from 'vitest';
import {
  ARGON2_KNOWN_ANSWER,
  ARGON2_PARAMS,
  argon2SelfTest,
  burnVerification,
  checkPasswordPolicy,
  hashPassword,
  needsRehash,
  passwordLength,
  verifyPassword,
} from './passwords';

describe('password hashing (Argon2id)', () => {
  it('stores an Argon2id PHC string with the configured parameters and no plaintext', async () => {
    const password = 'Synthetic passphrase 2026';
    const phc = await hashPassword(password);
    expect(phc).toMatch(
      new RegExp(
        `^\\$argon2id\\$v=19\\$m=${ARGON2_PARAMS.memoryCost},t=${ARGON2_PARAMS.timeCost},p=${ARGON2_PARAMS.parallelism}\\$`,
      ),
    );
    expect(phc).not.toContain(password);
    expect(await verifyPassword(phc, password)).toBe(true);
    expect(await verifyPassword(phc, 'Synthetic passphrase 2027')).toBe(false);
    expect(needsRehash(phc)).toBe(false);
  });

  it('salts every hash', async () => {
    const a = await hashPassword('same synthetic password');
    const b = await hashPassword('same synthetic password');
    expect(a).not.toBe(b);
  });

  it('accepts Arabic and accented passwords typed in either Unicode form (NFC/NFD)', async () => {
    const arabic = 'كلمة سر طويلة جداً ٢٠٢٦';
    const accented = 'Mot de passe très sûr — été';
    const phcAr = await hashPassword(arabic);
    expect(await verifyPassword(phcAr, arabic)).toBe(true);
    const phcFr = await hashPassword(accented.normalize('NFD'));
    expect(await verifyPassword(phcFr, accented.normalize('NFC'))).toBe(true);
    expect(await verifyPassword(phcFr, accented.normalize('NFD'))).toBe(true);
  });

  it('flags weaker or foreign hashes for upgrade and rejects malformed ones', async () => {
    expect(needsRehash('$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaA')).toBe(true);
    expect(needsRehash('$2b$12$abcdefghijklmnopqrstuv')).toBe(true);
    expect(await verifyPassword('not a hash', 'anything')).toBe(false);
    expect(await verifyPassword('$2b$12$abcdefghijklmnopqrstuv', 'anything')).toBe(false);
  });

  it('spends a full verification for unknown users', async () => {
    const started = performance.now();
    await burnVerification('whatever');
    await burnVerification('whatever');
    // Two verifications at 64 MiB cannot be instantaneous.
    expect(performance.now() - started).toBeGreaterThan(5);
  });
});

describe('Argon2id known-answer self-test', () => {
  it('matches the reference vector with the production parameters', async () => {
    expect(
      ARGON2_KNOWN_ANSWER.phc.startsWith(
        `$argon2id$v=19$m=${ARGON2_PARAMS.memoryCost},t=${ARGON2_PARAMS.timeCost},p=${ARGON2_PARAMS.parallelism}$`,
      ),
    ).toBe(true);
    // The stored password is NFD; the reference hash was computed from its NFC form.
    expect(ARGON2_KNOWN_ANSWER.password).not.toBe(ARGON2_KNOWN_ANSWER.password.normalize('NFC'));
    await expect(argon2SelfTest()).resolves.toBe(true);
  });
});

describe('password policy', () => {
  it('requires 12 characters, counted as characters (Arabic and accents count once each)', () => {
    expect(checkPasswordPolicy('short pass')).toContain('too_short');
    expect(passwordLength('éééééééééééé'.normalize('NFD'))).toBe(12);
    expect(checkPasswordPolicy('éééééééééééf'.normalize('NFD'))).not.toContain('too_short');
    expect(checkPasswordPolicy('حديقة الياسمين في تونس')).toEqual([]);
    expect(checkPasswordPolicy('x'.repeat(129) + 'y')).toContain('too_long');
  });

  it('accepts long passphrases without composition rules', () => {
    expect(checkPasswordPolicy('le chat dort sur la chaise bleue')).toEqual([]);
  });

  it('rejects passwords containing the username or the clinic name', () => {
    expect(checkPasswordPolicy('drsalah-password-2026', { username: 'drsalah' })).toContain(
      'contains_username',
    );
    expect(
      checkPasswordPolicy('Cabinet Yasmine 2026!!', { clinicNames: ['Cabinet Yasmine', null] }),
    ).toContain('contains_clinic_name');
  });

  it('rejects common, repetitive and sequential passwords', () => {
    expect(checkPasswordPolicy('azertyuiop123')).toContain('common_password');
    expect(checkPasswordPolicy('Mot de passe 123')).toContain('common_password');
    expect(checkPasswordPolicy('aaaaaaaaaaaaaa')).toContain('repetitive');
    expect(checkPasswordPolicy('abababababababab')).toContain('repetitive');
    expect(checkPasswordPolicy('abcdefghijklmn')).toContain('repetitive');
  });
});
