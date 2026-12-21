import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { verifyInstallation } from './backup/installation';
import { journalPath } from './backup/restore-journal';
import {
  checkPendingDatabase,
  FIRST_RUN_DB_FILE,
  FirstRunError,
  isFirstRun,
  keyCheckResultFromExitCode,
  prepareFirstRun,
  removeFirstRunLeftovers,
  type FirstRunOptions,
  type KeyCheckResult,
} from './first-run';
import { KeystoreError, loadOrCreateDatabaseKey } from './security/keystore';
import { fakeOs } from './test-fixtures/fake-os';
import { useTempDir } from './test-utils';

const access = { os: fakeOs(), allowInsecureDevKey: false };

function options(dataDir: string, overrides: Partial<FirstRunOptions> = {}): FirstRunOptions {
  return {
    dataDir,
    access,
    // In-process stand-in for the fresh process (the crash tests use real processes).
    checkInFreshProcess: () => checkPendingDatabase(dataDir, access),
    timeoutMs: 1000,
    retryIntervalMs: 1,
    sleep: () => Promise.resolve(),
    ...overrides,
  };
}

describe('first start (T2.32)', () => {
  const tempDir = useTempDir();

  it('creates clinic.db only after the fresh-process check succeeds', async () => {
    const dataDir = tempDir();
    expect(isFirstRun(dataDir)).toBe(true);
    const seen: boolean[] = [];
    const result = await prepareFirstRun(
      options(dataDir, {
        checkInFreshProcess: async () => {
          seen.push(existsSync(join(dataDir, 'clinic.db')));
          return checkPendingDatabase(dataDir, access);
        },
      }),
    );
    expect(seen).toEqual([false]);
    expect(result).toEqual({ keySetAside: false, verifiedBy: 'fresh_process' });
    expect(isFirstRun(dataDir)).toBe(false);
    expect(existsSync(join(dataDir, FIRST_RUN_DB_FILE))).toBe(false);
    expect(await verifyInstallation(dataDir, access)).toBe(true);
  });

  it('retries until the key is readable from a new process, within the timeout', async () => {
    const dataDir = tempDir();
    const answers: KeyCheckResult[] = ['key_unreadable', 'failed', 'ok'];
    const events: string[] = [];
    await prepareFirstRun(
      options(dataDir, {
        checkInFreshProcess: () => Promise.resolve(answers.shift()!),
        onEvent: (event, code) => events.push(`${event}:${code}`),
      }),
    );
    expect(events).toEqual(['check_failed:key_unreadable', 'check_failed:failed']);
    expect(existsSync(join(dataDir, 'clinic.db'))).toBe(true);
  });

  it.each([
    ['key_unreadable', 'key_not_persisted'],
    ['database_unreadable', 'key_verification_failed'],
    ['failed', 'key_verification_failed'],
  ] as const)(
    'a fresh process that keeps answering %s blocks setup with %s',
    async (answer, code) => {
      const dataDir = tempDir();
      let clock = 0;
      const error = await prepareFirstRun(
        options(dataDir, {
          checkInFreshProcess: () => Promise.resolve(answer),
          now: () => clock,
          sleep: (ms) => Promise.resolve(void (clock += ms)),
          timeoutMs: 10,
          retryIntervalMs: 3,
        }),
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(FirstRunError);
      expect((error as FirstRunError).code).toBe(code);
      expect(existsSync(join(dataDir, 'clinic.db'))).toBe(false);
      expect(isFirstRun(dataDir)).toBe(true);
    },
  );

  it('fails without creating clinic.db when the key written cannot open the database in this process', async () => {
    const dataDir = tempDir();
    // An OS that encrypts but returns a different key on decryption (broken credential store).
    const broken = fakeOs();
    const decrypt = broken.decryptStringAsync;
    let calls = 0;
    broken.decryptStringAsync = async (b) => {
      calls += 1;
      const r = await decrypt(b);
      // The protection probe and protectKey's read-back pass; the later read returns another
      // (valid-looking) key.
      return calls <= 2 ? r : { ...r, result: 'cd'.repeat(32) };
    };
    const error = await prepareFirstRun(
      options(dataDir, { access: { os: broken, allowInsecureDevKey: false } }),
    ).catch((e: unknown) => e);
    expect((error as FirstRunError).code).toBe('key_verification_failed');
    expect(existsSync(join(dataDir, 'clinic.db'))).toBe(false);
  });

  it('reuses a readable key left by an interrupted first start', async () => {
    const dataDir = tempDir();
    const keyFile = join(dataDir, 'keystore.json');
    await loadOrCreateDatabaseKey({ file: keyFile, ...access });
    const before = readFileSync(keyFile, 'utf8');
    writeFileSync(join(dataDir, FIRST_RUN_DB_FILE), 'partial garbage');
    const result = await prepareFirstRun(options(dataDir));
    expect(result.keySetAside).toBe(false);
    expect(readFileSync(keyFile, 'utf8')).toBe(before);
    expect(await verifyInstallation(dataDir, access)).toBe(true);
  });

  it('sets an unreadable key aside (never deletes it) when no database exists', async () => {
    const dataDir = tempDir();
    const keyFile = join(dataDir, 'keystore.json');
    writeFileSync(
      keyFile,
      JSON.stringify({ version: 1, protection: 'os', data: Buffer.from('xx').toString('base64') }),
    );
    const events: string[] = [];
    const result = await prepareFirstRun(
      options(dataDir, { onEvent: (event, code) => events.push(`${event}:${code}`) }),
    );
    expect(result.keySetAside).toBe(true);
    expect(events).toContain('key_set_aside:os_decrypt_failed');
    const aside = readdirSync(dataDir).filter((f) => f.startsWith('keystore-unverified-'));
    expect(aside).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(dataDir, aside[0]!), 'utf8'))).toMatchObject({
      protection: 'os',
    });
    expect(await verifyInstallation(dataDir, access)).toBe(true);
  });

  it('keeps refusing without OS protection: nothing is created', async () => {
    const dataDir = tempDir();
    const error = await prepareFirstRun(
      options(dataDir, {
        access: { os: fakeOs({ available: false }), allowInsecureDevKey: false },
      }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KeystoreError);
    expect((error as KeystoreError).code).toBe('os_protection_unavailable');
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it('an unprotected development key skips the fresh process (unpackaged builds only)', async () => {
    const dataDir = tempDir();
    let calls = 0;
    const result = await prepareFirstRun(
      options(dataDir, {
        access: { os: fakeOs({ available: false }), allowInsecureDevKey: true },
        checkInFreshProcess: () => {
          calls += 1;
          return Promise.resolve('ok');
        },
      }),
    );
    expect(result.verifiedBy).toBe('insecure_dev');
    expect(calls).toBe(0);
    expect(existsSync(join(dataDir, 'clinic.db'))).toBe(true);
  });

  it('is not a first start when clinic.db or a restore journal exists', async () => {
    const dataDir = tempDir();
    mkdirSync(join(dataDir, 'restore'), { recursive: true });
    writeFileSync(journalPath(dataDir), '{}');
    expect(isFirstRun(dataDir)).toBe(false);
    await expect(prepareFirstRun(options(dataDir))).rejects.toThrow(/existing database/);

    const installed = tempDir();
    writeFileSync(join(installed, 'clinic.db'), '');
    expect(isFirstRun(installed)).toBe(false);
  });

  it('Phase 1 invariant unchanged: an existing database without its key is never given a new key', async () => {
    const dataDir = tempDir();
    await prepareFirstRun(options(dataDir));
    const keyFile = join(dataDir, 'keystore.json');
    rmSync(keyFile);
    await expect(
      loadOrCreateDatabaseKey({
        file: keyFile,
        existingDatabaseFile: join(dataDir, 'clinic.db'),
        ...access,
      }),
    ).rejects.toMatchObject({ code: 'key_missing_for_existing_database' });
    expect(existsSync(keyFile)).toBe(false);
  });

  it('removes an empty pending database left next to an installed one', async () => {
    const dataDir = tempDir();
    await prepareFirstRun(options(dataDir));
    writeFileSync(join(dataDir, FIRST_RUN_DB_FILE), '');
    writeFileSync(join(dataDir, `${FIRST_RUN_DB_FILE}-wal`), '');
    removeFirstRunLeftovers(dataDir);
    expect(readdirSync(dataDir).filter((f) => f.includes('firstrun'))).toEqual([]);
    expect(existsSync(join(dataDir, 'clinic.db'))).toBe(true);
  });

  it('maps verification process exit codes', () => {
    expect(keyCheckResultFromExitCode(0)).toBe('ok');
    expect(keyCheckResultFromExitCode(10)).toBe('key_unreadable');
    expect(keyCheckResultFromExitCode(11)).toBe('database_unreadable');
    expect(keyCheckResultFromExitCode(1)).toBe('failed');
    expect(keyCheckResultFromExitCode(null)).toBe('failed');
  });
});
