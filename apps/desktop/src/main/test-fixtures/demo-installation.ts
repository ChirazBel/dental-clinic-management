/** The folder of the invented clinic of `npm run demo` (TASKS T3.11). Development only. */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clinicDateKey } from '@dcm/i18n';
import { DB_FILE, KEY_FILE } from '../backup/restore-journal';
import { openDatabase } from '../db/connection';
import { loadOrCreateDatabaseKey, type OsCredentialProtection } from '../security/keystore';
import { DeviceContext } from '../services/device';
import { fillDemoClinic } from './demo-clinic';

/** Written last. Only a folder that has it is ever deleted. */
export const DEMO_FILE = 'demo-clinic.json';

export interface DemoInfo {
  /** The day the clinic was made for: its appointments are around it. */
  day: string;
  /** Kept in clear: it opens nothing but backups of invented data. */
  recoveryCode: string;
}

const refuse = () => Promise.reject(new Error('not available outside Electron'));
/**
 * This runs in Node, which cannot reach the credential store Electron uses. The key is therefore
 * a development key, which only unpackaged builds accept, and only when asked to.
 */
const NO_OS_PROTECTION = {
  isAsyncEncryptionAvailable: () => Promise.resolve(false),
  encryptStringAsync: refuse,
  decryptStringAsync: refuse,
} as OsCredentialProtection;

export function readDemo(dir: string): DemoInfo | null {
  const file = join(dir, DEMO_FILE);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as DemoInfo) : null;
}

/** Opens the invented clinic of that folder, made on first use or again with `fresh`. */
export async function prepareDemo(
  dir: string,
  { fresh = false, now = new Date() } = {},
): Promise<DemoInfo & { created: boolean }> {
  const existing = readDemo(dir);
  if (existing && !fresh) return { ...existing, created: false };
  if (!existing && existsSync(dir)) throw new Error(`${dir} is not a demonstration: left alone`);

  // Made next to its place, then moved: an interruption never leaves half a clinic there.
  const partial = `${dir}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  const file = join(partial, DB_FILE);
  const key = await loadOrCreateDatabaseKey({
    file: join(partial, KEY_FILE),
    existingDatabaseFile: file,
    os: NO_OS_PROTECTION,
    allowInsecureDevKey: true,
  });
  const local = await openDatabase({ file, keyHex: key.hex });
  let info: DemoInfo;
  try {
    const device = await DeviceContext.load(local.db);
    const { recoveryCode } = await fillDemoClinic({ local, device, dataDir: partial }, now);
    info = { day: clinicDateKey(now), recoveryCode };
  } finally {
    await local.close();
  }
  writeFileSync(join(partial, DEMO_FILE), JSON.stringify(info, null, 2));
  if (existing) rmSync(dir, { recursive: true, force: true });
  renameSync(partial, dir);
  return { ...info, created: true };
}
