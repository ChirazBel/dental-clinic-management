/**
 * The files of one patient (T3.10): the file that is kept, and the duplicates merged into it. Every
 * read of a patient's records goes through here, because merging moves no record.
 */
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from '../db/schema';

type Db = Kysely<Database> | Transaction<Database>;

/** The given file first, then the files merged into it, the first merged first. */
export async function patientFiles(
  db: Db,
  patientId: string,
): Promise<{ id: string; mergedHlc: string | null }[]> {
  const merged = await db
    .selectFrom('patient')
    .select(['id', 'last_hlc'])
    .where('merged_into_id', '=', patientId)
    .where('deleted_at', 'is', null)
    .orderBy('last_hlc')
    .execute();
  // A merged file cannot be edited, so its last change is the merge.
  return [
    { id: patientId, mergedHlc: null },
    ...merged.map((file) => ({ id: file.id, mergedHlc: file.last_hlc })),
  ];
}

export async function patientFileIds(db: Db, patientId: string): Promise<string[]> {
  return (await patientFiles(db, patientId)).map((file) => file.id);
}

/** For a join: the file to show, when `own` is the file that a record was made in. */
export const keptFileId = sql<string>`coalesce(own.merged_into_id, own.id)`;
