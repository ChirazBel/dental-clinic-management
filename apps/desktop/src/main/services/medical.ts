/**
 * Medical history and allergies (T3.4): the only writer of `patient_medical_profile` and
 * `allergy`. Clinical data: nothing is overwritten or deleted. Every write goes through
 * recordChange() in the same transaction.
 */
import { normalizeSearchText, uuidv7 } from '@dcm/shared';
import type { Kysely, Transaction } from 'kysely';
import {
  ALLERGY_SEVERITIES,
  ConditionAnswersSchema,
  type AllergyData,
  type AllergyEndReason,
  type AllergyStatus,
  type MedicalProfileData,
  type MedicalProfileView,
  type MedicalRecordView,
} from '../../shared/medical';
import type { Database } from '../db/schema';
import { patientFileIds, patientFiles } from './patient-files';
import { getPatient, PatientError } from './patients';
import { syncedCreate, syncedUpdate, type WriteContext } from './synced-write';

type Db = Kysely<Database> | Transaction<Database>;

/** Every version of the medical history in these files, the latest first. */
async function profileVersions(db: Db, fileIds: string[], limit?: number) {
  let query = db
    .selectFrom('patient_medical_profile as p')
    .leftJoin('user_account as u', 'u.id', 'p.created_by')
    .selectAll('p')
    .select('u.display_name as author')
    .where('p.patient_id', 'in', fileIds)
    .where('p.deleted_at', 'is', null)
    .orderBy('p.last_hlc', 'desc');
  if (limit) query = query.limit(limit);
  const rows = await query.execute();
  return rows.map((row) => ({
    hlc: row.last_hlc,
    view: {
      id: row.id,
      conditions: ConditionAnswersSchema.parse(JSON.parse(row.conditions)),
      conditionDetails: row.condition_details,
      medications: row.medications,
      pregnancy: row.pregnancy,
      smoking: row.smoking,
      otherNotes: row.other_notes,
      noKnownAllergies: row.no_known_allergies === 1,
      recordedAt: row.created_at,
      recordedBy: row.author,
    } satisfies MedicalProfileView,
  }));
}

/**
 * The answers that count, the latest first. There is one, unless files were merged and nobody has
 * gone through the questionnaire with the patient since: then each file still has its own answers,
 * and none of them may hide the others.
 */
async function currentProfiles(db: Db, patientId: string) {
  const files = await patientFiles(db, patientId);
  const latest = await Promise.all(
    files.map(async (file) => ({
      mergedHlc: file.mergedHlc,
      profile: (await profileVersions(db, [file.id], 1))[0],
    })),
  );
  const kept = latest[0]?.profile;
  return latest
    .filter(({ mergedHlc }) => !mergedHlc || !kept || kept.hlc < mergedHlc)
    .flatMap(({ profile }) => profile ?? [])
    .sort((a, b) => (a.hlc < b.hlc ? 1 : -1));
}

export async function getMedicalRecord(db: Db, patientId: string): Promise<MedicalRecordView> {
  await getPatient(db, patientId);
  const [latest, ...toReview] = await currentProfiles(db, patientId);
  const rows = await db
    .selectFrom('allergy as a')
    .leftJoin('user_account as c', 'c.id', 'a.created_by')
    .leftJoin('user_account as e', 'e.id', 'a.updated_by')
    .selectAll('a')
    .select(['c.display_name as author', 'e.display_name as editor'])
    .where('a.patient_id', 'in', await patientFileIds(db, patientId))
    .where('a.deleted_at', 'is', null)
    .orderBy('a.last_hlc')
    .execute();
  const lastAllergyChange = rows.at(-1)?.last_hlc ?? '';

  let allergyStatus: AllergyStatus = 'not_recorded';
  if (rows.some((row) => !row.ended_at)) allergyStatus = 'recorded';
  // "None known" said before an allergy was recorded says nothing about today, even if that
  // allergy has been ended since: the patient must be asked again.
  else if (latest?.view.noKnownAllergies && latest.hlc > lastAllergyChange) {
    allergyStatus = 'none_known';
  }

  const rank = (row: (typeof rows)[number]) =>
    (row.ended_at ? ALLERGY_SEVERITIES.length : 0) + ALLERGY_SEVERITIES.indexOf(row.severity);
  return {
    allergyStatus,
    allergies: rows
      .sort((a, b) => rank(a) - rank(b))
      .map((row) => ({
        id: row.id,
        substance: row.substance,
        reaction: row.reaction,
        severity: row.severity,
        recordedAt: row.created_at,
        recordedBy: row.author,
        ended:
          row.ended_at && row.end_reason
            ? { at: row.ended_at, by: row.editor, reason: row.end_reason }
            : null,
        version: row.version,
      })),
    profile: latest?.view ?? null,
    toReview: toReview.map((version) => version.view),
  };
}

