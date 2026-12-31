/**
 * Patient register (T3.1): the only writer of the `patient` table. Every write goes through
 * recordChange() and updates the search index in the same transaction.
 */
import { uuidv7 } from '@dcm/shared';
import type { Kysely, Selectable, Transaction } from 'kysely';
import type {
  MergedFile,
  PatientCreateResult,
  PatientData,
  PatientFields,
  PatientView,
  PossibleDuplicate,
} from '../../shared/patients';
import type { Database, PatientTable } from '../db/schema';
import { findPossibleDuplicates, indexPatient, unindexPatient } from './patient-search';
import { syncedCreate, syncedUpdate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;

export class PatientError extends Error {
  constructor(
    readonly code:
      | 'patient_not_found'
      | 'patient_merged'
      | 'patient_not_merged'
      | 'patient_has_merged_files'
      | 'stale_version'
      | 'file_number_taken'
      | 'file_number_required'
      | 'series_exhausted'
      | 'allergies_recorded'
      | 'allergy_exists'
      | 'allergy_not_found'
      | 'finding_not_found'
      | 'finding_contradicts'
      | 'note_not_found'
      | 'note_withdrawn'
      | 'visit_unavailable'
      | 'plan_not_found'
      | 'plan_not_draft'
      | 'plan_incomplete'
      | 'plan_option_accepted'
      | 'plan_item_unavailable'
      | 'performer_unavailable'
      | 'treatment_not_found'
      | 'treatment_withdrawn'
      | 'exam_not_found'
      | 'exam_withdrawn'
      | 'procedure_unavailable'
      | 'status_not_allowed',
  ) {
    super(code);
    this.name = 'PatientError';
  }
}

const toColumns = (p: PatientData) => ({
  last_name: p.lastName,
  first_name: p.firstName,
  last_name_ar: p.lastNameAr,
  first_name_ar: p.firstNameAr,
  sex: p.sex,
  birth_date: p.birthDate,
  phone_primary: p.phonePrimary,
  phone_secondary: p.phoneSecondary,
  email: p.email,
  address: p.address,
  city: p.city,
  national_id_type: p.nationalIdType,
  national_id: p.nationalId,
  cnam_regime: p.cnamRegime,
  cnam_number: p.cnamNumber,
  mutual_name: p.mutualName,
  guardian_name: p.guardianName,
  guardian_phone: p.guardianPhone,
  notes_admin: p.notesAdmin,
});

function toFields(row: Selectable<PatientTable>): PatientFields {
  return {
    id: row.id,
    fileNumber: row.file_number,
    lastName: row.last_name,
    firstName: row.first_name,
    lastNameAr: row.last_name_ar,
    firstNameAr: row.first_name_ar,
    sex: row.sex,
    birthDate: row.birth_date,
    phonePrimary: row.phone_primary,
    phoneSecondary: row.phone_secondary,
    email: row.email,
    address: row.address,
    city: row.city,
    nationalIdType: row.national_id_type,
    nationalId: row.national_id,
    cnamRegime: row.cnam_regime,
    cnamNumber: row.cnam_number,
    mutualName: row.mutual_name,
    guardianName: row.guardian_name,
    guardianPhone: row.guardian_phone,
    notesAdmin: row.notes_admin,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function patientRow(db: Db, id: string): Promise<Selectable<PatientTable>> {
  const row = await db
    .selectFrom('patient')
    .selectAll()
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw new PatientError('patient_not_found');
  return row;
}

/** The row of a file in use. One merged into another is not read or written on its own. */
async function openRow(db: Db, id: string): Promise<Selectable<PatientTable>> {
  const row = await patientRow(db, id);
  if (row.merged_into_id) throw new PatientError('patient_merged');
  return row;
}

async function mergedFiles(db: Db, id: string): Promise<MergedFile[]> {
  const rows = await db
    .selectFrom('patient as p')
    .leftJoin('user_account as u', 'u.id', 'p.updated_by')
    .selectAll('p')
    .select('u.display_name as merged_by')
    .where('p.merged_into_id', '=', id)
    .where('p.deleted_at', 'is', null)
    .orderBy('p.last_hlc')
    .execute();
  // A merged file cannot be edited, so its last change is the merge.
  return rows.map((row) => ({
    ...toFields(row),
    mergedAt: row.updated_at,
    mergedBy: row.merged_by,
  }));
}

export async function getPatient(db: Db, id: string): Promise<PatientView> {
  const row = await openRow(db, id);
  return { ...toFields(row), mergedFiles: await mergedFiles(db, id) };
}

/** Tombstoned rows count: their number stays taken. */
async function fileNumberTaken(db: Db, fileNumber: string): Promise<boolean> {
  return Boolean(
    await db
      .selectFrom('patient')
      .select('id')
      .where('file_number', '=', fileNumber)
      .executeTakeFirst(),
  );
}

/**
 * Next number of this device's series, e.g. A-00012 (provisional format, Q-B1). The series
 * belongs to the device: a restored installation has a new device id and therefore starts a new
 * letter, so it cannot repeat numbers the original computer gave out after the backup. Two
 * computers set up separately would both start at A: Phase 6 device registration must assign
 * the letter (TASKS T6.13).
 */
async function allocateFileNumber(ctx: WriteContext): Promise<string> {
  const { trx, device } = ctx;
  let series = await trx
    .selectFrom('number_series')
    .select(['series_code', 'next_value'])
    .where('device_id', '=', device.deviceId)
    .executeTakeFirst();
  if (!series) {
    const used = new Set(
      (await trx.selectFrom('number_series').select('series_code').execute()).map(
        (r) => r.series_code,
      ),
    );
    for (const code of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
      if (used.has(code)) continue;
      // Also skip a letter that patients (e.g. received from another computer) already use.
      const inUse = await trx
        .selectFrom('patient')
        .select('id')
        .where('file_number', '>=', `${code}-`)
        .where('file_number', '<', `${code}.`)
        .limit(1)
        .executeTakeFirst();
      if (inUse) continue;
      series = { series_code: code, next_value: 1 };
      await trx
        .insertInto('number_series')
        .values({ ...series, device_id: device.deviceId, created_at: ctx.now.toISOString() })
        .execute();
      break;
    }
    if (!series) throw new PatientError('series_exhausted');
  }
  let value = series.next_value;
  const format = () => `${series.series_code}-${String(value).padStart(5, '0')}`;
  while (await fileNumberTaken(trx, format())) value += 1;
  await trx
    .updateTable('number_series')
    .set({ next_value: value + 1 })
    .where('series_code', '=', series.series_code)
    .execute();
  return format();
}

/**
 * Registers a patient. Unless the user has confirmed that this is a new person, possible
 * duplicates are returned instead and nothing is written.
 */
export async function createPatient(
  ctx: WriteContext,
  input: PatientData,
  confirmedNew: boolean,
): Promise<PatientCreateResult> {
  const columns = toColumns(input);
  if (!confirmedNew) {
    const duplicates = await findPossibleDuplicates(ctx.trx, { ...columns, file_number: '' });
    if (duplicates.length > 0) return { status: 'possible_duplicates', duplicates };
  }
  if (input.fileNumber && (await fileNumberTaken(ctx.trx, input.fileNumber))) {
    throw new PatientError('file_number_taken');
  }
  const values = { file_number: input.fileNumber ?? (await allocateFileNumber(ctx)), ...columns };
  const id = uuidv7(ctx.now.getTime());
  const meta = await syncedCreate(ctx, 'patient', id, values);
  await ctx.trx
    .insertInto('patient')
    .values({ id, ...values, ...meta })
    .execute();
  await indexPatient(ctx.trx, id, values);
  return { status: 'created', patient: await getPatient(ctx.trx, id) };
}

/** Saves the fields that changed. `baseVersion` is the version the user was looking at. */
export async function updatePatient(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
  input: PatientData,
): Promise<PatientView> {
  const current = await openRow(ctx.trx, id);
  if (current.version !== baseVersion) throw new PatientError('stale_version');
  if (!input.fileNumber) throw new PatientError('file_number_required');
  const next = { file_number: input.fileNumber, ...toColumns(input) };
  const changes = Object.fromEntries(
    Object.entries(next).filter(([name, value]) => current[name as keyof typeof next] !== value),
  ) as Partial<typeof next>;
  if (Object.keys(changes).length === 0) return getPatient(ctx.trx, id);
  if (changes.file_number && (await fileNumberTaken(ctx.trx, changes.file_number))) {
    throw new PatientError('file_number_taken');
  }
  const meta = await syncedUpdate(ctx, 'patient', id, baseVersion, changes);
  await ctx.trx
    .updateTable('patient')
    .set({ ...changes, ...meta })
    .where('id', '=', id)
    .execute();
  await indexPatient(ctx.trx, id, next);
  return getPatient(ctx.trx, id);
}

/** Files that may be the same person as this one, for a merge. */
export async function duplicatesOf(db: Db, id: string): Promise<PossibleDuplicate[]> {
  return (await findPossibleDuplicates(db, await openRow(db, id))).filter((d) => d.id !== id);
}

async function setMergedInto(
  ctx: WriteContext,
  file: Selectable<PatientTable>,
  mergedIntoId: string | null,
): Promise<void> {
  const changes = { merged_into_id: mergedIntoId };
  const meta = await syncedUpdate(ctx, 'patient', file.id, file.version, changes);
  await ctx.trx
    .updateTable('patient')
    .set({ ...changes, ...meta })
    .where('id', '=', file.id)
    .execute();
}

/**
 * Merges a duplicate into the file that is kept (T3.10). Nothing is copied, moved or deleted: the
 * records of both files are read together, and separateFile() undoes it. `versions` are those the
 * user compared.
 */
export async function mergePatients(
  ctx: WriteContext,
  kept: { id: string; version: number },
  duplicate: { id: string; version: number },
): Promise<PatientView> {
  if (kept.id === duplicate.id) throw new Error('a file cannot be merged into itself');
  const target = await openRow(ctx.trx, kept.id);
  const source = await openRow(ctx.trx, duplicate.id);
  if (target.version !== kept.version || source.version !== duplicate.version) {
    throw new PatientError('stale_version');
  }
  // One level only, so that separating a file always gives back exactly what was merged.
  if ((await mergedFiles(ctx.trx, source.id)).length > 0) {
    throw new PatientError('patient_has_merged_files');
  }
  await setMergedInto(ctx, source, target.id);
  await unindexPatient(ctx.trx, source.id);
  await indexPatient(ctx.trx, target.id, target);
  return getPatient(ctx.trx, target.id);
}

/**
 * Makes a merged file a file of its own again, with everything that was recorded in it. What was
 * recorded since the merge stays with the file that was kept. Returns the kept file.
 */
export async function separateFile(
  ctx: WriteContext,
  id: string,
  version: number,
): Promise<PatientView> {
  const file = await patientRow(ctx.trx, id);
  if (!file.merged_into_id) throw new PatientError('patient_not_merged');
  if (file.version !== version) throw new PatientError('stale_version');
  const kept = await patientRow(ctx.trx, file.merged_into_id);
  await setMergedInto(ctx, file, null);
  await indexPatient(ctx.trx, file.id, file);
  await indexPatient(ctx.trx, kept.id, kept);
  return getPatient(ctx.trx, kept.id);
}
