import Sqlite from 'better-sqlite3-multiple-ciphers';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { bundledMigrationProvider } from './migrations';
import type { Database } from './schema';

export class DatabaseOpenError extends Error {
  constructor(
    message: string,
    readonly code: 'wrong_key_or_corrupt' | 'migration_failed',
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

const KEY_RE = /^[0-9a-f]{64}$/;

/**
 * Opens (and creates if needed) the encrypted local database, applies pending migrations
 * and returns a typed Kysely handle.
 */
export async function openDatabase(options: OpenDatabaseOptions): Promise<LocalDatabase> {
  const inMemory = options.file === ':memory:';
  if (!inMemory && (options.keyHex === null || !KEY_RE.test(options.keyHex))) {
    throw new TypeError('An encryption key is required for an on-disk database');
  }

  const raw = new Sqlite(options.file);
  try {
    if (!inMemory) {
      // SQLCipher v4 format; the raw key skips the password KDF since it is already random.
      raw.pragma(`cipher='sqlcipher'`);
      raw.pragma('legacy=4');
      raw.pragma(`key="x'${options.keyHex}'"`);
    }
    try {
      raw.prepare('select count(*) from sqlite_master').get();
    } catch (cause) {
      throw new DatabaseOpenError(
        'Cannot read database: wrong key or corrupt file',
        'wrong_key_or_corrupt',
        { cause },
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

export async function currentSchemaVersion(db: Kysely<Database>): Promise<string | null> {
  const migrator = new Migrator({ db, provider: bundledMigrationProvider });
  const migrations = await migrator.getMigrations();
  return migrations.filter((m) => m.executedAt).at(-1)?.name ?? null;
}
