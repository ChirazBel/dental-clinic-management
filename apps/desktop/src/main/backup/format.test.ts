import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { uuidv7 } from '@dcm/shared';
import { describe, expect, it } from 'vitest';
import { useTempDir } from '../test-utils';
import {
  BackupFormatError,
  bufferSource,
  canonicalJson,
  MAGIC,
  readBackupFile,
  readBackupHeader,
  readBackupManifest,
  SNAPSHOT_PART,
  writeBackupFile,
  type BackupManifest,
  type HeaderInput,
} from './format';

// Synthetic content only.
const MARKER = 'SYNTHETIC-PLAINTEXT-MARKER-7Q';
const CHUNK = 4096;

function header(): HeaderInput {
  return {
    backup_id: uuidv7(),
    clinic_id: uuidv7(),
    source_device_id: uuidv7(),
    created_at: '2026-12-21T09:00:00.000Z',
    app_version: '0.1.0',
    schema_version: '0003_backup',
    key_id: uuidv7(),
    kdf: {
      alg: 'argon2id',
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 1,
      salt: randomBytes(16).toString('base64'),
    },
    wrapped_bmk: { nonce: 'AAAAAAAAAAAAAAAA', ciphertext: 'AAAA', tag: 'AAAAAAAAAAAAAAAAAAAAAA==' },
  };
}

async function makeBackup(path: string, bmk: Buffer, body?: Buffer) {
  const h = header();
  const snapshot =
    body ?? Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.from(MARKER.repeat(700))]);
  const sk = randomBytes(32).toString('hex');
  const manifest: BackupManifest = {
    format: 1,
    backup_id: h.backup_id,
    clinic_id: h.clinic_id,
    created_at: h.created_at,
    schema_version: h.schema_version,
    snapshot_key: sk,
    parts: [
      {
        name: SNAPSHOT_PART,
        size: snapshot.length,
        sha256: createHash('sha256').update(snapshot).digest('hex'),
      },
    ],
    tables: { audit_log: 3 },
    audit: { valid: true, heads: [] },
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  await writeBackupFile(path, {
    header: h,
    bmk,
    chunkSize: CHUNK,
    parts: [
      {
        name: 'manifest.json',
        size: manifestBytes.length,
        read: () => bufferSource(manifestBytes),
      },
      { name: SNAPSHOT_PART, size: snapshot.length, read: () => bufferSource(snapshot) },
    ],
  });
  return { header: h, snapshot, sk };
}

async function readAll(path: string, bmk: Buffer) {
  const received: Buffer[] = [];
  let ended = false;
  const result = await readBackupFile(path, bmk, {
    onPart: () => ({
      write: (d) => void received.push(d),
      end: () => void (ended = true),
    }),
  });
  return { ...result, data: Buffer.concat(received), ended };
}

async function expectRefused(path: string, bmk: Buffer): Promise<string> {
  try {
    await readAll(path, bmk);
  } catch (error) {
    expect(error).toBeInstanceOf(BackupFormatError);
    return (error as BackupFormatError).code;
  }
  throw new Error('a damaged backup was accepted');
}

