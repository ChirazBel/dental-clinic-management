/**
 * T2.32: interrupted first starts and key-persistence failures, with real processes.
 *
 * The OS key store is simulated like Windows safeStorage (test-fixtures/lazy-os.ts): its master
 * key is written to disk lazily, so a process started before that cannot decrypt the key file.
 * Each first start runs in a child process that may be killed with SIGKILL at a given stage;
 * the "fresh process" verification is another child that sees only what is on disk.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIRST_RUN_DB_FILE } from './first-run';
import { killedAt } from './test-fixtures/kill-self';
import { useTempDir } from './test-utils';

const killer = join(import.meta.dirname, 'test-fixtures/first-run-killer.ts');
const checker = join(import.meta.dirname, 'test-fixtures/first-run-checker.ts');

function firstStart(dataDir: string, stage: string, persistAt: string, timeoutMs = 60_000) {
  return spawnSync(
    process.execPath,
    ['--import', 'tsx', killer, dataDir, stage, persistAt, String(timeoutMs)],
    { encoding: 'utf8', timeout: 180_000 },
  );
}

function completed(stdout: string): {
  keySetAside: boolean;
  verifiedBy: string;
  attempts: number;
  results: string[];
} {
  const line = stdout.split('\n').find((l) => l.startsWith('completed '));
  expect(line, stdout).toBeDefined();
  return JSON.parse(line!.slice('completed '.length)) as never;
}

/** A new process, with only what is on disk, opens the installed database and checks it. */
function installedReadableFromNewProcess(dataDir: string): boolean {
  const child = spawnSync(process.execPath, ['--import', 'tsx', checker, dataDir, 'installed'], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  return child.status === 0;
}

const setAside = (dataDir: string) =>
  readdirSync(dataDir).filter((f) => /^keystore-unverified-\d+\.json$/.test(f));

describe('T2.32: first start held until the key is persisted and verified', () => {
  const tempDir = useTempDir();

  it('waits for the OS to persist the key, then creates clinic.db (Windows delayed persistence)', () => {
    const dataDir = tempDir();
    const child = firstStart(dataDir, 'none', '3');
    expect(child.status, child.stdout + child.stderr).toBe(0);
    const result = completed(child.stdout);
    // Two attempts saw a key the OS had not saved; clinic.db did not exist during them.
    expect(result.results).toEqual(['key_unreadable', 'key_unreadable', 'ok']);
    expect(result).toMatchObject({ keySetAside: false, verifiedBy: 'fresh_process' });
    expect(existsSync(join(dataDir, 'clinic.db'))).toBe(true);
    expect(existsSync(join(dataDir, FIRST_RUN_DB_FILE))).toBe(false);
    expect(installedReadableFromNewProcess(dataDir)).toBe(true);
  }, 240_000);

  it('blocks setup when the key is never persisted, without creating clinic.db', () => {
    const dataDir = tempDir();
    const child = firstStart(dataDir, 'none', 'never', 1500);
    expect(child.status, child.stdout + child.stderr).toBe(0);
    expect(child.stdout).toMatch(/^failed key_not_persisted /m);
    expect(existsSync(join(dataDir, 'clinic.db'))).toBe(false);

    // The next start (Retry): the earlier key is unreadable and protects no database, so it is
    // set aside (kept) and a new key is created and verified.
    const retry = firstStart(dataDir, 'none', '1');
    expect(retry.status, retry.stdout + retry.stderr).toBe(0);
    expect(completed(retry.stdout).keySetAside).toBe(true);
    expect(setAside(dataDir)).toHaveLength(1);
    expect(installedReadableFromNewProcess(dataDir)).toBe(true);
  }, 240_000);

  it('process killed before the key is written: the next start completes normally', () => {
    const dataDir = tempDir();
    const killed = firstStart(dataDir, 'before_key', '1');
    expect(killedAt(killed, 'before_key'), killed.stdout + killed.stderr).toBe(true);
    expect(existsSync(join(dataDir, 'clinic.db'))).toBe(false);

    const next = firstStart(dataDir, 'none', '1');
    expect(next.status, next.stdout + next.stderr).toBe(0);
    expect(completed(next.stdout).keySetAside).toBe(false);
    expect(installedReadableFromNewProcess(dataDir)).toBe(true);
  }, 240_000);

  it('process killed before the OS persisted the key: no clinic.db; the next start replaces the unreadable key', () => {
    const dataDir = tempDir();
    const killed = firstStart(dataDir, 'during_check', 'never');
    expect(killedAt(killed, 'during_check'), killed.stdout + killed.stderr).toBe(true);
    // What a killed first start leaves: a key file the OS cannot read back and an empty pending
    // database. Never clinic.db, so setup cannot start on an unreadable database.
    expect(existsSync(join(dataDir, 'keystore.json'))).toBe(true);
    expect(existsSync(join(dataDir, FIRST_RUN_DB_FILE))).toBe(true);
    expect(existsSync(join(dataDir, 'clinic.db'))).toBe(false);
    expect(existsSync(join(dataDir, 'Local State'))).toBe(false);

    const next = firstStart(dataDir, 'none', '2');
    expect(next.status, next.stdout + next.stderr).toBe(0);
    const result = completed(next.stdout);
    expect(result.keySetAside).toBe(true);
    expect(result.results).toEqual(['key_unreadable', 'ok']);
    expect(setAside(dataDir)).toHaveLength(1);
    expect(installedReadableFromNewProcess(dataDir)).toBe(true);
  }, 240_000);

  it('process killed after verification, before clinic.db exists: the next start reuses the key', () => {
    const dataDir = tempDir();
    const killed = firstStart(dataDir, 'before_rename', '1');
    expect(killedAt(killed, 'before_rename'), killed.stdout + killed.stderr).toBe(true);
    expect(existsSync(join(dataDir, 'clinic.db'))).toBe(false);
    const key = readFileSync(join(dataDir, 'keystore.json'), 'utf8');

    const next = firstStart(dataDir, 'none', 'never');
    expect(next.status, next.stdout + next.stderr).toBe(0);
    const result = completed(next.stdout);
    expect(result).toMatchObject({ keySetAside: false, results: ['ok'] });
    expect(readFileSync(join(dataDir, 'keystore.json'), 'utf8')).toBe(key);
    expect(setAside(dataDir)).toHaveLength(0);
    expect(installedReadableFromNewProcess(dataDir)).toBe(true);
  }, 240_000);
});
