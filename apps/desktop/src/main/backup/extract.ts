/**
 * Full verification of a backup file: authenticate every byte, extract the database snapshot to
 * a work directory (it stays encrypted under its snapshot key), open it, run integrity_check and
 * compare it with the manifest. Used after every backup and before every restore.
 */
import { rmSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type Sqlite from 'better-sqlite3-multiple-ciphers';
import { appliedMigrations, openEncryptedRaw } from '../db/connection';
import {
  BackupFormatError,
  readBackupFile,
  SNAPSHOT_PART,
  type BackupHeader,
  type BackupManifest,
  type PartSink,
} from './format';
import { auditHeads, checkIntegrity, tableCounts } from './snapshot';

export interface ExtractedBackup {
  header: BackupHeader;
  manifest: BackupManifest;
  /** The snapshot file, encrypted with `manifest.snapshot_key`. */
  snapshotFile: string;
}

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
 * does not match its manifest or fails integrity_check. On failure the extracted file is removed.
 */
export async function extractBackup(
  file: string,
  bmk: Buffer,
  workDir: string,
): Promise<ExtractedBackup> {
  const snapshotFile = join(workDir, 'snapshot.db');
  let sink: FileSink | null = null;
  try {
    const { header, manifest } = await readBackupFile(file, bmk, {
      onPart: (info) => {
        if (info.name !== SNAPSHOT_PART || sink) return null;
        sink = new FileSink(snapshotFile);
        return sink;
      },
    });
    if (!sink || !manifest.parts.some((p) => p.name === SNAPSHOT_PART)) {
      throw new BackupFormatError('invalid_content');
    }
    let raw: Sqlite.Database | null = null;
    try {
      try {
        raw = openEncryptedRaw(snapshotFile, manifest.snapshot_key);
      } catch {
        throw new BackupFormatError('invalid_content');
      }
      if (!checkIntegrity(raw, 'full')) throw new BackupFormatError('invalid_content');
      if (appliedMigrations(raw).at(-1) !== manifest.schema_version) {
        throw new BackupFormatError('invalid_content');
      }
      const counts = tableCounts(raw);
      const expected = manifest.tables;
      const keys = new Set([...Object.keys(counts), ...Object.keys(expected)]);
      for (const k of keys) {
        if (counts[k] !== expected[k]) throw new BackupFormatError('invalid_content');
      }
      const heads = auditHeads(raw);
      if (JSON.stringify(heads) !== JSON.stringify(sortHeads(manifest.audit.heads))) {
        throw new BackupFormatError('invalid_content');
      }
    } finally {
      raw?.close();
    }
    return { header, manifest, snapshotFile };
  } catch (error) {
    await (sink as FileSink | null)?.abort();
    rmSync(snapshotFile, { force: true });
    throw error;
  }
}

function sortHeads(heads: BackupManifest['audit']['heads']) {
  return [...heads]
    .sort((a, b) => (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0))
    .map((h) => ({ deviceId: h.deviceId, hash: h.hash, entries: h.entries }));
}
