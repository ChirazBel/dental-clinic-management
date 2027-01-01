/**
 * Drafts (T4.9): what a user is typing in a clinical form, kept so that it is not lost when the
 * session locks. A draft is not part of the patient's record: only its author gets it back.
 */
import { z } from 'zod';
import { EXAM_TEXT_MAX_LENGTH, HYGIENE_LEVELS } from './exams';
import { AMENDMENT_KINDS, NOTE_MAX_LENGTH } from './notes';

/** As typed, so neither trimmed nor complete. Twice what can be saved: see `NoteBody`. */
const typed = (max: number) => z.string().max(max * 2);
const ExamText = typed(EXAM_TEXT_MAX_LENGTH);

const note = { body: typed(NOTE_MAX_LENGTH) };
const exam = {
  complaint: ExamText,
  extraoral: ExamText,
  softTissues: ExamText,
  periodontal: ExamText,
  occlusion: ExamText,
  conclusion: ExamText,
  hygiene: z.enum(['', ...HYGIENE_LEVELS]),
  examinedOn: z.string().max(10),
  /** Empty until a dentist is chosen. */
  examinedBy: z.uuid().or(z.literal('')),
};

/** `targetId`: the patient for a new record, otherwise the record that is amended or corrected. */
export const DraftInputSchema = z.discriminatedUnion('form', [
  z.strictObject({
    form: z.literal('note'),
    targetId: z.uuid(),
    ...note,
    /** Empty: no visit. Null: not chosen yet. */
    appointmentId: z.uuid().or(z.literal('')).nullable(),
  }),
  z.strictObject({
    form: z.literal('amendment'),
    targetId: z.uuid(),
    ...note,
    kind: z.enum(AMENDMENT_KINDS),
  }),
  z.strictObject({ form: z.literal('exam'), targetId: z.uuid(), ...exam }),
  z.strictObject({
    form: z.literal('correction'),
    targetId: z.uuid(),
    /** The version being corrected. */
    baseId: z.uuid(),
    ...exam,
  }),
]);
export type DraftInput = z.infer<typeof DraftInputSchema>;
export type DraftForm = DraftInput['form'];

export const DraftTargetSchema = z.strictObject({
  form: z.enum(['note', 'amendment', 'exam', 'correction']),
  targetId: z.uuid(),
});
export type DraftTarget = z.infer<typeof DraftTargetSchema>;

export type DraftOf<F extends DraftForm> = Extract<DraftInput, { form: F }> & { savedAt: string };
export type DraftView = { [F in DraftForm]: DraftOf<F> }[DraftForm];
