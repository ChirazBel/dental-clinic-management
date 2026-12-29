/**
 * Medical history and allergies contract (T3.4). The schemas validate the forms in the renderer
 * and every call again in the main process; views are what the renderer receives.
 */
import { z } from 'zod';
import { choice, clean, field } from './patients';

/**
 * Every condition an answer can be stored for, in the order of the questionnaire
 * (OPEN_QUESTIONS Q-B14). Codes are stored: never rename, reuse or remove one.
 */
export const MEDICAL_CONDITIONS = [
  'hypertension',
  'heart_disease',
  'heart_valve',
  'pacemaker',
  'anticoagulant',
  'bleeding_disorder',
  'diabetes',
  'respiratory',
  'epilepsy',
  'thyroid',
  'liver',
  'kidney',
  'bone_treatment',
  'cancer_treatment',
  'immunosuppression',
  'blood_borne_infection',
  'hepatitis_or_blood_borne',
  'hiv',
  'anaesthesia_problem',
] as const;
export type MedicalCondition = (typeof MEDICAL_CONDITIONS)[number];

/**
 * No longer asked. `blood_borne_infection` covered hepatitis and HIV in one question; an answer to
 * it does not say which, so it is kept as given and never turned into an answer to the new ones.
 */
const RETIRED_CONDITIONS: ReadonlySet<MedicalCondition> = new Set(['blood_borne_infection']);

/** The questions to show for these answers: the current ones, and a retired one if it has an answer. */
export const conditionsToShow = (answers: ConditionAnswers): MedicalCondition[] =>
  MEDICAL_CONDITIONS.filter((c) => !RETIRED_CONDITIONS.has(c) || answers[c] !== undefined);

export const PREGNANCY = ['no', 'pregnant', 'possible', 'breastfeeding'] as const;
export const SMOKING = ['never', 'former', 'current'] as const;

/** Answers given. A question that was not asked is absent, which is not the same as "no". */
export const ConditionAnswersSchema = z.partialRecord(
  z.enum(MEDICAL_CONDITIONS),
  z.enum(['yes', 'no']),
);
export type ConditionAnswers = z.infer<typeof ConditionAnswersSchema>;

const longText = field(z.string().max(2000), (v) => clean(v).trim());

export const MedicalProfileInputSchema = z
  .object({
    conditions: ConditionAnswersSchema,
    conditionDetails: longText,
    medications: longText,
    pregnancy: choice(PREGNANCY),
    smoking: choice(SMOKING),
    otherNotes: longText,
    /** The patient was asked and knows of no allergy. */
    noKnownAllergies: z.boolean(),
  })
  .strict()
  .refine(
    ({ conditions, noKnownAllergies, ...rest }) =>
      noKnownAllergies || Object.keys(conditions).length > 0 || Object.values(rest).some(Boolean),
    { message: 'medical_profile_empty' },
  );
export type MedicalProfileInput = z.input<typeof MedicalProfileInputSchema>;
export type MedicalProfileData = z.output<typeof MedicalProfileInputSchema>;

/** From the most to the least dangerous: the order in which allergies are shown. */
export const ALLERGY_SEVERITIES = ['anaphylaxis', 'severe', 'unknown', 'moderate', 'mild'] as const;
export type AllergySeverity = (typeof ALLERGY_SEVERITIES)[number];
export const ALLERGY_END_REASONS = ['entered_in_error', 'ruled_out'] as const;
export const AllergyEndReason = z.enum(ALLERGY_END_REASONS);
export type AllergyEndReason = z.infer<typeof AllergyEndReason>;

export const AllergyInputSchema = z
  .object({
    substance: field(z.string().max(120)),
    reaction: field(z.string().max(250)),
    severity: choice(ALLERGY_SEVERITIES),
  })
  .strict()
  .superRefine((a, ctx) => {
    for (const name of ['substance', 'severity'] as const) {
      if (!a[name]) ctx.addIssue({ code: 'custom', path: [name], message: 'field_required' });
    }
  });
export type AllergyInput = z.input<typeof AllergyInputSchema>;
export type AllergyData = z.output<typeof AllergyInputSchema>;

export interface MedicalProfileView extends MedicalProfileData {
  id: string;
  recordedAt: string;
  /** Display name of the user who saved this version, if known. */
  recordedBy: string | null;
}

export interface AllergyView {
  id: string;
  substance: string;
  reaction: string | null;
  severity: AllergySeverity;
  recordedAt: string;
  recordedBy: string | null;
  /** Set when the allergy no longer applies; it stays visible in the record. */
  ended: { at: string; by: string | null; reason: AllergyEndReason } | null;
  version: number;
}

/**
 * - `recorded`: at least one current allergy.
 * - `none_known`: the patient was asked, after the last change to their allergies, and knows none.
 * - `not_recorded`: nobody has recorded an answer. Never to be shown as "no allergies".
 */
export type AllergyStatus = 'recorded' | 'none_known' | 'not_recorded';

export interface MedicalRecordView {
  allergyStatus: AllergyStatus;
  /** Current allergies first, from the most to the least dangerous; then the ended ones. */
  allergies: AllergyView[];
  /** Latest version of the medical history; null when none was recorded. */
  profile: MedicalProfileView | null;
  /**
   * Answers from merged files that nobody has gone through with the patient since the merge (T3.10).
   * Saving the questionnaire again clears them.
   */
  toReview: MedicalProfileView[];
}
