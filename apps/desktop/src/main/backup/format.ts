/**
 * Backup container format v1 (`*.dcmbackup`, docs/PHASE2_PLAN.md §6.3).
 *
 * ```
 * "DCMBKP" 0x00 0x01              magic and format version (8 bytes)
 * u32 big-endian header length
 * header                          canonical JSON (sorted keys, no whitespace), see HeaderSchema
 * chunk 0 … chunk n               AES-256-GCM(DEK) of the plaintext stream, `chunk_size` bytes
 *                                 each (the last may be shorter) followed by a 16-byte tag
 * ```
 *
 * - The header is authenticated: its SHA-256 (computed without `wrapped_dek`) is the associated
 *   data of the DEK wrap and of every chunk. Changing any header byte, or moving the body of one
 *   backup under the header of another, makes decryption fail.
 * - The body uses the STREAM construction: nonce = 8-byte random prefix ‖ u32 chunk index, and
 *   the associated data carries the index and a "last chunk" flag. Any modified, removed,
 *   reordered, appended or truncated chunk fails authentication.
 * - Keys: the per-backup data key (DEK) is wrapped by the backup master key (BMK); the BMK is in
 *   the header wrapped by the recovery-code key (KEK), as in the `recovery_key` table.
 * - The plaintext stream is a sequence of parts: u16 name length, name, u64 size, bytes; a zero
 *   name length ends it. The first part is `manifest.json`.
 *
 * Header `format` 2 (T3.15) is the same container without the documents: its manifest lists them
 * in `documents`, and their encrypted files are next to the backup (separate-documents.ts). An
 * application that does not know them refuses the backup instead of restoring it without them.
 *
 * Nothing secret is ever written unencrypted. Errors carry codes only.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { z } from 'zod';
import { KdfParamsSchema, WrappedKeySchema, type WrappedKey } from '../security/recovery-code';

export const MAGIC = Buffer.from([0x44, 0x43, 0x4d, 0x42, 0x4b, 0x50, 0x00, 0x01]); // DCMBKP\0\1
export const FORMAT_VERSION = 1;
/** The documents are not in the file: see separate-documents.ts. */
export const SEPARATE_DOCUMENTS_FORMAT = 2;
const FormatSchema = z.literal([FORMAT_VERSION, SEPARATE_DOCUMENTS_FORMAT]);
export const DEFAULT_CHUNK_SIZE = 1024 * 1024;
export const BACKUP_EXTENSION = '.dcmbackup';
/** Name of a backup file this application wrote (also used by the audit check). */
export const BACKUP_FILE_RE = /^dcm-backup-\d{8}T\d{6}Z-[0-9a-f]{8}\.dcmbackup$/;
const TAG_LENGTH = 16;
const MAX_HEADER_LENGTH = 64 * 1024;
/** Room for the maximum number of parts (about 170 bytes each), one per patient document. */
const MAX_MANIFEST_LENGTH = 32 * 1024 * 1024;
export const MANIFEST_PART = 'manifest.json';

export type BackupFormatErrorCode =
  /** Not a backup of this application (wrong magic) or unreadable. */
  | 'not_a_backup'
  /** Made by a newer, unknown format version. */
  | 'unsupported_format'
  /** The header is malformed or not canonical. */
  | 'corrupt_header'
  /** The key does not open this backup (wrong recovery code or BMK). */
  | 'wrong_key'
  /** A chunk failed authentication, or the file is truncated or has extra data. */
  | 'damaged'
  /** The content is authentic but its manifest or parts are inconsistent. */
  | 'invalid_content';

export class BackupFormatError extends Error {
  constructor(readonly code: BackupFormatErrorCode) {
    super(code);
    this.name = 'BackupFormatError';
  }
}

const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const b64 = (bytes: number) =>
  z
    .string()
    .refine((s) => /^[A-Za-z0-9+/]*={0,2}$/.test(s) && Buffer.from(s, 'base64').length === bytes);

