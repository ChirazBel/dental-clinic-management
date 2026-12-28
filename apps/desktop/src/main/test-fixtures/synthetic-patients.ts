/**
 * Deterministic generator of invented patients for tests (part of TASKS T3.11). Common Tunisian
 * first and last names are combined at random; phone and ID numbers are sequential. No real person.
 */
import { uuidv7 } from '@dcm/shared';
import type Sqlite from 'better-sqlite3-multiple-ciphers';
import { PatientInputSchema, type PatientData } from '../../shared/patients';
import { searchIndexRow } from '../services/patient-search';

const LAST = [
  ['Ben Salah', 'بن صالح'],
  ['Trabelsi', 'الطرابلسي'],
  ['Gharbi', 'الغربي'],
  ['Jaziri', 'الجزيري'],
  ['Mejri', 'الماجري'],
  ['Bouazizi', 'البوعزيزي'],
  ['Hammami', 'الهمامي'],
  ['Chebbi', 'الشابي'],
  ['Ayari', 'العياري'],
  ['Sfaxi', 'الصفاقسي'],
  ['Kéfi', 'الكافي'],
  ['Ben Amor', 'بن عمر'],
] as const;
const FIRST = [
  ['Mohamed', 'محمد', 'male'],
  ['Amine', 'أمين', 'male'],
  ['Fatma', 'فاطمة', 'female'],
  ['Mariem', 'مريم', 'female'],
  ['Youssef', 'يوسف', 'male'],
  ['Zeïneb', 'زينب', 'female'],
  ['Sami', 'سامي', 'male'],
  ['Leïla', 'ليلى', 'female'],
  ['Ahmed', 'أحمد', 'male'],
  ['Ines', 'إيناس', 'female'],
] as const;

/** Parsed form input, all fields optional: what the main process works with. */
export function patientData(input: Record<string, unknown> = {}): PatientData {
  return PatientInputSchema.parse({ lastName: 'Exemple', firstName: 'Test', ...input });
}

/** Deterministic: the same seed gives the same numbers. */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

export function* syntheticPatients(count: number, seed = 1): Generator<PatientData> {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const two = (n: number) => String(n).padStart(2, '0');
  const empty = patientData();
  for (let i = 0; i < count; i++) {
    const last = pick(LAST);
    const first = pick(FIRST);
    const script = next();
    yield {
      ...empty,
      fileNumber: `S-${String(i + 1).padStart(6, '0')}`,
      lastName: script < 0.9 ? last[0] : null,
      firstName: script < 0.9 ? first[0] : null,
      lastNameAr: script > 0.4 ? last[1] : null,
      firstNameAr: script > 0.4 ? first[1] : null,
      sex: first[2],
      birthDate: `${1940 + Math.floor(next() * 80)}-${two(1 + Math.floor(next() * 12))}-${two(1 + Math.floor(next() * 28))}`,
      phonePrimary: String(20_000_000 + i),
      nationalIdType: 'cin',
      nationalId: String(i).padStart(8, '0'),
    };
  }
}

/**
 * Fills a test database directly, bypassing recordChange() (no events, no audit): only for
 * measuring reads on a large register.
 */
export function bulkInsertPatients(raw: Sqlite.Database, patients: Iterable<PatientData>): void {
  const now = new Date('2026-12-21T09:00:00Z');
  const patient = raw.prepare(
    `insert into patient (id, file_number, last_name, first_name, last_name_ar, first_name_ar, sex,
       birth_date, phone_primary, national_id_type, national_id, created_at, updated_at,
       origin_device_id, last_hlc)
     values (@id, @file_number, @last_name, @first_name, @last_name_ar, @first_name_ar, @sex,
       @birth_date, @phone_primary, @national_id_type, @national_id, @at, @at, 'bulk', 'bulk')`,
  );
  const index = raw.prepare(
    `insert into patient_search_index (patient_id, names, numbers, sort_key, name_key, name_key_ar,
       phone_key, phone_key_2, national_id_key)
     values (@patient_id, @names, @numbers, @sort_key, @name_key, @name_key_ar, @phone_key,
       @phone_key_2, @national_id_key)`,
  );
  raw.transaction(() => {
    for (const p of patients) {
      const row = {
        id: uuidv7(now.getTime()),
        file_number: p.fileNumber!,
        last_name: p.lastName,
        first_name: p.firstName,
        last_name_ar: p.lastNameAr,
        first_name_ar: p.firstNameAr,
        sex: p.sex,
        birth_date: p.birthDate,
        phone_primary: p.phonePrimary,
        phone_secondary: null,
        national_id_type: p.nationalIdType,
        national_id: p.nationalId,
        at: now.toISOString(),
      };
      const { phone_secondary: _none, ...columns } = row;
      patient.run(columns);
      index.run(searchIndexRow(row.id, row));
    }
  })();
}
