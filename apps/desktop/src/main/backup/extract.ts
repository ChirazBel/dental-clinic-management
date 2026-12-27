/**
 * Full verification of a backup file: authenticate every byte, extract the database snapshot to
 * a work directory (it stays encrypted under its snapshot key), open it, run integrity_check and
 * compare it with the manifest. Every document in the backup must be one the database describes,
 * byte for byte. Used after every backup and before every restore. The files of documents stored
 * next to the backup (`manifest.documents`) are not read here: the callers check them.
 */
import { rmSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { documentFileName, DOCUMENTS_DIR } from '../documents/store';
import { inlineDatabaseTasks, type DatabaseTasks } from './database-tasks';
import {
  BackupFormatError,
  readBackupFile,
  SNAPSHOT_PART,
  type BackupHeader,
  type BackupManifest,
  type PartSink,
} from './format';
import { SnapshotError, type SnapshotContents } from './snapshot';

export interface ExtractedBackup {
  header: BackupHeader;
  manifest: BackupManifest;
  /** The snapshot file, encrypted with `manifest.snapshot_key`. */
  snapshotFile: string;
}

/** Name of the part of a backup that holds the encrypted file of a document. */
export const documentPart = (id: string) => `${DOCUMENTS_DIR}/${documentFileName(id)}`;
const DOCUMENT_PART_RE = /^documents\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.dcmdoc)$/;

class FileSink implements PartSink {
  private handle: Promise<FileHandle>;
  constructor(path: string) {
    this.handle = open(path, 'wx', 0o600);
  }
  async write(data: Buffer): Promise<void> {
    await (await this.handle).write(data);
  }
  async end(): Promise<void> {
    const h = await this.handle;
    await h.sync();
    await h.close();
  }
  async abort(): Promise<void> {
    try {
      await (await this.handle).close();
    } catch {
      // already closed
    }
  }
}

/**
 * Throws BackupFormatError: format codes for the container, `invalid_content` when the snapshot
 * or the documents do not match the manifest, or integrity_check fails. On failure the extracted
 * snapshot is removed. `documentsDir`: existing folder that receives the documents, which are
 * otherwise only checked; the caller removes it on failure.
 */
export async function extractBackup(
  file: string,
  bmk: Buffer,
  workDir: string,
  tasks: DatabaseTasks = inlineDatabaseTasks,
  documentsDir: string | null = null,
): Promise<ExtractedBackup> {
  const snapshotFile = join(workDir, 'snapshot.db');
  let snapshot: FileSink | null = null;
  let current: FileSink | null = null;
  try {
    const { header, manifest } = await readBackupFile(file, bmk, {
      onPart: (info) => {
        if (info.name === SNAPSHOT_PART && !snapshot) {
          return (current = snapshot = new FileSink(snapshotFile));
        }
        // The file name is a fixed pattern (a document id): never a path from the backup.
        const document = DOCUMENT_PART_RE.exec(info.name)?.[1];
        if (!document || !documentsDir) return null;
        return (current = new FileSink(join(documentsDir, document)));
      },
    });
    if (!snapshot || !manifest.parts.some((p) => p.name === SNAPSHOT_PART)) {
      throw new BackupFormatError('invalid_content');
    }
    let contents: SnapshotContents;
    try {
      contents = await tasks.inspect(snapshotFile, manifest.snapshot_key);
    } catch (error) {
      // Only a verdict on the snapshot says the backup is bad; a stopped worker does not.
      if (error instanceof SnapshotError) throw new BackupFormatError('invalid_content');
      throw error;
    }
    if (contents.schemaVersion !== manifest.schema_version) {
      throw new BackupFormatError('invalid_content');
    }
    const expected = manifest.tables;
    const keys = new Set([...Object.keys(contents.tables), ...Object.keys(expected)]);
    for (const k of keys) {
      if (contents.tables[k] !== expected[k]) throw new BackupFormatError('invalid_content');
    }
    if (JSON.stringify(contents.heads) !== JSON.stringify(sortHeads(manifest.audit.heads))) {
      throw new BackupFormatError('invalid_content');
    }
    // One that is absent was already missing or damaged when the backup was made, which was said
    // then (`missing_documents`); it is no reason to refuse everything else.
    const described = new Map(contents.documents.map((d) => [documentPart(d.id), d]));
    for (const part of manifest.parts.filter((p) => p.name.startsWith(`${DOCUMENTS_DIR}/`))) {
      const document = described.get(part.name);
      if (document?.size !== part.size || document.sha256 !== part.sha256) {
        throw new BackupFormatError('invalid_content');
      }
    }
    const byId = new Map(contents.documents.map((d) => [d.id, d]));
    for (const listed of manifest.documents ?? []) {
      const document = byId.get(listed.id);
      if (document?.size !== listed.size || document.sha256 !== listed.sha256) {
        throw new BackupFormatError('invalid_content');
      }
      byId.delete(listed.id); // listed once
    }
    return { header, manifest, snapshotFile };
  } catch (error) {
    await (current as FileSink | null)?.abort();
    rmSync(snapshotFile, { force: true });
    throw error;
  }
}

function sortHeads(heads: BackupManifest['audit']['heads']) {
  return [...heads]
    .sort((a, b) => (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0))
    .map((h) => ({ deviceId: h.deviceId, hash: h.hash, entries: h.entries }));
}
