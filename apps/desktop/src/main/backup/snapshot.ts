/**
 * Consistent, encrypted snapshot of the live database for a backup (docs/PHASE2_PLAN.md §6.3).
 *
 * `VACUUM INTO` copies the committed state (including the WAL) into a new file encrypted with the
 * same key as the source. The copy is then re-keyed to a fresh random snapshot key (SK), so the
 * workstation's OS-protected database key never leaves the machine, and checked with
 * `integrity_check` before it is used. The plaintext of the database never touches the disk.
 *
 * Limitation (documented in §17.3): VACUUM INTO runs synchronously on the main thread. For a
 * Phase 2 database (accounts and settings, a few MB) this takes well under a second.
 */
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import type Sqlite from 'better-sqlite3-multiple-ciphers';
import { Kysely, SqliteDialect } from 'kysely';
import { appliedMigrations, openEncryptedRaw, rekeyConnection } from '../db/connection';
import type { Database } from '../db/schema';
import { verifyAuditChain } from '../services/audit';
import { fileDigest } from './format';

export class SnapshotError extends Error {
  constructor(readonly code: 'snapshot_failed' | 'integrity_failed') {
    super(code);
    this.name = 'SnapshotError';
  }
}

export interface AuditHead {
  deviceId: string;
  hash: string;
  entries: number;
}

export interface SnapshotInfo {
  file: string;
  /** SQLCipher key of the snapshot file, 64 hex digits. Never leaves the main process. */
  snapshotKey: string;
  size: number;
  sha256: string;
  schemaVersion: string;
  tables: Record<string, number>;
  audit: { valid: boolean; heads: AuditHead[] };
}

const TABLE_NAME = /^[a-z_][a-z0-9_]{0,63}$/;

/** Row counts of every user table (names only; no values). */
export function tableCounts(raw: Sqlite.Database): Record<string, number> {
  const names = (
    raw.prepare("select name from sqlite_master where type = 'table' order by name").all() as {
      name: string;
    }[]
  )
    .map((r) => r.name)
    .filter((name) => TABLE_NAME.test(name));
  const counts: Record<string, number> = {};
  for (const name of names) {
    // The name was matched against a strict identifier pattern above.
    counts[name] = (raw.prepare(`select count(*) as n from "${name}"`).get() as { n: number }).n;
  }
  return counts;
}

/** Head (latest entry) and length of every device's audit chain, valid or not. */
export function auditHeads(raw: Sqlite.Database): AuditHead[] {
  return (
    raw
      .prepare(
        `select a.device_id as deviceId, a.hash as hash, c.n as entries
           from audit_log a
           join (select device_id, max(seq) as m, count(*) as n from audit_log group by device_id) c
             on a.seq = c.m
          order by a.device_id`,
      )
      .all() as AuditHead[]
  ).map((h) => ({ deviceId: h.deviceId, hash: h.hash, entries: h.entries }));
}

/** Runs PRAGMA integrity_check (full) or quick_check; true when SQLite reports "ok". */
export function checkIntegrity(raw: Sqlite.Database, mode: 'full' | 'quick' = 'full'): boolean {
  try {
    const rows = raw.pragma(mode === 'full' ? 'integrity_check' : 'quick_check') as Record<
      string,
      unknown
    >[];
    return rows.length === 1 && Object.values(rows[0] ?? {})[0] === 'ok';
  } catch {
    return false;
  }
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Typed view of a raw connection for read-only queries. Not destroyed by callers: destroying it
 * would close the connection, which its owner does.
 */
export function kyselyView(raw: Sqlite.Database): Kysely<Database> {
  return new Kysely<Database>({ dialect: new SqliteDialect({ database: raw }) });
}

/** Writes a snapshot of `source` to `file` (which must not exist), encrypted with a new random key. */
export async function createSnapshot(
  source: Sqlite.Database,
  sourceKeyHex: string,
  file: string,
): Promise<SnapshotInfo> {
  const snapshotKey = randomBytes(32).toString('hex');
  let raw: Sqlite.Database | null = null;
  try {
    try {
      source.exec(`VACUUM INTO ${sqlString(file)}`);
      raw = openEncryptedRaw(file, sourceKeyHex);
      rekeyConnection(raw, snapshotKey);
      raw.close();
      raw = openEncryptedRaw(file, snapshotKey);
    } catch {
      throw new SnapshotError('snapshot_failed');
    }
    if (!checkIntegrity(raw, 'full')) throw new SnapshotError('integrity_failed');
    const schemaVersion = appliedMigrations(raw).at(-1);
    if (!schemaVersion) throw new SnapshotError('snapshot_failed');
    const tables = tableCounts(raw);
    const heads = auditHeads(raw);
    const valid = (await verifyAuditChain(kyselyView(raw))).valid;
    raw.close();
    raw = null;
    const digest = await fileDigest(file);
    return {
      file,
      snapshotKey,
      size: digest.size,
      sha256: digest.sha256,
      schemaVersion,
      tables,
      audit: { valid, heads },
    };
  } catch (error) {
    raw?.close();
    rmSync(file, { force: true });
    throw error;
  }
}
