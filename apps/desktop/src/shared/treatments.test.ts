/** Treatments done (T4.7). Synthetic data only. */
import { clinicDateKey } from '@dcm/i18n';
import { describe, expect, it } from 'vitest';
import { TreatmentInputSchema, WithdrawalReasonInput } from './treatments';

const ID = '01900000-0000-7000-8000-0000000000a1';
const parse = (over: object) =>
  TreatmentInputSchema.safeParse({
    procedureId: ID,
    planItemId: null,
    tooth: 16,
    surfaces: ['O'],
    feeMillimes: 62_500,
    performedOn: '2026-01-10',
    performedBy: ID,
    ...over,
  });

describe('a treatment', () => {
  it('was done today or earlier, on the calendar of the clinic', () => {
    expect(parse({}).success).toBe(true);
    expect(parse({ performedOn: clinicDateKey(new Date()) }).success).toBe(true);
    const tomorrow = clinicDateKey(new Date(Date.now() + 86_400_000));
    expect(parse({ performedOn: tomorrow }).error?.issues[0]).toMatchObject({
      message: 'document_date_future',
      path: ['performedOn'],
    });
    for (const performedOn of ['1899-12-31', '2026-02-30', '2026-1-1', '', null]) {
      expect(parse({ performedOn }).success, String(performedOn)).toBe(false);
    }
  });

  it('concerns faces that the tooth has, and has a fee in whole millimes or none', () => {
    expect(parse({ tooth: null, surfaces: [], feeMillimes: null }).success).toBe(true);
    for (const over of [
      { tooth: null },
      { tooth: 11 },
      { surfaces: ['O', 'O'] },
      { feeMillimes: 0.5 },
      { performedBy: null },
      { extra: 1 },
    ]) {
      expect(parse(over).success, JSON.stringify(over)).toBe(false);
    }
  });

  it('is withdrawn with a short reason on one line', () => {
    expect(WithdrawalReasonInput.parse(' Mauvais\ndossier ')).toBe('Mauvais dossier');
    expect(WithdrawalReasonInput.safeParse('  ').success).toBe(false);
    expect(WithdrawalReasonInput.safeParse('x'.repeat(201)).success).toBe(false);
  });
});
