/**
 * The local patient search index (T3.3): derived from the patient row, normalised so that either
 * script, accents, spacing and phone formats do not matter. Written in the same transaction as
 * the row; the FTS5 table follows by trigger. Deleted patients must be removed from the index
 * (none can be deleted yet): the search relies on it.
 */
import {
  identifierKey,
  nameKey,
  nameSearchTerms,
  normalizeSearchText,
  patientSearchExpression,
  phoneKey,
} from '@dcm/shared';
import { sql, type Insertable, type Kysely, type Selectable, type Transaction } from 'kysely';
import {
  PATIENT_PAGE_SIZE,
  type DuplicateReason,
  type PatientSearchQuery,
  type PatientSearchResult,
  type PatientSummary,
  type PossibleDuplicate,
} from '../../shared/patients';
import type { Database, PatientSearchIndexTable, PatientTable } from '../db/schema';

type Db = Kysely<Database> | Transaction<Database>;

export type IndexedPatient = Pick<
  Selectable<PatientTable>,
  | 'file_number'
  | 'last_name'
  | 'first_name'
  | 'last_name_ar'
  | 'first_name_ar'
  | 'phone_primary'
  | 'phone_secondary'
  | 'national_id'
>;

export function searchIndexRow(
  patientId: string,
  p: IndexedPatient,
): Insertable<PatientSearchIndexTable> {
  const file = identifierKey(p.file_number);
  const phone = phoneKey(p.phone_primary);
  const phone2 = phoneKey(p.phone_secondary);
  const nationalId = identifierKey(p.national_id);
  // A-00012 is also found by typing 12.
  const shortNumber = /0*(\d+)$/.exec(p.file_number)?.[1] ?? null;
  const numbers = new Set([file, shortNumber, phone, phone2, nationalId]);
  return {
    patient_id: patientId,
    names: nameSearchTerms(p.last_name, p.first_name, p.last_name_ar, p.first_name_ar),
    numbers: [...numbers].filter(Boolean).join(' '),
    sort_key: normalizeSearchText(
      p.last_name && p.first_name
        ? `${p.last_name} ${p.first_name}`
        : `${p.last_name_ar ?? ''} ${p.first_name_ar ?? ''}`,
    ),
    name_key: p.last_name && p.first_name ? nameKey(p.last_name, p.first_name) : null,
    name_key_ar:
      p.last_name_ar && p.first_name_ar ? nameKey(p.last_name_ar, p.first_name_ar) : null,
    phone_key: phone,
    phone_key_2: phone2,
    national_id_key: nationalId,
  };
}

export async function indexPatient(trx: Db, patientId: string, p: IndexedPatient): Promise<void> {
  const row = searchIndexRow(patientId, p);
  await trx
    .insertInto('patient_search_index')
    .values(row)
    .onConflict((oc) => oc.column('patient_id').doUpdateSet(row))
    .execute();
}

const SUMMARY_COLUMNS = [
  'patient.id',
  'patient.file_number',
  'patient.last_name',
  'patient.first_name',
  'patient.last_name_ar',
  'patient.first_name_ar',
  'patient.birth_date',
  'patient.phone_primary',
] as const;

type SummaryRow = Pick<
  Selectable<PatientTable>,
  | 'id'
  | 'file_number'
  | 'last_name'
  | 'first_name'
  | 'last_name_ar'
  | 'first_name_ar'
  | 'birth_date'
  | 'phone_primary'
>;

function toSummary(row: SummaryRow): PatientSummary {
  return {
    id: row.id,
    fileNumber: row.file_number,
    lastName: row.last_name,
    firstName: row.first_name,
    lastNameAr: row.last_name_ar,
    firstNameAr: row.first_name_ar,
    birthDate: row.birth_date,
    phonePrimary: row.phone_primary,
  };
}