export const HeaderSchema = z
  .object({
    format: FormatSchema,
    backup_id: uuid,
    clinic_id: uuid,
    source_device_id: uuid,
    created_at: z.iso.datetime(),
    app_version: z.string().regex(/^[0-9A-Za-z.+-]{1,32}$/),
    schema_version: z.string().regex(/^[0-9a-z_]{1,64}$/),
    key_id: uuid,
    kdf: KdfParamsSchema.strict(),
    wrapped_bmk: WrappedKeySchema.strict(),
    nonce_prefix: b64(8),
    chunk_size: z
      .number()
      .int()
      .min(4096)
      .max(16 * 1024 * 1024),
    wrapped_dek: WrappedKeySchema.strict(),
  })
  .strict();
export type BackupHeader = z.infer<typeof HeaderSchema>;

/** The header fields chosen by the caller; the format fills in the rest. */
export type HeaderInput = Omit<
  BackupHeader,
  'format' | 'nonce_prefix' | 'chunk_size' | 'wrapped_dek'
> & { format?: BackupHeader['format'] };

export const PartInfoSchema = z
  .object({
    name: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}(\/[a-z0-9][a-z0-9._-]{0,63}){0,3}$/),
    size: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type PartInfo = z.infer<typeof PartInfoSchema>;

/** Head of one device's audit chain at backup time (an anchor, T2.16). */
export const AuditHeadSchema = z
  .object({
    deviceId: uuid,
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    entries: z.number().int().positive(),
  })
  .strict();

/** An encrypted document stored next to the backup. */
export const SeparateDocumentSchema = z
  .object({
    id: uuid,
    size: PartInfoSchema.shape.size,
    sha256: PartInfoSchema.shape.sha256,
  })
  .strict();

export const ManifestSchema = z
  .object({
    format: FormatSchema,
    backup_id: uuid,
    clinic_id: uuid,
    created_at: z.iso.datetime(),
    schema_version: z.string().regex(/^[0-9a-z_]{1,64}$/),
    /** The SQLCipher key of the database snapshot (SK). Only ever inside the encrypted stream. */
    snapshot_key: z.string().regex(/^[0-9a-f]{64}$/),
    parts: z.array(PartInfoSchema).min(1).max(100_000),
    tables: z.record(z.string().regex(/^[a-z_][a-z0-9_]{0,63}$/), z.number().int().nonnegative()),
    audit: z.object({ valid: z.boolean(), heads: z.array(AuditHeadSchema) }).strict(),
    /** Only in format 2, which always has it. */
    documents: z.array(SeparateDocumentSchema).max(100_000).optional(),
  })
  .strict()
  .refine((m) => (m.documents !== undefined) === (m.format === SEPARATE_DOCUMENTS_FORMAT));
export type BackupManifest = z.infer<typeof ManifestSchema>;

export const SNAPSHOT_PART = 'database.sqlite';

