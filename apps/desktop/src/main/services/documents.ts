/**
 * Patient documents (T3.6): the only writer of `document`, `document_amendment` and
 * `document_file`. Clinical data, append-only: a correction or a withdrawal adds an amendment, and
 * the document itself stays. Every synchronised write goes through recordChange() in the same
 * transaction. The key and the storage details of a file never leave the main process.
 */
import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import type {
  DocumentCategory,
  DocumentContent,
  DocumentData,
  DocumentView,
  DocumentWithdrawReason,
} from '../../shared/documents';
import type { Database } from '../db/schema';
import {
  decryptDocument,
  documentFileName,
  DocumentError,
  encryptDocument,
  readChosenDocument,
  readStoredDocument,
  sha256,
  writePartialDocument,
} from '../documents/store';
import type { DeviceContext } from './device';
import { keptFileId, patientFileIds } from './patient-files';
import { getPatient } from './patients';
import { syncedCreate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;

async function views(db: Db, by: { patientId: string } | { id: string }): Promise<DocumentView[]> {
  const [column, values] =
    'id' in by
      ? (['d.id', [by.id]] as const)
      : (['d.patient_id', await patientFileIds(db, by.patientId)] as const);
  const documents = await db
    .selectFrom('document as d')
    .innerJoin('patient as own', 'own.id', 'd.patient_id')
    .leftJoin('user_account as u', 'u.id', 'd.created_by')
    .selectAll('d')
    .select(['u.display_name as author', keptFileId.as('kept_file_id')])
    .where(column, 'in', values)
    .orderBy('d.last_hlc', 'desc')
    .execute();
  const amendments = await db
    .selectFrom('document_amendment as a')
    .innerJoin('document as d', 'd.id', 'a.document_id')
    .leftJoin('user_account as u', 'u.id', 'a.created_by')
    .selectAll('a')
    .select('u.display_name as author')
    .where(column, 'in', values)
    .orderBy('a.last_hlc')
    .execute();
  return documents.map((d) => {
    const own = amendments.filter((a) => a.document_id === d.id);
    const latest = own.at(-1);
    const { category, title, captured_on } = latest ?? d;
    // A withdrawal is final, even if another computer corrected the document at the same time.
    const withdrawal = own.find((a) => a.withdrawn_reason);
    const event = (a: (typeof own)[number]) => ({ at: a.created_at, by: a.author });
    const corrected = own.findLast((a) => !a.withdrawn_reason);
    return {
      id: d.id,
      patientId: d.kept_file_id,
      category,
      title,
      capturedOn: captured_on,
      type: d.mime_type,
      size: d.size,
      addedAt: d.created_at,
      addedBy: d.author,
      amendmentId: latest?.id ?? null,
      amended: corrected ? event(corrected) : null,
      withdrawn: withdrawal ? { ...event(withdrawal), reason: withdrawal.withdrawn_reason! } : null,
    };
  });
}

/** Documents of a patient, the last one added first; the withdrawn ones are included. */
export async function listDocuments(db: Db, patientId: string): Promise<DocumentView[]> {
  await getPatient(db, patientId);
  return views(db, { patientId });
}

async function getDocument(db: Db, id: string): Promise<DocumentView> {
  const [document] = await views(db, { id });
  if (!document) throw new DocumentError('document_not_found');
  return document;
}

/** Decrypts a document and checks that it is, byte for byte, the one that was added. */
export async function readDocument(db: Db, dir: string, id: string): Promise<DocumentContent> {
  const row = await db
    .selectFrom('document as d')
    .leftJoin('document_file as f', 'f.document_id', 'd.id')
    .select(['d.mime_type', 'd.sha256', 'f.key_hex'])
    .where('d.id', '=', id)
    .executeTakeFirst();
  if (!row) throw new DocumentError('document_not_found');
  if (!row.key_hex) throw new DocumentError('document_missing');
  const bytes = decryptDocument(id, row.key_hex, await readStoredDocument(dir, id));
  if (sha256(bytes) !== row.sha256) throw new DocumentError('document_damaged');
  return { type: row.mime_type, bytes };
}

/** The entry of a renamed file is durable (not supported on Windows, where NTFS journals it). */
function syncFolder(dir: string): void {
  if (process.platform === 'win32') return;
  try {
    const fd = openSync(dir, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Some file systems refuse fsync on a folder.
  }
}

/**
 * Adds a file to a patient's record. The encrypted file is complete on disk before the document
 * is recorded; if recording fails, the file is removed. The original file is not touched.
 */
export async function addDocument(
  ctx: {
    db: Kysely<Database>;
    device: DeviceContext;
    dir: string;
    userId: string | null;
    now: Date;
  },
  patientId: string,
  path: string,
  input: DocumentData,
): Promise<DocumentView> {
  const { db, dir, now } = ctx;
  if (!input.category) throw new Error('incomplete document'); // refused by the schema
  await getPatient(db, patientId);
  const { content, type } = await readChosenDocument(path);
  const id = uuidv7(now.getTime());
  const key = randomBytes(32).toString('hex');
  const encrypted = encryptDocument(id, key, content);
  const partial = await writePartialDocument(dir, id, encrypted);
  const file = join(dir, documentFileName(id));
  const values = {
    patient_id: patientId,
    category: input.category,
    title: input.title,
    captured_on: input.capturedOn,
    mime_type: type,
    size: content.length,
    sha256: sha256(content),
  };
  try {
    return await db.transaction().execute(async (trx) => {
      const same = await trx
        .selectFrom('document as d')
        .select('d.id')
        .where('d.patient_id', 'in', await patientFileIds(trx, patientId))
        .where('d.sha256', '=', values.sha256)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('document_amendment as a')
                .select('a.id')
                .whereRef('a.document_id', '=', 'd.id')
                .where('a.withdrawn_reason', 'is not', null),
            ),
          ),
        )
        .executeTakeFirst();
      if (same) throw new DocumentError('document_exists');
      const write = { trx, device: ctx.device, userId: ctx.userId, now };
      const meta = await syncedCreate(write, 'document', id, values);
      await trx
        .insertInto('document')
        .values({ id, ...values, ...meta })
        .execute();
      await trx
        .insertInto('document_file')
        .values({
          document_id: id,
          key_hex: key,
          stored_size: encrypted.length,
          stored_sha256: sha256(encrypted),
          stored_at: now.toISOString(),
        })
        .execute();
      const view = await getDocument(trx, id);
      // Last step before the commit: nothing refers to the file until then.
      renameSync(partial, file);
      syncFolder(dir);
      return view;
    });
  } catch (error) {
    rmSync(partial, { force: true });
    rmSync(file, { force: true });
    throw error;
  }
}