/** Matching patients by name order; without search text, the most recently changed first. */
export async function searchPatients(
  db: Db,
  query: PatientSearchQuery,
): Promise<PatientSearchResult> {
  const offset = query.offset ?? 0;
  const page = (rows: SummaryRow[]): PatientSearchResult => ({
    patients: rows.slice(0, PATIENT_PAGE_SIZE).map(toSummary),
    hasMore: rows.length > PATIENT_PAGE_SIZE,
  });

  if (query.text.trim() === '') {
    return page(
      await db
        .selectFrom('patient')
        .select(SUMMARY_COLUMNS)
        .where('deleted_at', 'is', null)
        .orderBy('updated_at', 'desc')
        .orderBy('id', 'desc')
        .limit(PATIENT_PAGE_SIZE + 1)
        .offset(offset)
        .execute(),
    );
  }
  const expression = patientSearchExpression(query.text);
  if (!expression) return { patients: [], hasMore: false };
  // Walks the index in name order and stops after one page, so that a broad search (one letter)
  // costs no more than a precise one. The unary + keeps SQLite from looking up and sorting every
  // match instead. Only the rows of the page are read from `patient`.
  const matches = sql<number>`(
    select doc_id from patient_search_index
    where +doc_id in (select rowid from patient_search where patient_search match ${expression})
    order by sort_key, doc_id
    limit ${PATIENT_PAGE_SIZE + 1} offset ${offset})`;
  return page(
    await db
      .selectFrom('patient_search_index as s')
      .innerJoin('patient', 'patient.id', 's.patient_id')
      .select(SUMMARY_COLUMNS)
      .where('s.doc_id', 'in', matches)
      .orderBy('s.sort_key')
      .orderBy('s.doc_id')
      .execute(),
  );
}

const MAX_DUPLICATES = 10;
const REASON_ORDER: DuplicateReason[] = ['national_id', 'name_birth_date', 'name', 'phone'];

/**
 * Patients who may be the person being registered (FR-PAT-8): same ID document, same name in
 * either script with the same birth date (or one of them unknown), or same phone number. Two
 * people with the same name and different birth dates are not reported.
 */
export async function findPossibleDuplicates(
  db: Db,
  p: IndexedPatient & Pick<Selectable<PatientTable>, 'birth_date'>,
): Promise<PossibleDuplicate[]> {
  const key = searchIndexRow('', p);
  const phones = [key.phone_key, key.phone_key_2].filter((v): v is string => Boolean(v));
  const rows = await db
    .selectFrom('patient_search_index as s')
    .innerJoin('patient', 'patient.id', 's.patient_id')
    .select(SUMMARY_COLUMNS)
    .select(['s.name_key', 's.name_key_ar', 's.phone_key', 's.phone_key_2', 's.national_id_key'])
    .where('patient.deleted_at', 'is', null)
    .where((eb) =>
      eb.or([
        ...(key.national_id_key ? [eb('s.national_id_key', '=', key.national_id_key)] : []),
        ...(key.name_key ? [eb('s.name_key', '=', key.name_key)] : []),
        ...(key.name_key_ar ? [eb('s.name_key_ar', '=', key.name_key_ar)] : []),
        ...(phones.length > 0
          ? [eb('s.phone_key', 'in', phones), eb('s.phone_key_2', 'in', phones)]
          : []),
      ]),
    )
    .execute();

  const found: PossibleDuplicate[] = [];
  for (const row of rows) {
    const reasons: DuplicateReason[] = [];
    if (key.national_id_key && row.national_id_key === key.national_id_key) {
      reasons.push('national_id');
    }
    const sameName =
      (key.name_key && row.name_key === key.name_key) ||
      (key.name_key_ar && row.name_key_ar === key.name_key_ar);
    if (sameName) {
      if (!p.birth_date || !row.birth_date) reasons.push('name');
      else if (p.birth_date === row.birth_date) reasons.push('name_birth_date');
    }
    if (phones.some((phone) => phone === row.phone_key || phone === row.phone_key_2)) {
      reasons.push('phone');
    }
    if (reasons.length > 0) found.push({ ...toSummary(row), reasons });
  }
  const rank = (d: PossibleDuplicate) => REASON_ORDER.indexOf(d.reasons[0]!);
  return found.sort((a, b) => rank(a) - rank(b)).slice(0, MAX_DUPLICATES);
}
