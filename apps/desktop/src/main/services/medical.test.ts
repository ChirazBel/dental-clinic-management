/** Medical history and allergies (T3.4). Synthetic data only. */
import { describe, expect, it } from 'vitest';
import {
  AllergyInputSchema,
  MedicalProfileInputSchema,
  type AllergyInput,
  type MedicalProfileInput,
} from '../../shared/medical';
import { patientData } from '../test-fixtures/synthetic-patients';
import { useTestDatabase } from '../test-utils';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import {
  addAllergy,
  endAllergy,
  getMedicalRecord,
  medicalHistoryVersions,
  saveMedicalProfile,
} from './medical';
import { createPatient } from './patients';
import type { WriteContext } from './synced-write';

const EMPTY: MedicalProfileInput = { conditions: {}, noKnownAllergies: false };

describe('medical record', () => {
  const openDb = useTestDatabase();

  async function setup() {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    let now = new Date('2026-12-21T09:00:00Z').getTime();
    const write = <T>(fn: (w: WriteContext) => Promise<T>) =>
      db
        .transaction()
        .execute((trx) => fn({ trx, device, userId: null, now: new Date((now += 1000)) }));
    const created = await write((w) => createPatient(w, patientData({}), true));
    if (created.status !== 'created') throw new Error('not created');
    const id = created.patient.id;
    return {
      db,
      id,
      record: () => getMedicalRecord(db, id),
      save: (replaces: string | null, input: Partial<MedicalProfileInput>, patient = id) =>
        write((w) =>
          saveMedicalProfile(
            w,
            patient,
            replaces,
            MedicalProfileInputSchema.parse({ ...EMPTY, ...input }),
          ),
        ),
      add: (input: AllergyInput) =>
        write((w) => addAllergy(w, id, AllergyInputSchema.parse(input))),
      end: (allergy: string, version: number, reason: 'entered_in_error' | 'ruled_out') =>
        write((w) => endAllergy(w, allergy, version, reason)),
    };
  }

  it('keeps every version, and refuses one based on an outdated version', async () => {
    const m = await setup();
    const first = await m.save(null, { conditions: { diabetes: 'yes', epilepsy: 'no' } });
    const second = await m.save(first.profile!.id, {
      conditions: { diabetes: 'yes' },
      medications: 'Metformine',
    });
    expect(second.profile).toMatchObject({
      conditions: { diabetes: 'yes' },
      medications: 'Metformine',
    });
    await expect(m.save(first.profile!.id, { smoking: 'never' })).rejects.toMatchObject({
      code: 'stale_version',
    });
    await expect(m.save(null, { smoking: 'never' })).rejects.toMatchObject({
      code: 'stale_version',
    });
    const versions = await medicalHistoryVersions(m.db, m.id);
    expect(versions.map((v) => v.conditions)).toEqual([
      { diabetes: 'yes' },
      { diabetes: 'yes', epilepsy: 'no' },
    ]);
    const rows = await m.db.selectFrom('patient_medical_profile').select('replaces_id').execute();
    expect(rows.map((r) => r.replaces_id)).toEqual([null, first.profile!.id]);
  });

  it('records one event and one audit entry per write, without any clinical value in the audit', async () => {
    const m = await setup();
    await m.save(null, {
      conditions: { hiv: 'yes' },
      otherNotes: 'Remarque inventée',
    });
    const { allergies } = await m.add({
      substance: 'Pénicilline',
      reaction: 'Urticaire',
      severity: 'severe',
    });
    await m.end(allergies[0]!.id, 1, 'ruled_out');
    const events = await m.db.selectFrom('sync_outbox').selectAll().orderBy('seq').execute();
    expect(events.map((e) => `${e.entity_type}.${e.operation}`)).toEqual([
      'patient.create',
      'patient_medical_profile.create',
      'allergy.create',
      'allergy.update',
    ]);
    expect(JSON.parse(events[1]!.payload)).toMatchObject({
      patient_id: m.id,
      conditions: { hiv: 'yes' },
    });
    const audit = await m.db.selectFrom('audit_log').selectAll().execute();
    expect(audit).toHaveLength(4);
    expect(JSON.stringify(audit)).not.toMatch(/hiv|inventée|nicilline|Urticaire|severe|ruled_out/);
    expect((await verifyAuditChain(m.db)).valid).toBe(true);
  });

  it('keeps an answer to the retired question as given, without answering the new ones', async () => {
    const m = await setup();
    const first = await m.save(null, { conditions: { blood_borne_infection: 'yes' } });
    expect((await m.record()).profile!.conditions).toEqual({ blood_borne_infection: 'yes' });
    // The next version can carry it along, or replace it once the patient was asked again.
    const second = await m.save(first.profile!.id, {
      conditions: { blood_borne_infection: 'yes', diabetes: 'no' },
    });
    const third = await m.save(second.profile!.id, {
      conditions: { hepatitis_or_blood_borne: 'yes', hiv: 'no' },
    });
    expect(third.profile!.conditions).toEqual({ hepatitis_or_blood_borne: 'yes', hiv: 'no' });
    expect(await medicalHistoryVersions(m.db, m.id)).toHaveLength(3);
  });

  it('never presents a missing answer as "no allergies"', async () => {
    const m = await setup();
    expect((await m.record()).allergyStatus).toBe('not_recorded');
    const asked = await m.save(null, { noKnownAllergies: true });
    expect(asked.allergyStatus).toBe('none_known');

    const added = await m.add({ substance: 'Latex', severity: 'mild' });
    expect(added.allergyStatus).toBe('recorded');
    await expect(m.save(added.profile!.id, { noKnownAllergies: true })).rejects.toMatchObject({
      code: 'allergies_recorded',
    });

    // Once withdrawn, the answer given before it was recorded does not come back.
    const ended = await m.end(added.allergies[0]!.id, 1, 'entered_in_error');
    expect(ended.allergyStatus).toBe('not_recorded');
    expect(ended.allergies).toMatchObject([
      { substance: 'Latex', ended: { reason: 'entered_in_error' } },
    ]);
    const askedAgain = await m.save(ended.profile!.id, { noKnownAllergies: true });
    expect(askedAgain.allergyStatus).toBe('none_known');
  });

  it('orders allergies by danger and refuses duplicates and second withdrawals', async () => {
    const m = await setup();
    await m.add({ substance: 'Nickel', severity: 'mild' });
    await m.add({ substance: 'Iode', severity: 'unknown' });
    const { allergies } = await m.add({ substance: 'Pénicilline', severity: 'anaphylaxis' });
    expect(allergies.map((a) => a.substance)).toEqual(['Pénicilline', 'Iode', 'Nickel']);
    await expect(m.add({ substance: 'PENICILLINE', severity: 'mild' })).rejects.toMatchObject({
      code: 'allergy_exists',
    });
    const [penicillin] = allergies;
    const after = await m.end(penicillin!.id, 1, 'ruled_out');
    expect(after.allergies.map((a) => a.substance)).toEqual(['Iode', 'Nickel', 'Pénicilline']);
    for (const version of [1, 2]) {
      await expect(m.end(penicillin!.id, version, 'ruled_out')).rejects.toMatchObject({
        code: 'stale_version',
      });
    }
    // It can be recorded again after being ruled out.
    await m.add({ substance: 'Pénicilline', severity: 'mild' });
  });

  it('refuses unknown patients and allergies, writing nothing', async () => {
    const m = await setup();
    const other = '01900000-0000-7000-8000-00000000ffff';
    await expect(getMedicalRecord(m.db, other)).rejects.toMatchObject({
      code: 'patient_not_found',
    });
    await expect(m.save(null, { smoking: 'never' }, other)).rejects.toMatchObject({
      code: 'patient_not_found',
    });
    await expect(m.end(other, 1, 'ruled_out')).rejects.toMatchObject({
      code: 'allergy_not_found',
    });
    expect(await m.db.selectFrom('sync_outbox').selectAll().execute()).toHaveLength(1);
  });

  it('validates the input: known questions only, something answered, bounded text', () => {
    const profile = (input: object) =>
      MedicalProfileInputSchema.safeParse({ ...EMPTY, ...input }).success;
    expect(profile({})).toBe(false);
    expect(profile({ medications: '   ' })).toBe(false);
    expect(profile({ conditions: { diabetes: 'maybe' } })).toBe(false);
    expect(profile({ conditions: { unknown_code: 'yes' } })).toBe(false);
    expect(profile({ medications: 'x'.repeat(2001) })).toBe(false);
    expect(profile({ conditions: { diabetes: 'no' } })).toBe(true);
    const allergy = (input: object) => AllergyInputSchema.safeParse(input).success;
    expect(allergy({ substance: '', severity: 'mild' })).toBe(false);
    expect(allergy({ substance: 'Latex', severity: '' })).toBe(false);
    expect(allergy({ substance: 'Latex', severity: 'unknown' })).toBe(true);
  });
});
