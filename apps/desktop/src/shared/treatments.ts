/**
 * Treatments done (T4.7): which procedure was performed, on which tooth, when and by whom, for
 * which fee. Append-only: a mistake is withdrawn with a reason and recorded again.
 */
import { clinicDateKey } from '@dcm/i18n';
import type { FdiCode, Millimes } from '@dcm/shared';
import { z } from 'zod';
import { checkSurfaces, SurfacesInput, ToothInput, type Surface } from './chart';
import { oneLine } from './patients';
import { FeeInput, type ProcedureData } from './procedures';

/** A day in Tunis, today or earlier. */
export const PastDayInput = z.iso
  .date()
  .refine((day) => day >= '1900-01-01', { message: 'invalid' })
  .refine((day) => day <= clinicDateKey(new Date()), { message: 'document_date_future' });

export const TreatmentInputSchema = z
  .object({
    procedureId: z.uuid(),
    /** The item of an accepted plan that this carries out, if any. */
    planItemId: z.uuid().nullable(),
    tooth: ToothInput,
    surfaces: SurfacesInput,
    /** Null while the fee is not decided. */
    feeMillimes: FeeInput,
    /** Day in Tunis. The visit of that day is linked by the main process. */
    performedOn: PastDayInput,
    /** A dentist. */
    performedBy: z.uuid(),
  })
  .strict()
  .superRefine(checkSurfaces);
export type TreatmentInput = z.input<typeof TreatmentInputSchema>;
export type TreatmentData = z.output<typeof TreatmentInputSchema>;

export const REASON_MAX_LENGTH = 200;
export const WithdrawalReasonInput = z
  .string()
  .max(REASON_MAX_LENGTH * 2)
  .transform(oneLine)
  .pipe(z.string().min(1).max(REASON_MAX_LENGTH));

/** Names are those of the procedure on the day it was recorded. */
export interface TreatmentView extends Pick<ProcedureData, 'nameFr' | 'nameAr' | 'nameEn'> {
  id: string;
  tooth: FdiCode | null;
  surfaces: Surface[];
  feeMillimes: Millimes | null;
  performedOn: string;
  performedBy: string | null;
  /** Start of the visit of that day. */
  visitAt: string | null;
  /** Title of the plan it was part of. */
  planTitle: string | null;
  recordedAt: string;
  recordedBy: string | null;
  withdrawn: { at: string; by: string | null; reason: string } | null;
}