async function amend(
  ctx: WriteContext,
  id: string,
  amendmentId: string | null,
  change: (current: DocumentView) => {
    category: DocumentCategory;
    title: string | null;
    captured_on: string | null;
    withdrawn_reason: DocumentWithdrawReason | null;
  },
): Promise<DocumentView> {
  const current = await getDocument(ctx.trx, id);
  if (current.withdrawn) throw new DocumentError('document_withdrawn');
  if (current.amendmentId !== amendmentId) throw new DocumentError('stale_version');
  const values = { document_id: id, replaces_id: amendmentId, ...change(current) };
  const newId = uuidv7(ctx.now.getTime());
  const meta = await syncedCreate(ctx, 'document_amendment', newId, values);
  await ctx.trx
    .insertInto('document_amendment')
    .values({ id: newId, ...values, ...meta })
    .execute();
  return getDocument(ctx.trx, id);
}

/** Corrects the description. `amendmentId` is the state the user was looking at. */
export function correctDocument(
  ctx: WriteContext,
  id: string,
  amendmentId: string | null,
  input: DocumentData,
): Promise<DocumentView> {
  const { category, title, capturedOn } = input;
  if (!category) throw new Error('incomplete document'); // refused by the schema
  return amend(ctx, id, amendmentId, () => ({
    category,
    title,
    captured_on: capturedOn,
    withdrawn_reason: null,
  }));
}

/** Withdraws a document added by mistake. It stays in the record, marked as withdrawn. */
export function withdrawDocument(
  ctx: WriteContext,
  id: string,
  amendmentId: string | null,
  reason: DocumentWithdrawReason,
): Promise<DocumentView> {
  return amend(ctx, id, amendmentId, (current) => ({
    category: current.category,
    title: current.title,
    captured_on: current.capturedOn,
    withdrawn_reason: reason,
  }));
}
