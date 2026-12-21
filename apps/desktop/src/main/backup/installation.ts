/**
 * Checks of the installed database used around a restore swap (and at startup).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { appliedMigrations, openEncryptedRaw } from '../db/connection';
import { MIGRATIONS } from '../db/migrations';
import { loadOrCreateDatabaseKey, type OsCredentialProtection } from '../security/keystore';
import { DB_FILE, KEY_FILE } from './restore-journal';
import { checkIntegrity } from './snapshot';

export interface KeyAccess {
  os: OsCredentialProtection;
  allowInsecureDevKey: boolean;
}

/**
 * True when the database in `dataDir` opens with its key file, passes quick_check and has a
 * schema this application knows. Never creates a key.
 */
export async function verifyInstallation(dataDir: string, access: KeyAccess): Promise<boolean> {
  const dbFile = join(dataDir, DB_FILE);
  const keyFile = join(dataDir, KEY_FILE);
  if (!existsSync(dbFile) || !existsSync(keyFile)) return false;
  try {
    const key = await loadOrCreateDatabaseKey({
      file: keyFile,
      existingDatabaseFile: dbFile,
      os: access.os,
      allowInsecureDevKey: access.allowInsecureDevKey,
    });
    const raw = openEncryptedRaw(dbFile, key.hex);
    try {
      const version = appliedMigrations(raw).at(-1);
      return checkIntegrity(raw, 'quick') && version !== undefined && version in MIGRATIONS;
    } finally {
      raw.close();
    }
  } catch {
    return false;
  }
}