/** Canonical JSON: object keys sorted, no whitespace. Reproducible on every platform. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function headerHash(
  header: Omit<BackupHeader, 'wrapped_dek'> & { wrapped_dek?: unknown },
): Buffer {
  const { wrapped_dek: _ignored, ...rest } = header;
  return createHash('sha256').update(canonicalJson(rest), 'utf8').digest();
}

const DEK_AAD = Buffer.from('dcm-dek-v1:', 'utf8');

function wrapDek(bmk: Buffer, dek: Buffer, hash: Buffer): WrappedKey {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', bmk, nonce);
  cipher.setAAD(Buffer.concat([DEK_AAD, hash]));
  const ciphertext = Buffer.concat([cipher.update(dek), cipher.final()]);
  return {
    nonce: nonce.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

function unwrapDek(bmk: Buffer, wrapped: WrappedKey, hash: Buffer): Buffer | null {
  try {
    const decipher = createDecipheriv('aes-256-gcm', bmk, Buffer.from(wrapped.nonce, 'base64'));
    decipher.setAAD(Buffer.concat([DEK_AAD, hash]));
    decipher.setAuthTag(Buffer.from(wrapped.tag, 'base64'));
    const dek = Buffer.concat([
      decipher.update(Buffer.from(wrapped.ciphertext, 'base64')),
      decipher.final(),
    ]);
    return dek.length === 32 ? dek : null;
  } catch {
    return null;
  }
}

function chunkNonce(prefix: Buffer, index: number): Buffer {
  const nonce = Buffer.alloc(12);
  prefix.copy(nonce, 0);
  nonce.writeUInt32BE(index, 8);
  return nonce;
}

function chunkAad(hash: Buffer, index: number, last: boolean): Buffer {
  const aad = Buffer.alloc(32 + 8 + 1);
  hash.copy(aad, 0);
  aad.writeBigUInt64BE(BigInt(index), 32);
  aad[40] = last ? 1 : 0;
  return aad;
}

const MAX_CHUNKS = 0xffffffff;

// --- Writing ------------------------------------------------------------------------------------

/** One part of the container: its bytes come from `read()` and must total `size`. */
export interface ContainerPart {
  name: string;
  size: number;
  read(): AsyncIterable<Buffer>;
}

function partFrame(name: string, size: number): Buffer {
  const nameBytes = Buffer.from(name, 'utf8');
  const frame = Buffer.alloc(2 + nameBytes.length + 8);
  frame.writeUInt16BE(nameBytes.length, 0);
  nameBytes.copy(frame, 2);
  frame.writeBigUInt64BE(BigInt(size), 2 + nameBytes.length);
  return frame;
}

class ChunkEncryptor {
  private pending: Buffer[] = [];
  private pendingLength = 0;
  private index = 0;
  constructor(
    private readonly file: FileHandle,
    private readonly dek: Buffer,
    private readonly prefix: Buffer,
    private readonly hash: Buffer,
    private readonly chunkSize: number,
  ) {}

  async push(data: Buffer): Promise<void> {
    this.pending.push(data);
    this.pendingLength += data.length;
    // Keep at least one byte buffered: the final chunk must be flagged when it is written.
    while (this.pendingLength > this.chunkSize) {
      const all = Buffer.concat(this.pending);
      await this.writeChunk(all.subarray(0, this.chunkSize), false);
      const rest = all.subarray(this.chunkSize);
      this.pending = [rest];
      this.pendingLength = rest.length;
    }
  }

  async finish(): Promise<void> {
    await this.writeChunk(Buffer.concat(this.pending), true);
    this.pending = [];
    this.pendingLength = 0;
  }

  private async writeChunk(plain: Buffer, last: boolean): Promise<void> {
    if (this.index >= MAX_CHUNKS) throw new BackupFormatError('invalid_content');
    const cipher = createCipheriv('aes-256-gcm', this.dek, chunkNonce(this.prefix, this.index));
    cipher.setAAD(chunkAad(this.hash, this.index, last));
    const ct = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    await this.file.write(ct);
    this.index += 1;
  }
}

/**
 * Writes a complete backup to `path` (which must not exist) and flushes it to disk. On failure
 * the partial file is left for the caller to delete; it is never a valid backup.
 */
