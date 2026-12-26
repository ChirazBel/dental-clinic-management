/**
 * Consistent, encrypted snapshot of the live database for a backup (docs/PHASE2_PLAN.md §6.3).
 *
 * `VACUUM INTO` copies the committed state (including the WAL) into a new file encrypted with the
 * same key as the source. The copy is then re-keyed to a fresh random snapshot key (SK), so the
 * workstation's OS-protected database key never leaves the machine, and checked with
 * `integrity_check` before it is used. The plaintext of the database never touches the disk.
 *
 * SQLite calls are synchronous and take seconds on a large register: the application runs these
 * functions in a worker thread (database-tasks.ts), on their own connection to the database file.
 * In WAL mode that connection reads one committed state while the clinic keeps writing.
 */
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import Sqlite from 'better-sqlite3-multiple-ciphers';
import { Kysely, SqliteDialect } from 'kysely';
import {
  appliedMigrations,
  keyConnection,
  openEncryptedRaw,
  rekeyConnection,
} from '../db/connection';
import type { Database } from '../db/schema';
import type { StoredFile } from '../documents/store';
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
  /** The encrypted document files this database refers to. */
  documents: StoredFile[];
}

/** What a snapshot holds: compared with the manifest when a backup is read back. */
export interface SnapshotContents {
  schemaVersion: string;
  tables: Record<string, number>;
  heads: AuditHead[];
  documents: StoredFile[];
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

/** The document files the database refers to; none before migration 0007. */
function storedDocuments(raw: Sqlite.Database): StoredFile[] {
  const table = raw
    .prepare("select 1 from sqlite_master where type = 'table' and name = 'document_file'")
    .get();
  if (!table) return [];
  return raw
    .prepare(
      `select document_id as id, stored_size as size, stored_sha256 as sha256
         from document_file order by document_id`,
    )
    .all() as StoredFile[];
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

/** `VACUUM INTO` through a read-only connection of its own: the source is never written. */
function copyDatabase(databaseFile: string, keyHex: string, file: string): void {
  const source = new Sqlite(databaseFile, { fileMustExist: true, readonly: true, timeout: 5000 });
  try {
    keyConnection(source, keyHex);
    source.exec(`VACUUM INTO ${sqlString(file)}`);
  } finally {
    source.close();
  }
}

/** Checks an open snapshot and describes it. Throws SnapshotError when it is not usable. */
function describeSnapshot(raw: Sqlite.Database): SnapshotContents {
  if (!checkIntegrity(raw, 'full')) throw new SnapshotError('integrity_failed');
  const schemaVersion = appliedMigrations(raw).at(-1);
  if (!schemaVersion) throw new SnapshotError('snapshot_failed');
  return {
    schemaVersion,
    tables: tableCounts(raw),
    heads: auditHeads(raw),
    documents: storedDocuments(raw),
  };
}

/** Opens a snapshot file, checks its integrity and describes its contents. */
export function inspectSnapshot(file: string, keyHex: string): SnapshotContents {
  let raw: Sqlite.Database;
  try {
    raw = openEncryptedRaw(file, keyHex);
  } catch {
    throw new SnapshotError('snapshot_failed');
  }
  try {
    return describeSnapshot(raw);
  } finally {
    raw.close();
  }
}

/** Snapshots `databaseFile` to `file` (which must not exist), encrypted with a new random key. */
export async function createSnapshot(
  databaseFile: string,
  sourceKeyHex: string,
  file: string,
): Promise<SnapshotInfo> {
  const snapshotKey = randomBytes(32).toString('hex');
  let raw: Sqlite.Database | null = null;
  try {
    try {
      copyDatabase(databaseFile, sourceKeyHex, file);
      raw = openEncryptedRaw(file, sourceKeyHex);
      rekeyConnection(raw, snapshotKey);
      raw.close();
      raw = openEncryptedRaw(file, snapshotKey);
    } catch {
      throw new SnapshotError('snapshot_failed');
    }
    const { schemaVersion, tables, heads, documents } = describeSnapshot(raw);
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
      documents,
    };
  } catch (error) {
    raw?.close();
    rmSync(file, { force: true });
    throw error;
  }
}