describe('backup container format v1', () => {
  const tempDir = useTempDir();

  it('round-trips parts and the manifest; the header is canonical and authenticated', async () => {
    const dir = tempDir();
    const bmk = randomBytes(32);
    const file = join(dir, 'a.dcmbackup');
    const { header: h, snapshot, sk } = await makeBackup(file, bmk);
    const { header: read, manifest, data, ended } = await readAll(file, bmk);
    expect(read).toMatchObject(h);
    expect(manifest.snapshot_key).toBe(sk);
    expect(data.equals(snapshot)).toBe(true);
    expect(ended).toBe(true);
    const bytes = readFileSync(file);
    expect(bytes.subarray(0, 8).equals(MAGIC)).toBe(true);
    const headerText = bytes.subarray(12, 12 + bytes.readUInt32BE(8)).toString('utf8');
    expect(headerText).toBe(canonicalJson(JSON.parse(headerText)));
    // Many chunks, so the tamper tests below hit chunk boundaries.
    expect(bytes.length).toBeGreaterThan(4 * CHUNK);
  });

  it('S12: contains no plaintext, no SQLite header and no key material', async () => {
    const dir = tempDir();
    const bmk = randomBytes(32);
    const file = join(dir, 'a.dcmbackup');
    const { sk } = await makeBackup(file, bmk);
    const bytes = readFileSync(file);
    expect(bytes.includes(Buffer.from(MARKER))).toBe(false);
    expect(bytes.includes(Buffer.from('SQLite format 3'))).toBe(false);
    expect(bytes.includes(Buffer.from(sk))).toBe(false);
    expect(bytes.includes(Buffer.from(sk, 'hex'))).toBe(false);
    expect(bytes.includes(bmk)).toBe(false);
    expect(bytes.includes(Buffer.from(bmk.toString('hex')))).toBe(false);
    expect(bytes.includes(Buffer.from(bmk.toString('base64')))).toBe(false);
    expect(bytes.includes(Buffer.from('manifest.json'))).toBe(false);
  });

  it('S11: refuses a wrong key before delivering any byte', async () => {
    const dir = tempDir();
    const file = join(dir, 'a.dcmbackup');
    await makeBackup(file, randomBytes(32));
    let delivered = 0;
    await expect(
      readBackupFile(file, randomBytes(32), {
        onPart: () => ({ write: () => void delivered++, end: () => undefined }),
      }),
    ).rejects.toMatchObject({ code: 'wrong_key' });
    expect(delivered).toBe(0);
  });

  describe('S10: tamper detection', () => {
    async function fixture() {
      const dir = tempDir();
      const bmk = randomBytes(32);
      const file = join(dir, 'a.dcmbackup');
      await makeBackup(file, bmk);
      const bytes = readFileSync(file);
      const bodyOffset = 12 + bytes.readUInt32BE(8);
      const record = CHUNK + 16;
      const chunks = Math.ceil((bytes.length - bodyOffset) / record);
      const target = join(dir, 'tampered.dcmbackup');
      const write = (b: Buffer) => writeFileSync(target, b);
      return { dir, bmk, file, bytes, bodyOffset, record, chunks, target, write };
    }

    it('detects a flipped byte anywhere in the header', async () => {
      const f = await fixture();
      const headerEnd = f.bodyOffset;
      const positions = [
        0,
        3,
        7,
        8,
        11,
        12,
        20,
        Math.floor(headerEnd / 2),
        headerEnd - 30,
        headerEnd - 2,
        headerEnd - 1,
      ];
      for (const pos of positions) {
        const b = Buffer.from(f.bytes);
        b[pos] = b[pos]! ^ 0x01;
        f.write(b);
        const code = await expectRefused(f.target, f.bmk);
        expect([
          'not_a_backup',
          'unsupported_format',
          'corrupt_header',
          'wrong_key',
          'damaged',
        ]).toContain(code);
      }
    });

    it('detects a flipped byte in every chunk, in its ciphertext and in its tag', async () => {
      const f = await fixture();
      for (let i = 0; i < f.chunks; i++) {
        const start = f.bodyOffset + i * f.record;
        const end = Math.min(start + f.record, f.bytes.length);
        for (const pos of [start, Math.floor((start + end) / 2), end - 17, end - 1]) {
          const b = Buffer.from(f.bytes);
          b[pos] = b[pos]! ^ 0x80;
          f.write(b);
          expect(await expectRefused(f.target, f.bmk)).toBe('damaged');
        }
      }
    });

    it('detects truncation: inside a chunk, at a chunk boundary, last chunk removed, body removed', async () => {
      const f = await fixture();
      const cuts = [
        f.bytes.length - 1,
        f.bytes.length - 20,
        f.bodyOffset + 2 * f.record, // exactly after chunk 1
        f.bodyOffset + (f.chunks - 1) * f.record, // last chunk removed
        f.bodyOffset + 10,
        f.bodyOffset,
      ];
      for (const cut of cuts) {
        f.write(f.bytes.subarray(0, cut));
        expect(await expectRefused(f.target, f.bmk)).toBe('damaged');
      }
    });

    it('detects appended data and an appended copy of a chunk', async () => {
      const f = await fixture();
      f.write(Buffer.concat([f.bytes, Buffer.from([0])]));
      expect(await expectRefused(f.target, f.bmk)).toBe('damaged');
      const chunk0 = f.bytes.subarray(f.bodyOffset, f.bodyOffset + f.record);
      f.write(Buffer.concat([f.bytes, chunk0]));
      expect(await expectRefused(f.target, f.bmk)).toBe('damaged');
    });

    it('detects two swapped chunks and a duplicated chunk', async () => {
      const f = await fixture();
      const c = (i: number) =>
        f.bytes.subarray(f.bodyOffset + i * f.record, f.bodyOffset + (i + 1) * f.record);
      const head = f.bytes.subarray(0, f.bodyOffset);
      const rest = f.bytes.subarray(f.bodyOffset + 3 * f.record);
      f.write(Buffer.concat([head, c(1), c(0), c(2), rest]));
      expect(await expectRefused(f.target, f.bmk)).toBe('damaged');
      f.write(Buffer.concat([head, c(0), c(0), c(2), rest]));
      expect(await expectRefused(f.target, f.bmk)).toBe('damaged');
    });

    it('refuses the header of another backup (same key) on this body', async () => {
      const f = await fixture();
      const other = join(f.dir, 'b.dcmbackup');
      await makeBackup(other, f.bmk);
      const ob = readFileSync(other);
      const otherHeaderEnd = 12 + ob.readUInt32BE(8);
      f.write(Buffer.concat([ob.subarray(0, otherHeaderEnd), f.bytes.subarray(f.bodyOffset)]));
      expect(await expectRefused(f.target, f.bmk)).toBe('damaged');
    });

    it('refuses a header field changed and re-serialised canonically', async () => {
      const f = await fixture();
      const parsed = JSON.parse(f.bytes.subarray(12, f.bodyOffset).toString('utf8')) as Record<
        string,
        unknown
      >;
      for (const [field, value] of [
        ['created_at', '2020-01-01T00:00:00.000Z'],
        ['schema_version', '0001_foundation'],
        ['clinic_id', uuidv7()],
      ] as const) {
        const changed = Buffer.from(canonicalJson({ ...parsed, [field]: value }), 'utf8');
        const len = Buffer.alloc(4);
        len.writeUInt32BE(changed.length);
        f.write(Buffer.concat([MAGIC, len, changed, f.bytes.subarray(f.bodyOffset)]));
        expect(['wrong_key', 'damaged']).toContain(await expectRefused(f.target, f.bmk));
      }
    });

    it('refuses a non-canonical but equivalent header (whitespace added)', async () => {
      const f = await fixture();
      const text = f.bytes.subarray(12, f.bodyOffset).toString('utf8');
      const spaced = Buffer.from(text.replace('{', '{ '), 'utf8');
      const len = Buffer.alloc(4);
      len.writeUInt32BE(spaced.length);
      f.write(Buffer.concat([MAGIC, len, spaced, f.bytes.subarray(f.bodyOffset)]));
      expect(await expectRefused(f.target, f.bmk)).toBe('corrupt_header');
    });

    it('names files that are not backups, and newer format versions', async () => {
      const f = await fixture();
      f.write(Buffer.from('SQLite format 3\0 just a database'));
      await expect(readBackupHeader(f.target)).rejects.toMatchObject({ code: 'not_a_backup' });
      const newer = Buffer.from(f.bytes);
      newer[7] = 2;
      f.write(newer);
      await expect(readBackupHeader(f.target)).rejects.toMatchObject({
        code: 'unsupported_format',
      });
      // The same container with a header this version does not know (as format 2 was, T3.15).
      const text = f.bytes.subarray(12, f.bodyOffset).toString('utf8');
      const unknown = Buffer.from(f.bytes);
      unknown.write(text.replace('"format":1', '"format":3'), 12, 'utf8');
      f.write(unknown);
      await expect(readBackupHeader(f.target)).rejects.toMatchObject({
        code: 'unsupported_format',
      });
      await expect(readBackupHeader(join(f.dir, 'missing.dcmbackup'))).rejects.toMatchObject({
        code: 'not_a_backup',
      });
    });
  });

  describe('manifest-only reading (audit anchors, T2.10)', () => {
    it('authenticates and returns the manifest without reading the later chunks', async () => {
      const dir = tempDir();
      const bmk = randomBytes(32);
      const file = join(dir, 'a.dcmbackup');
      const { header: h, sk } = await makeBackup(file, bmk);
      const bytes = readFileSync(file);
      const bodyOffset = 12 + bytes.readUInt32BE(8);
      expect(Math.ceil((bytes.length - bodyOffset) / (CHUNK + 16))).toBeGreaterThan(2);
      // Damage the last chunk: the full reader refuses, the manifest reader does not need it.
      const b = Buffer.from(bytes);
      b[b.length - 1] = b[b.length - 1]! ^ 0x01;
      writeFileSync(file, b);
      const { header, manifest } = await readBackupManifest(file, bmk);
      expect(header.backup_id).toBe(h.backup_id);
      expect(manifest.snapshot_key).toBe(sk);
      expect(manifest.audit).toEqual({ valid: true, heads: [] });
      await expect(readBackupFile(file, bmk)).rejects.toMatchObject({ code: 'damaged' });
    });

    it('refuses a damaged first chunk, a wrong key and a damaged header', async () => {
      const dir = tempDir();
      const bmk = randomBytes(32);
      const file = join(dir, 'a.dcmbackup');
      await makeBackup(file, bmk);
      const bytes = readFileSync(file);
      const bodyOffset = 12 + bytes.readUInt32BE(8);
      const target = join(dir, 't.dcmbackup');
      for (const pos of [bodyOffset, bodyOffset + 100, bodyOffset + CHUNK + 15]) {
        const b = Buffer.from(bytes);
        b[pos] = b[pos]! ^ 0x01;
        writeFileSync(target, b);
        await expect(readBackupManifest(target, bmk)).rejects.toMatchObject({ code: 'damaged' });
      }
      await expect(readBackupManifest(file, randomBytes(32))).rejects.toMatchObject({
        code: 'wrong_key',
      });
      const b = Buffer.from(bytes);
      b[20] = b[20]! ^ 0x01;
      writeFileSync(target, b);
      await expect(readBackupManifest(target, bmk)).rejects.toBeInstanceOf(BackupFormatError);
    });
  });

  it('refuses to overwrite an existing file', async () => {
    const dir = tempDir();
    const file = join(dir, 'a.dcmbackup');
    writeFileSync(file, 'existing');
    await expect(makeBackup(file, randomBytes(32))).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(file, 'utf8')).toBe('existing');
  });

  it('handles parts that end exactly on chunk boundaries and empty parts', async () => {
    const dir = tempDir();
    const bmk = randomBytes(32);
    for (const size of [0, 1, CHUNK - 30, CHUNK, 3 * CHUNK, 3 * CHUNK + 1]) {
      const file = join(dir, `s${size}.dcmbackup`);
      const body = randomBytes(size);
      await makeBackup(file, bmk, body);
      const { data } = await readAll(file, bmk);
      expect(data.equals(body)).toBe(true);
    }
  });
});