export async function medicalHistoryVersions(
  db: Db,
  patientId: string,
): Promise<MedicalProfileView[]> {
  await getPatient(db, patientId);
  return (await profileVersions(db, await patientFileIds(db, patientId))).map(
    (version) => version.view,
  );
}

/**
 * Adds a version of the medical history. `replacesId` is the version the user was looking at
 * (null if there was none): refused if someone saved another one since. Saving the same answers
 * again is allowed: it records that they were checked with the patient on that day.
 */
export async function saveMedicalProfile(
  ctx: WriteContext,
  patientId: string,
  replacesId: string | null,
  input: MedicalProfileData,
): Promise<MedicalRecordView> {
  const record = await getMedicalRecord(ctx.trx, patientId);
  if ((record.profile?.id ?? null) !== replacesId) throw new PatientError('stale_version');
  if (input.noKnownAllergies && record.allergyStatus === 'recorded') {
    throw new PatientError('allergies_recorded');
  }
  const values = {
    patient_id: patientId,
    replaces_id: replacesId,
    condition_details: input.conditionDetails,
    medications: input.medications,
    pregnancy: input.pregnancy,
    smoking: input.smoking,
    other_notes: input.otherNotes,
    no_known_allergies: input.noKnownAllergies ? (1 as const) : (0 as const),
  };
  const id = uuidv7(ctx.now.getTime());
  const meta = await syncedCreate(ctx, 'patient_medical_profile', id, {
    ...values,
    conditions: input.conditions,
  });
  await ctx.trx
    .insertInto('patient_medical_profile')
    .values({ id, ...values, conditions: JSON.stringify(input.conditions), ...meta })
    .execute();
  return getMedicalRecord(ctx.trx, patientId);
}

export async function addAllergy(
  ctx: WriteContext,
  patientId: string,
  input: AllergyData,
): Promise<MedicalRecordView> {
  const { substance, reaction, severity } = input;
  // Guaranteed by AllergyInputSchema; narrows the types.
  if (!substance || !severity) throw new Error('incomplete allergy');
  const { allergies } = await getMedicalRecord(ctx.trx, patientId);
  const key = normalizeSearchText(substance);
  if (allergies.some((a) => !a.ended && normalizeSearchText(a.substance) === key)) {
    throw new PatientError('allergy_exists');
  }
  const values = { patient_id: patientId, substance, reaction, severity };
  const id = uuidv7(ctx.now.getTime());
  const meta = await syncedCreate(ctx, 'allergy', id, values);
  await ctx.trx
    .insertInto('allergy')
    .values({ id, ...values, ended_at: null, end_reason: null, ...meta })
    .execute();
  return getMedicalRecord(ctx.trx, patientId);
}

/** Ends an allergy (recorded by mistake, or ruled out). It stays in the record. */
export async function endAllergy(
  ctx: WriteContext,
  id: string,
  baseVersion: number,
  reason: AllergyEndReason,
): Promise<MedicalRecordView> {
  const row = await ctx.trx
    .selectFrom('allergy')
    .select(['patient_id', 'version', 'ended_at'])
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw new PatientError('allergy_not_found');
  if (row.version !== baseVersion || row.ended_at) throw new PatientError('stale_version');
  const changes = { ended_at: ctx.now.toISOString(), end_reason: reason };
  const meta = await syncedUpdate(ctx, 'allergy', id, baseVersion, changes);
  await ctx.trx
    .updateTable('allergy')
    .set({ ...changes, ...meta })
    .where('id', '=', id)
    .execute();
  const { merged_into_id } = await ctx.trx
    .selectFrom('patient')
    .select('merged_into_id')
    .where('id', '=', row.patient_id)
    .executeTakeFirstOrThrow();
  return getMedicalRecord(ctx.trx, merged_into_id ?? row.patient_id);
}
