/**
 * Brings the encrypted files of patient documents back from backups when they are missing or
 * damaged on this computer, without restoring anything else (T3.16).
 *
 * The database still describes every document: the size and SHA-256 of its encrypted file, and its
 * key. Only a file that is, byte for byte, the one that was lost is therefore ever put back,
 * whoever can write to the backup folder, and nothing else of a backup is used. Two places are
 * searched: the documents that automatic backups keep next to them, then, newest first, the
 * `.dcmbackup` files that hold documents. Those open with the clinic's own backup keys, so no
 * recovery code is asked for. A file is complete on disk before it takes the place of a bad one.
 */
import { renameSync, rmSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { DocumentRecovery } from '../../shared/documents';
import {
  documentFileName,
  DocumentError,
  isIntactFile,
  sha256,
  writePartialDocument,
  type StoredFile,
} from '../documents/store';
import { documentPart } from './extract';
import {
  BACKUP_FILE_RE,
  BackupFormatError,
  readBackupFile,
  readBackupHeader,
  readBackupManifest,
  SEPARATE_DOCUMENTS_FORMAT,
  type PartSink,
} from './format';
import { readIntactFile, separateDocumentPath, syncDirectory } from './separate-documents';

export interface RecoveryInput {
  /** Folder of the encrypted documents of this computer. */
  documentsDir: string;
  /** The documents that should be there, as the database describes them. */
  expected: readonly StoredFile[];
  /** Backup folders, or one backup file the user chose. */
  source: { folders: readonly string[] } | { file: string };
  clinicId: string;
  /** Backup master key of a key id; null when this installation does not know it. */
  keyOf(keyId: string): Buffer | null;
}

/** Ends the reading of a backup once it has given everything that was wanted from it. */
class AllFound extends Error {}

/**
 * Adds to `result` as it goes, so that the caller knows what was done even if this throws: a full
 * disk (DocumentError), or a chosen file that is not a backup of this clinic (BackupFormatError).
 */
export async function recoverDocuments(
  input: RecoveryInput,
  result: DocumentRecovery,
): Promise<void> {
  const { documentsDir, expected, source } = input;
  /** Still to be found, by document id. */
  const wanted = new Map<string, StoredFile>();
  for (const file of expected) {
    result.checked += 1;
    if (!(await isIntactFile(join(documentsDir, documentFileName(file.id)), file)))
      wanted.set(file.id, file);
  }
  result.missing = wanted.size;

  const putBack = async (file: StoredFile, data: Buffer) => {
    const partial = await writePartialDocument(documentsDir, file.id, data);
    try {
      // Read back before it replaces anything: this disk may be the one that failed.
      if (!(await isIntactFile(partial, file))) throw new DocumentError('document_unreadable');
      renameSync(partial, join(documentsDir, documentFileName(file.id)));
    } catch (error) {
      rmSync(partial, { force: true });
      throw error;
    }
    await syncDirectory(documentsDir);
    wanted.delete(file.id);
    result.recovered += 1;
  };

  const searchStored = async (folder: string) => {
    for (const file of [...wanted.values()]) {
      const data = await readIntactFile(separateDocumentPath(folder, file.sha256), file);
      if (data) await putBack(file, data);
    }
  };

  const searchBackup = async (path: string, chosen: boolean) => {
    if (!(await stat(path)).isFile()) throw new BackupFormatError('not_a_backup');
    const { header } = await readBackupHeader(path);
    const key = header.clinic_id === input.clinicId ? input.keyOf(header.key_id) : null;
    if (!key) {
      if (chosen) throw new BackupFormatError('wrong_key');
      return; // another clinic can use the same folder
    }
    try {
      if (chosen) await searchStored(dirname(path));
      if (header.format === SEPARATE_DOCUMENTS_FORMAT || wanted.size === 0) return;
      // The manifest is at the beginning: most files need not be read any further.
      const { manifest } = await readBackupManifest(path, key);
      const parts = new Map(manifest.parts.map((p) => [p.name, p]));
      const inside = new Map<string, StoredFile>();
      for (const file of wanted.values()) {
        const part = parts.get(documentPart(file.id));
        if (part?.size === file.size && part.sha256 === file.sha256) inside.set(part.name, file);
      }
      if (inside.size === 0) return;
      await readBackupFile(path, key, {
        onPart: ({ name }): PartSink | null => {
          const file = inside.get(name);
          if (!file) return null;
          const pieces: Buffer[] = [];
          return {
            write: (data) => {
              pieces.push(data);
            },
            end: async () => {
              const data = Buffer.concat(pieces);
              if (sha256(data) !== file.sha256) throw new BackupFormatError('damaged');
              await putBack(file, data);
              inside.delete(name);
              if (inside.size === 0) throw new AllFound();
            },
          };
        },
      });
    } catch (error) {
      if (!(error instanceof AllFound)) throw error;
    } finally {
      key.fill(0);
    }
  };

  /** A damaged backup is counted and passed over; a full disk here stops the search. */
  const tryBackup = async (path: string, chosen: boolean) => {
    try {
      await searchBackup(path, chosen);
    } catch (error) {
      const code = error instanceof BackupFormatError ? error.code : null;
      const damaged = code === 'damaged' || code === 'invalid_content';
      if (error instanceof DocumentError || (chosen && !damaged)) throw error;
      result.unreadableBackups += 1;
    }
  };

  if ('file' in source) {
    await tryBackup(source.file, true);
    return;
  }
  if (wanted.size === 0) return;
  const backups: string[] = [];
  for (const folder of source.folders) {
    try {
      const names = await readdir(folder);
      backups.push(...names.filter((n) => BACKUP_FILE_RE.test(n)).map((n) => join(folder, n)));
    } catch {
      result.unavailableFolders += 1;
      continue;
    }
    await searchStored(folder);
  }
  // The name starts with the date and time of the backup.
  backups.sort((a, b) => (basename(a) < basename(b) ? 1 : -1));
  for (const path of backups) {
    if (wanted.size === 0) break;
    await tryBackup(path, false);
  }
}
