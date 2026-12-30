/**
 * Clinical notes contract (T4.4). A saved note is never changed: what has to be added or corrected
 * is written beside it, under the name of the person who writes it.
 */
import { z } from 'zod';
import { clean } from './patients';

export const NOTE_MAX_LENGTH = 5000;

/** Bounded before any processing: one unusual character may take more than one unit. */
const NoteBody = z
  .string()
  .max(NOTE_MAX_LENGTH * 2)
  .transform((text) => clean(text).trim())
  .pipe(z.string().min(1).max(NOTE_MAX_LENGTH));

export const NoteInputSchema = z
  .object({
    body: NoteBody,
    /** The visit the note is about, if any. */
    appointmentId: z.uuid().nullable(),
  })
  .strict();
export type NoteInput = z.input<typeof NoteInputSchema>;
export type NoteData = z.output<typeof NoteInputSchema>;

/**
 * - `addition`: something to add. `correction`: something in the note is wrong.
 * - `withdrawal`: the note should not be there (wrong patient, written twice). Final.
 * Codes are stored: never rename or reuse one.
 */
export const AMENDMENT_KINDS = ['addition', 'correction', 'withdrawal'] as const;
export type AmendmentKind = (typeof AMENDMENT_KINDS)[number];

/** The text is always required: for a withdrawal it says why. */
export const AmendmentInputSchema = z
  .object({ kind: z.enum(AMENDMENT_KINDS), body: NoteBody })
  .strict();
export type AmendmentInput = z.input<typeof AmendmentInputSchema>;
export type AmendmentData = z.output<typeof AmendmentInputSchema>;

export interface NoteEntry {
  id: string;
  body: string;
  writtenAt: string;
  /** Display name of the user who wrote it, if known. */
  writtenBy: string | null;
}

export interface NoteView extends NoteEntry {
  /** Start of the visit the note is about. */
  visitAt: string | null;
  /** In the order they were written. */
  amendments: (NoteEntry & { kind: AmendmentKind })[];
  withdrawn: boolean;
}
