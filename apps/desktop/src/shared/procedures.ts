/**
 * Procedures the clinic performs (T4.2, FR-DEN-4): names, category, the clinic's own code, the
 * usual fee and the CNAM code. The clinic fills the list; nothing is proposed, because fees and
 * codes are the dentist's to decide (Q-B5, Q-B6). The schema validates the form in the renderer
 * and every call again in the main process.
 */
import type { Language } from '@dcm/i18n';
import { dinars, type Millimes, millimes } from '@dcm/shared';
import { z } from 'zod';
import { field } from './patients';

/** In the order they are listed. Codes are stored: never rename or reuse one. */
export const PROCEDURE_CATEGORIES = [
  'consultation',
  'imaging',
  'prevention',
  'restorative',
  'endodontics',
  'periodontics',
  'surgery',
  'prosthetics',
  'orthodontics',
  'other',
] as const;
export type ProcedureCategory = (typeof PROCEDURE_CATEGORIES)[number];

/** Well above any single procedure: a larger amount is a typing mistake. */
export const MAX_FEE = dinars(100_000);

/** Whole millimes, or null for no fee. */
export const FeeInput = z
  .number()
  .int()
  .min(0)
  .max(MAX_FEE)
  .nullable()
  .transform((v): Millimes | null => (v === null ? null : millimes(v)));

const NAME = z.string().max(120);
const CODE = z.string().max(20);

export const ProcedureInputSchema = z
  .object({
    nameFr: field(NAME),
    nameAr: field(NAME),
    nameEn: field(NAME),
    category: z.enum(PROCEDURE_CATEGORIES),
    /** The clinic's own short code. */
    code: field(CODE),
    /** Null: no usual fee, which is not the same as free. */
    feeMillimes: FeeInput,
    cnamCode: field(CODE),
  })
  .strict()
  .refine((p) => p.nameFr ?? p.nameAr, { message: 'procedure_name_required', path: ['nameFr'] });
export type ProcedureInput = z.input<typeof ProcedureInputSchema>;
export type ProcedureData = z.output<typeof ProcedureInputSchema>;

export interface ProcedureView extends ProcedureData {
  id: string;
  /** Version the next change is based on. */
  version: number;
}

/** The name in the language of the interface, or else in the one the clinic gave. */
export function procedureName(
  { nameFr, nameAr, nameEn }: Pick<ProcedureData, 'nameFr' | 'nameAr' | 'nameEn'>,
  language: Language,
): string {
  const own = { fr: nameFr, ar: nameAr, en: nameEn }[language];
  return own ?? nameFr ?? nameAr ?? '';
}