export async function writeBackupFile(
  path: string,
  input: { header: HeaderInput; bmk: Buffer; parts: ContainerPart[]; chunkSize?: number },
): Promise<{ size: number; sha256: string }> {
  if (input.bmk.length !== 32) throw new TypeError('BMK must be 32 bytes');
  const chunkSize = input.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const dek = randomBytes(32);
  const prefix = randomBytes(8);
  const base = {
    ...input.header,
    format: input.header.format ?? FORMAT_VERSION,
    nonce_prefix: prefix.toString('base64'),
    chunk_size: chunkSize,
  };
  const hash = headerHash(base);
  const header: BackupHeader = HeaderSchema.parse({
    ...base,
    wrapped_dek: wrapDek(input.bmk, dek, hash),
  });
  const headerBytes = Buffer.from(canonicalJson(header), 'utf8');
  if (headerBytes.length > MAX_HEADER_LENGTH) throw new BackupFormatError('corrupt_header');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(headerBytes.length);

  const file = await open(path, 'wx', 0o600);
  try {
    await file.write(Buffer.concat([MAGIC, length, headerBytes]));
    const enc = new ChunkEncryptor(file, dek, prefix, hash, chunkSize);
    for (const part of input.parts) {
      PartInfoSchema.shape.name.parse(part.name);
      await enc.push(partFrame(part.name, part.size));
      let written = 0;
      for await (const data of part.read()) {
        written += data.length;
        if (written > part.size) throw new BackupFormatError('invalid_content');
        await enc.push(data);
      }
      if (written !== part.size) throw new BackupFormatError('invalid_content');
    }
    await enc.push(Buffer.from([0, 0])); // end of parts
    await enc.finish();
    await file.sync();
  } finally {
    dek.fill(0);
    await file.close();
  }
  return fileDigest(path);
}

export async function fileDigest(path: string): Promise<{ size: number; sha256: string }> {
  const hash = createHash('sha256');
  let size = 0;
  for await (const data of createReadStream(path) as AsyncIterable<Buffer>) {
    hash.update(data);
    size += data.length;
  }
  return { size, sha256: hash.digest('hex') };
}

/** Bytes of a buffer as a single-chunk async iterable (manifest, tests). */
export async function* bufferSource(data: Buffer): AsyncIterable<Buffer> {
  yield data;
}

// --- Reading ------------------------------------------------------------------------------------

async function readExactly(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return buffer.subarray(0, offset);
}

export interface OpenedHeader {
  header: BackupHeader;
  /** Offset of the first chunk. */
  bodyOffset: number;
}

/** Reads and validates the header (no key needed). Throws BackupFormatError. */
export async function readBackupHeader(path: string): Promise<OpenedHeader> {
  let file: FileHandle;
  try {
    file = await open(path, 'r');
  } catch {
    throw new BackupFormatError('not_a_backup');
  }
  try {
    const start = await readExactly(file, 0, MAGIC.length + 4);
    if (start.length < MAGIC.length + 4 || !start.subarray(0, 6).equals(MAGIC.subarray(0, 6))) {
      throw new BackupFormatError('not_a_backup');
    }
    if (!start.subarray(0, 8).equals(MAGIC)) throw new BackupFormatError('unsupported_format');
    const length = start.readUInt32BE(8);
    if (length === 0 || length > MAX_HEADER_LENGTH) throw new BackupFormatError('corrupt_header');
    const bytes = await readExactly(file, 12, length);
    if (bytes.length !== length) throw new BackupFormatError('corrupt_header');
    let parsed: unknown;
    try {
      parsed = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new BackupFormatError('corrupt_header');
    }
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      !FormatSchema.safeParse((parsed as { format?: unknown }).format).success
    ) {
      throw new BackupFormatError('unsupported_format');
    }
    const result = HeaderSchema.safeParse(parsed);
    if (!result.success) throw new BackupFormatError('corrupt_header');
    // Exactly one byte representation is accepted, so the hash covers what was read.
    if (canonicalJson(result.data) !== bytes.toString('utf8')) {
      throw new BackupFormatError('corrupt_header');
    }
    return { header: result.data, bodyOffset: 12 + length };
  } finally {
    await file.close();
  }
}

/** Receives the bytes of one part. `end` is called once all of its bytes were delivered. */
export interface PartSink {
  write(data: Buffer): Promise<void> | void;
  end(): Promise<void> | void;
}

