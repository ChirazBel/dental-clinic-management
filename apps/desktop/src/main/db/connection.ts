import Sqlite from 'better-sqlite3-multiple-ciphers';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { bundledMigrationProvider } from './migrations';
import type { Database } from './schema';

export class DatabaseOpenError extends Error {
  constructor(
    message: string,
    readonly code:
      'invalid_key' | 'encryption_unavailable' | 'wrong_key_or_corrupt' | 'migration_failed',
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'DatabaseOpenError';
  }
}

export interface OpenDatabaseOptions {
  /** Path to the database file, or ':memory:' for tests that do not exercise encryption. */
  file: string;
  /** 64-hex-character raw key. Required for file databases: unencrypted files are never created. */
  keyHex: string | null;
}

export interface LocalDatabase {
  db: Kysely<Database>;
  raw: Sqlite.Database;
  close(): Promise<void>;
}

/** Exactly 256 bits as 64 lower-case hexadecimal characters: the only form ever accepted. */
const KEY_RE = /^[0-9a-f]{64}$/;

/** Runtime check (callers may be untyped): a string of exactly 64 lower-case hex digits. */
export function isValidDatabaseKey(key: unknown): key is string {
  return typeof key === 'string' && KEY_RE.test(key);
}

/**
 * Opens (and creates if needed) the encrypted local database, applies pending migrations
 * and returns a typed Kysely handle.
 */
export async function openDatabase(options: OpenDatabaseOptions): Promise<LocalDatabase> {
  const inMemory = options.file === ':memory:';
  if (!inMemory && options.file.trim() === '') {
    // SQLite would silently create an unencrypted temporary database.
    throw new TypeError('A database file path is required');
  }
  if (!inMemory && !isValidDatabaseKey(options.keyHex)) {
    // The message never includes the rejected value.
    throw new DatabaseOpenError('A valid 256-bit encryption key is required', 'invalid_key');
  }

  const raw = new Sqlite(options.file);
  try {
    if (!inMemory) keyConnection(raw, options.keyHex as string);
    try {
      raw.prepare('select count(*) from sqlite_master').get();
    } catch {
      // No `cause`: the driver error is not needed and is kept out of logs entirely.
      throw new DatabaseOpenError(
        'Cannot read database: wrong key or corrupt file',
        'wrong_key_or_corrupt',
      );
    }
    raw.pragma('journal_mode = WAL');
    // FULL: a committed payment or clinical note must survive a power cut.
    raw.pragma('synchronous = FULL');
    raw.pragma('foreign_keys = ON');
    raw.pragma('busy_timeout = 5000');
    raw.pragma('secure_delete = ON');
  } catch (error) {
    raw.close();
    throw error;
  }

  const db = new Kysely<Database>({ dialect: new SqliteDialect({ database: raw }) });
  const migrator = new Migrator({ db, provider: bundledMigrationProvider });
  const { error } = await migrator.migrateToLatest();
  if (error) {
    await db.destroy();
    throw new DatabaseOpenError('Database migration failed', 'migration_failed', { cause: error });
  }

  return {
    db,
    raw,
    close: () => db.destroy(),
  };
}

/**
 * Applies the SQLCipher key to a fresh connection. The key must already be validated as 64 hex
 * digits (so it cannot break out of the SQL literal); driver errors are replaced so that no
 * message can carry it. Temporary data (sorting, VACUUM) is kept in memory: SQLite temp files are
 * not encrypted.
 */
export function keyConnection(raw: Sqlite.Database, keyHex: string): void {
  if (!isValidDatabaseKey(keyHex)) {
    throw new DatabaseOpenError('A valid 256-bit encryption key is required', 'invalid_key');
  }
  try {
    // SQLCipher v4 format; the raw key skips the password KDF since it is already random.
    raw.pragma(`cipher='sqlcipher'`);
    raw.pragma('legacy=4');
    raw.pragma(`key="x'${keyHex}'"`);
    raw.pragma('temp_store = MEMORY');
  } catch {
    throw new DatabaseOpenError('The encryption extension rejected the key', 'invalid_key');
  }
  if (raw.pragma('cipher', { simple: true }) !== 'sqlcipher') {
    throw new DatabaseOpenError('SQLCipher encryption is not active', 'encryption_unavailable');
  }
}

/**
 * Opens an encrypted database file without migrating it (backup snapshots, restore staging).
 * Throws DatabaseOpenError('wrong_key_or_corrupt') if the key does not open it.
 */
export function openEncryptedRaw(file: string, keyHex: string): Sqlite.Database {
  const raw = new Sqlite(file, { fileMustExist: true });
  try {
    keyConnection(raw, keyHex);
    try {
      raw.prepare('select count(*) from sqlite_master').get();
    } catch {
      throw new DatabaseOpenError(
        'Cannot read database: wrong key or corrupt file',
        'wrong_key_or_corrupt',
      );
    }
    return raw;
  } catch (error) {
    raw.close();
    throw error;
  }
}

/** Changes the key of an open database (SQLCipher rekey). */
export function rekeyConnection(raw: Sqlite.Database, newKeyHex: string): void {
  if (!isValidDatabaseKey(newKeyHex)) {
    throw new DatabaseOpenError('A valid 256-bit encryption key is required', 'invalid_key');
  }
  try {
    raw.pragma(`rekey="x'${newKeyHex}'"`);
  } catch {
    throw new DatabaseOpenError('The database could not be re-keyed', 'invalid_key');
  }
}

/** Names of the migrations recorded in a raw database, in order (empty for a new database). */
export function appliedMigrations(raw: Sqlite.Database): string[] {
  const table = raw
    .prepare("select name from sqlite_master where type = 'table' and name = 'kysely_migration'")
    .get();
  if (!table) return [];
  return (
    raw.prepare('select name from kysely_migration order by name').all() as { name: string }[]
  ).map((r) => r.name);
}

export async function currentSchemaVersion(db: Kysely<Database>): Promise<string | null> {
  const migrator = new Migrator({ db, provider: bundledMigrationProvider });
  const migrations = await migrator.getMigrations();
  return migrations.filter((m) => m.executedAt).at(-1)?.name ?? null;
}
