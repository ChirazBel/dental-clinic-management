/**
 * Clinical examinations (T4.6): why the patient comes and what the dentist observes. Append-only: a
 * correction is a new version beside the earlier ones, and a withdrawal says why. What is found on
 * a tooth belongs in the dental chart.
 */
import { z } from 'zod';
import { choice, clean, field } from './patients';
import { PastDayInput } from './treatments';

export const EXAM_TEXT_MAX_LENGTH = 2000;

/** In the order of the examination. Provisional: OPEN_QUESTIONS Q-B22. */
export const EXAM_TEXTS = [
  'complaint',
  'extraoral',
  'softTissues',
  'periodontal',
  'occlusion',
  'conclusion',
] as const;
export type ExamText = (typeof EXAM_TEXTS)[number];

/** Codes are stored: never rename or reuse one. */
export const HYGIENE_LEVELS = ['good', 'fair', 'poor'] as const;
export type Hygiene = (typeof HYGIENE_LEVELS)[number];

const Text = field(z.string().max(EXAM_TEXT_MAX_LENGTH), (text) => clean(text).trim());

export const ExamInputSchema = z
  .object({
    complaint: Text,
    extraoral: Text,
    softTissues: Text,
    periodontal: Text,
    occlusion: Text,
    conclusion: Text,
    hygiene: choice(HYGIENE_LEVELS),
    /** Day in Tunis. The visit of that day is linked by the main process. */
    examinedOn: PastDayInput,
    /** A dentist. */
    examinedBy: z.uuid(),
  })
  .strict()
  .refine((exam) => exam.hygiene !== null || EXAM_TEXTS.some((name) => exam[name] !== null), {
    message: 'exam_empty',
  });
export type ExamInput = z.input<typeof ExamInputSchema>;
export type ExamData = z.output<typeof ExamInputSchema>;

export interface ExamVersion extends Record<ExamText, string | null> {
  id: string;
  hygiene: Hygiene | null;
  examinedOn: string;
  examinedBy: { id: string; displayName: string | null };
  /** Start of the visit of that day. */
  visitAt: string | null;
  recordedAt: string;
  recordedBy: string | null;
}

export interface ExamView {
  /** Of the first version. */
  id: string;
  current: ExamVersion;
  /** What was written before the corrections, the first version first. */
  earlier: ExamVersion[];
  withdrawn: { at: string; by: string | null; reason: string } | null;
}