export interface ReadOptions {
  /** Called for every part after the manifest; return a sink to keep its bytes. */
  onPart?: (info: { name: string; size: number }, manifest: BackupManifest) => PartSink | null;
  /**
   * Stop as soon as the manifest has been authenticated and parsed. Only the chunks that carry
   * the manifest are read; the rest of the file is not checked (see readBackupManifest).
   */
  manifestOnly?: boolean;
}

/**
 * Decrypts and authenticates a whole backup with the BMK, checks every part against the
 * manifest (size and SHA-256) and returns the manifest. Part bytes are delivered to sinks as
 * they are authenticated, so callers must treat them as provisional until this resolves.
 */
export async function readBackupFile(
  path: string,
  bmk: Buffer,
  options: ReadOptions = {},
): Promise<{ header: BackupHeader; manifest: BackupManifest }> {
  const { header, bodyOffset } = await readBackupHeader(path);
  const hash = headerHash(header);
  const dek = unwrapDek(bmk, header.wrapped_dek, hash);
  if (!dek) throw new BackupFormatError('wrong_key');
  const prefix = Buffer.from(header.nonce_prefix, 'base64');
  const record = header.chunk_size + TAG_LENGTH;
  const parser = new ContainerParser(header, options);
  const file = await open(path, 'r');
  try {
    const total = (await file.stat()).size;
    const bodyLength = total - bodyOffset;
    if (bodyLength < TAG_LENGTH) throw new BackupFormatError('damaged');
    const chunks = Math.ceil(bodyLength / record);
    // A final chunk is never empty unless the whole body is a single empty chunk.
    for (let index = 0; index < chunks; index++) {
      const last = index === chunks - 1;
      const data = await readExactly(
        file,
        bodyOffset + index * record,
        last ? bodyLength - index * record : record,
      );
      if (data.length < TAG_LENGTH) throw new BackupFormatError('damaged');
      const decipher = createDecipheriv('aes-256-gcm', dek, chunkNonce(prefix, index));
      decipher.setAAD(chunkAad(hash, index, last));
      decipher.setAuthTag(data.subarray(data.length - TAG_LENGTH));
      let plain: Buffer;
      try {
        plain = Buffer.concat([
          decipher.update(data.subarray(0, data.length - TAG_LENGTH)),
          decipher.final(),
        ]);
      } catch {
        throw new BackupFormatError('damaged');
      }
      await parser.push(plain);
      if (options.manifestOnly && parser.parsedManifest) {
        return { header, manifest: parser.parsedManifest };
      }
    }
    return { header, manifest: await parser.finish() };
  } finally {
    dek.fill(0);
    await file.close();
  }
}

/**
 * Authenticates and returns a backup's manifest without reading the rest of the file: the chunks
 * that carry it are decrypted with the BMK and authenticated (AES-GCM, header hash and chunk index
 * in the AAD), and the manifest must name the header's backup, clinic and schema. Used to read the
 * audit anchors recorded in a backup (T2.10) without decrypting the database snapshot. Whether
 * the remaining chunks are intact is not checked here: use readBackupFile for that.
 */
export async function readBackupManifest(
  path: string,
  bmk: Buffer,
): Promise<{ header: BackupHeader; manifest: BackupManifest }> {
  return readBackupFile(path, bmk, { manifestOnly: true, onPart: () => null });
}

/** Parses the decrypted stream into parts and checks them against the manifest. */
class ContainerParser {
  private buffer: Buffer = Buffer.alloc(0);
  private manifest: BackupManifest | null = null;
  private current: {
    name: string;
    size: number;
    remaining: number;
    sink: PartSink | null;
    hash: ReturnType<typeof createHash>;
    manifestBytes: Buffer[] | null;
  } | null = null;
  private seen: PartInfo[] = [];
  private ended = false;

  constructor(
    private readonly header: BackupHeader,
    private readonly options: ReadOptions,
  ) {}

