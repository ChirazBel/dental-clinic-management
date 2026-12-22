/**
 * Encryption at rest, checked on the files themselves (review finding M1).
 *
 * `PRAGMA cipher` only reports the cipher a connection is configured with: a plaintext database
 * reports one too. The security page therefore looks at what is on disk:
 *
 * 1. The database file must not start with SQLite's plaintext header ("SQLite format 3\0"); an
 *    encrypted SQLCipher file starts with its random salt.
 * 2. The write-ahead log, when present, must hold no plaintext copy of page 1 (the WAL frame
 *    headers are plaintext by design; the pages they carry are encrypted with the database).
 * 3. A connection opened without the key must be refused (SQLITE_NOTADB): read-only, no key, so
 *    it changes nothing and never checkpoints.
 *
 * Only codes and booleans come out: never a path, a key or file content.
 */
import { open, stat } from 'node:fs/promises';
import Sqlite from 'better-sqlite3-multiple-ciphers';

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');
const WAL_MAGIC = new Set([0x377f0682, 0x377f0683]);
const WAL_HEADER = 32;
const FRAME_HEADER = 24;
/** Frames inspected at most (SQLite checkpoints at about 1 000 pages by default). */
const MAX_FRAMES = 20_000;

export type AtRestProblem =
  'plaintext_database' | 'plaintext_wal' | 'readable_without_key' | 'unreadable_database';

export interface AtRestInspection {
  /** The database file starts with SQLite's plaintext header. */
  plaintextHeader: boolean;
  wal: 'absent' | 'present';
  /** WAL frames carrying a plaintext page 1. */
  plaintextWalFrames: number;
  /** A connection without the key could read the schema. */
  readableWithoutKey: boolean;
}

export type AtRestAssessment =
  { encrypted: true; wal: 'absent' | 'present' } | { encrypted: false; problem: AtRestProblem };

async function readStart(file: string, length: number): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function plaintextPageOneFrames(walFile: string): Promise<number | null> {
  let size: number;
  try {
    size = (await stat(walFile)).size;
  } catch {
    return null; // No WAL file.
  }
  if (size < WAL_HEADER) return 0;
  const handle = await open(walFile, 'r');
  try {
    const header = Buffer.alloc(WAL_HEADER);
    await handle.read(header, 0, WAL_HEADER, 0);
    if (!WAL_MAGIC.has(header.readUInt32BE(0))) return 0; // Not a WAL SQLite would replay.
    const pageSize = header.readUInt32BE(8);
    if (pageSize < 512 || pageSize > 65_536) return 0;
    const frame = Buffer.alloc(FRAME_HEADER + SQLITE_HEADER.length);
    let found = 0;
    let offset = WAL_HEADER;
    for (let i = 0; i < MAX_FRAMES && offset + FRAME_HEADER + pageSize <= size; i += 1) {
      await handle.read(frame, 0, frame.length, offset);
      const pageNumber = frame.readUInt32BE(0);
      if (pageNumber === 1 && frame.subarray(FRAME_HEADER).equals(SQLITE_HEADER)) found += 1;
      offset += FRAME_HEADER + pageSize;
    }
    return found;
  } finally {
    await handle.close();
  }
}

function readableWithoutKey(file: string): boolean {
  let connection: Sqlite.Database | null = null;
  try {
    connection = new Sqlite(file, { readonly: true, fileMustExist: true });
    connection.prepare('select count(*) from sqlite_master').get();
    return true;
  } catch {
    return false; // SQLITE_NOTADB: the file cannot be read without the key.
  } finally {
    connection?.close();
  }
}

export async function inspectDatabaseFiles(file: string): Promise<AtRestInspection> {
  const start = await readStart(file, SQLITE_HEADER.length);
  const walFrames = await plaintextPageOneFrames(`${file}-wal`);
  return {
    plaintextHeader: start.equals(SQLITE_HEADER),
    wal: walFrames === null ? 'absent' : 'present',
    plaintextWalFrames: walFrames ?? 0,
    readableWithoutKey: readableWithoutKey(file),
  };
}

/** Whether the database is encrypted on disk, from the files themselves. */
export async function assessEncryptionAtRest(file: string): Promise<AtRestAssessment> {
  let inspection: AtRestInspection;
  try {
    inspection = await inspectDatabaseFiles(file);
  } catch {
    return { encrypted: false, problem: 'unreadable_database' };
  }
  if (inspection.plaintextHeader) return { encrypted: false, problem: 'plaintext_database' };
  if (inspection.plaintextWalFrames > 0) return { encrypted: false, problem: 'plaintext_wal' };
  if (inspection.readableWithoutKey) return { encrypted: false, problem: 'readable_without_key' };
  return { encrypted: true, wal: inspection.wal };
}
