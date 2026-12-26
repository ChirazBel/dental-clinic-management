/**
 * Documents of the automatic backups, stored once per backup folder (T3.15):
 *
 *   <backup folder>/dcm-documents/<first two hex digits>/<SHA-256 of the file>.dcmdoc
 *
 * They are the encrypted files of documents/store.ts, copied as they are: each is encrypted with
 * its own key, which is only in the encrypted database inside the backups. A backup lists them
 * (id, size, SHA-256) in its authenticated manifest, so a file is used only if every byte is the
 * one that was backed up, whoever can write to the folder. The name says nothing about a patient.
 *
 * Documents never change and are never deleted from a clinic's register, so every later backup
 * needs the files of the earlier ones. Nothing here deletes a document for that reason: a backup
 * copied elsewhere, or made by another computer in the same folder, can never lose one to the
 * retention of old backups. (The two digits keep each folder small: FAT32 disks, common for USB
 * keys, hold fewer than 10 000 names of this length in one.)
 */
import { randomBytes } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isIntactFile, sha256, type StoredFile } from '../documents/store';

export const SEPARATE_DOCUMENTS_DIR = 'dcm-documents';
const PARTIAL_RE = /^[0-9a-f]{64}\.[0-9a-f]{12}\.partial$/;

/** Path of a document in a backup folder. The digest comes from a validated manifest or database. */
export const separateDocumentPath = (folder: string, digest: string) =>
  join(folder, SEPARATE_DOCUMENTS_DIR, digest.slice(0, 2), `${digest}.dcmdoc`);

/** The bytes of a file that is exactly the one described; null when missing, damaged, unreadable. */
export async function readIntactFile(path: string, file: StoredFile): Promise<Buffer | null> {
  try {
    const info = await stat(path);
    // Never open a pipe or a device, and never load more than what is expected.
    if (!info.isFile() || info.size !== file.size) return null;
    const data = await readFile(path);
    return sha256(data) === file.sha256 ? data : null;
  } catch {
    return null;
  }
}

/** fsync a directory so a rename survives a power cut. Not supported on Windows (ignored). */
export async function syncDirectory(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  try {
    const h = await open(dir, 'r');
    try {
      await h.sync();
    } finally {
      await h.close();
    }
  } catch {
    // Best effort: some file systems (network shares) refuse fsync on a directory.
  }
}

/** Writes a new file and flushes it to disk. */
export async function writeNewFile(path: string, data: Buffer): Promise<void> {
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(data);
    await file.sync();
  } finally {
    await file.close();
  }
}

/** The documents that are missing from a backup folder, or damaged in it. Reads them all. */
export async function missingSeparateDocuments(
  folder: string,
  files: readonly StoredFile[],
): Promise<StoredFile[]> {
  const missing: StoredFile[] = [];
  for (const file of files) {
    if (!(await isIntactFile(separateDocumentPath(folder, file.sha256), file))) missing.push(file);
  }
  return missing;
}

/**
 * Puts a document in a backup folder, replacing a damaged one. It gets its name only once it is
 * complete on disk, and is read back. False when the copy cannot be read back as it was written.
 */
export async function storeSeparateDocument(
  folder: string,
  file: StoredFile,
  data: Buffer,
): Promise<boolean> {
  const path = separateDocumentPath(folder, file.sha256);
  const partial = join(
    folder,
    SEPARATE_DOCUMENTS_DIR,
    `${file.sha256}.${randomBytes(6).toString('hex')}.partial`,
  );
  const created = await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeNewFile(partial, data);
    await rename(partial, path);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }
  await syncDirectory(dirname(path));
  if (created) {
    await syncDirectory(join(folder, SEPARATE_DOCUMENTS_DIR));
    await syncDirectory(folder);
  }
  return isIntactFile(path, file);
}

/** At start: copies that a crash or a power cut interrupted. */
export function removePartialSeparateDocuments(folder: string): void {
  const dir = join(folder, SEPARATE_DOCUMENTS_DIR);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return; // no document yet
  }
  for (const name of names) if (PARTIAL_RE.test(name)) rmSync(join(dir, name), { force: true });
}

/** Free bytes for this user on the disk of a folder; null when the system does not say. */
export async function freeSpace(folder: string): Promise<number | null> {
  try {
    const { bavail, bsize, blocks } = await statfs(folder);
    return blocks > 0 ? bavail * bsize : null;
  } catch {
    return null;
  }
}