  async push(data: Buffer): Promise<void> {
    this.buffer = this.buffer.length === 0 ? data : Buffer.concat([this.buffer, data]);
    for (;;) {
      if (this.ended) {
        if (this.buffer.length > 0) throw new BackupFormatError('invalid_content');
        return;
      }
      if (!this.current) {
        if (this.buffer.length < 2) return;
        const nameLength = this.buffer.readUInt16BE(0);
        if (nameLength === 0) {
          this.ended = true;
          this.buffer = this.buffer.subarray(2);
          continue;
        }
        if (nameLength > 512) throw new BackupFormatError('invalid_content');
        if (this.buffer.length < 2 + nameLength + 8) return;
        const name = this.buffer.subarray(2, 2 + nameLength).toString('utf8');
        const size = Number(this.buffer.readBigUInt64BE(2 + nameLength));
        this.buffer = this.buffer.subarray(2 + nameLength + 8);
        await this.startPart(name, size);
        continue;
      }
      if (this.current.remaining > 0) {
        if (this.buffer.length === 0) return;
        const take = Math.min(this.current.remaining, this.buffer.length);
        const piece = this.buffer.subarray(0, take);
        this.buffer = this.buffer.subarray(take);
        this.current.remaining -= take;
        this.current.hash.update(piece);
        if (this.current.manifestBytes) this.current.manifestBytes.push(Buffer.from(piece));
        if (this.current.sink) await this.current.sink.write(Buffer.from(piece));
      }
      if (this.current.remaining === 0) await this.endPart();
    }
  }

  private async startPart(name: string, size: number): Promise<void> {
    if (!PartInfoSchema.shape.name.safeParse(name).success || !Number.isSafeInteger(size)) {
      throw new BackupFormatError('invalid_content');
    }
    if (!this.manifest) {
      if (name !== MANIFEST_PART || size > MAX_MANIFEST_LENGTH) {
        throw new BackupFormatError('invalid_content');
      }
      this.current = {
        name,
        size,
        remaining: size,
        sink: null,
        hash: createHash('sha256'),
        manifestBytes: [],
      };
      return;
    }
    const expected = this.manifest.parts[this.seen.length];
    if (!expected || expected.name !== name || expected.size !== size) {
      throw new BackupFormatError('invalid_content');
    }
    const sink = this.options.onPart?.({ name, size }, this.manifest) ?? null;
    this.current = {
      name,
      size,
      remaining: size,
      sink,
      hash: createHash('sha256'),
      manifestBytes: null,
    };
  }

  private async endPart(): Promise<void> {
    const part = this.current!;
    this.current = null;
    if (part.manifestBytes) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.concat(part.manifestBytes).toString('utf8'));
      } catch {
        throw new BackupFormatError('invalid_content');
      }
      const result = ManifestSchema.safeParse(parsed);
      if (
        !result.success ||
        result.data.format !== this.header.format ||
        result.data.backup_id !== this.header.backup_id ||
        result.data.clinic_id !== this.header.clinic_id ||
        result.data.schema_version !== this.header.schema_version ||
        new Set(result.data.parts.map((p) => p.name)).size !== result.data.parts.length
      ) {
        throw new BackupFormatError('invalid_content');
      }
      this.manifest = result.data;
      return;
    }
    if (part.sink) await part.sink.end();
    const digest = part.hash.digest('hex');
    if (digest !== this.manifest!.parts[this.seen.length]!.sha256) {
      throw new BackupFormatError('invalid_content');
    }
    this.seen.push({ name: part.name, size: part.size, sha256: digest });
  }

  /** The manifest once its part has been fully read and validated. */
  get parsedManifest(): BackupManifest | null {
    return this.manifest;
  }

  async finish(): Promise<BackupManifest> {
    if (
      !this.ended ||
      this.current ||
      !this.manifest ||
      this.seen.length !== this.manifest.parts.length
    ) {
      throw new BackupFormatError(this.ended ? 'invalid_content' : 'damaged');
    }
    return this.manifest;
  }
}
