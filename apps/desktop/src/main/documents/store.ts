/**
 * Encrypted files of the patient documents, in `<data>/documents/<document id>.dcmdoc` (T3.6).
 *
 *   "DCMDOC" 0x00 0x01 | 12-byte nonce | AES-256-GCM ciphertext | 16-byte tag
 *
 * Every file has its own random key, kept in the `document_file` table: inside the encrypted
 * database, so a restored database opens its documents on any computer, and useless without it.
 * The document id is authenticated with the content: a file renamed to another id does not open.
 * Files are written once and never changed. The clear content is only ever in memory.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import { mkdir, open, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_DOCUMENT_BYTES, type DocumentType } from '../../shared/documents';
import { fileDigest } from '../backup/format';

/** Folder in the data directory, and prefix of the parts of a backup that hold documents. */
export const DOCUMENTS_DIR = 'documents';
const MAGIC = Buffer.from([0x44, 0x43, 0x4d, 0x44, 0x4f, 0x43, 0x00, 0x01]); // DCMDOC\0\1
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const EXTENSION = '.dcmdoc';
const PARTIAL_RE = /^[0-9a-f-]{36}\.dcmdoc\.partial$/;

export type DocumentErrorCode =
  | 'document_unreadable'
  | 'document_type'
  | 'document_too_large'
  | 'document_exists'
  | 'document_not_found'
  | 'document_withdrawn'
  | 'document_missing'
  | 'document_damaged'
  | 'storage_full'
  | 'stale_version';

export class DocumentError extends Error {
  constructor(readonly code: DocumentErrorCode) {
    super(code);
    this.name = 'DocumentError';
  }
}

/** An encrypted file as the database describes it. */
export interface StoredFile {
  id: string;
  size: number;
  sha256: string;
}

export const documentFileName = (id: string) => `${id}${EXTENSION}`;

export const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

const aad = (id: string) => Buffer.from(`dcm-document-v1:${id}`, 'utf8');

export function encryptDocument(id: string, keyHex: string, content: Buffer): Buffer {
  const nonce = randomBytes(NONCE_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), nonce);
  cipher.setAAD(aad(id));
  return Buffer.concat([MAGIC, nonce, cipher.update(content), cipher.final(), cipher.getAuthTag()]);
}

/** Throws DocumentError `document_damaged` for anything but the exact file that was written. */
export function decryptDocument(id: string, keyHex: string, file: Buffer): Buffer {
  const start = MAGIC.length + NONCE_LENGTH;
  if (file.length < start + TAG_LENGTH || !file.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new DocumentError('document_damaged');
  }
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(keyHex, 'hex'),
      file.subarray(MAGIC.length, start),
      { authTagLength: TAG_LENGTH },
    );
    decipher.setAAD(aad(id));
    decipher.setAuthTag(file.subarray(file.length - TAG_LENGTH));
    return Buffer.concat([
      decipher.update(file.subarray(start, file.length - TAG_LENGTH)),
      decipher.final(),
    ]);
  } catch {
    throw new DocumentError('document_damaged');
  }
}

/** Type from the first bytes; null when it is not one the application accepts. */
export function detectDocumentType(content: Buffer): DocumentType | null {
  const startsWith = (...bytes: number[]) =>
    content.subarray(0, bytes.length).equals(Buffer.from(bytes));
  if (startsWith(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  const ascii = (from: number, to: number) => content.subarray(from, to).toString('latin1');
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  // Some programs write a few bytes before the header; PDF readers accept it in the first 1024.
  if (ascii(0, 1024).includes('%PDF-')) return 'application/pdf';
  return null;
}

/** Reads a file the user chose. Never reads more than the limit, whatever the file claims. */
export async function readChosenDocument(
  path: string,
): Promise<{ content: Buffer; type: DocumentType }> {
  let content: Buffer;
  try {
    // A device or a pipe could block for ever on opening.
    if (!(await stat(path)).isFile()) throw new DocumentError('document_unreadable');
    const file = await open(path, 'r');
    try {
      const { size } = await file.stat();
      if (size > MAX_DOCUMENT_BYTES) throw new DocumentError('document_too_large');
      const buffer = Buffer.alloc(size);
      let length = 0;
      while (length < size) {
        const { bytesRead } = await file.read(buffer, length, size - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      content = buffer.subarray(0, length);
    } finally {
      await file.close();
    }
  } catch (error) {
    throw error instanceof DocumentError ? error : new DocumentError('document_unreadable');
  }
  const type = detectDocumentType(content);
  if (!type) throw new DocumentError('document_type');
  return { content, type };
}

/**
 * Writes the encrypted file under its temporary name, flushed to disk. The caller renames it in
 * the transaction that records the document, so that a recorded document always has its file.
 */
export async function writePartialDocument(dir: string, id: string, data: Buffer): Promise<string> {
  const partial = join(dir, `${documentFileName(id)}.partial`);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = await open(partial, 'wx', 0o600);
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
    return partial;
  } catch (error) {
    rmSync(partial, { force: true });
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 'ENOSPC' || code === 'EDQUOT') throw new DocumentError('storage_full');
    throw error;
  }
}

/** At start: files left by an import that a crash or a power cut interrupted. */
export function removePartialDocuments(dir: string): number {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0; // no document yet
  }
  const partial = names.filter((name) => PARTIAL_RE.test(name));
  for (const name of partial) rmSync(join(dir, name), { force: true });
  return partial.length;
}

/** The encrypted file of a document, for reading it. */
export async function readStoredDocument(dir: string, id: string): Promise<Buffer> {
  try {
    return await readFile(join(dir, documentFileName(id)));
  } catch (error) {
    const missing = (error as { code?: unknown } | null)?.code === 'ENOENT';
    throw new DocumentError(missing ? 'document_missing' : 'document_unreadable');
  }
}

/** Whether a file is there, byte for byte the one described. Reads it in small pieces. */
export async function isIntactFile(path: string, file: StoredFile): Promise<boolean> {
  try {
    const info = await stat(path);
    // A pipe or a device named like a document is never opened: it could block for ever.
    if (!info.isFile() || info.size !== file.size) return false;
    return (await fileDigest(path)).sha256 === file.sha256;
  } catch {
    return false; // Missing or unreadable: reported by the caller.
  }
}

/** The files that are on disk exactly as the database describes them. */
export async function intactFiles(
  dir: string,
  files: readonly StoredFile[],
): Promise<StoredFile[]> {
  const intact: StoredFile[] = [];
  for (const file of files) {
    if (await isIntactFile(join(dir, documentFileName(file.id)), file)) intact.push(file);
  }
  return intact;
}
