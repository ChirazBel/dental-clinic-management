/**
 * Treatment plans (T4.5, FR-DEN-6): what is proposed to a patient, phase by phase, with the fee of
 * each procedure. The other options of a plan are plans of the same `optionGroup`. The schema
 * validates the form in the renderer and every call again in the main process.
 */
import { add, isValidFdi, type FdiCode, type Millimes, ZERO } from '@dcm/shared';
import { z } from 'zod';
import { SURFACES, surfacesOf, type Surface } from './chart';
import { field } from './patients';
import { FeeInput, type ProcedureData } from './procedures';

export const MAX_PHASES = 9;
export const MAX_ITEMS = 100;

/**
 * draft: can be changed. accepted: by the patient, fixed from then on. declined: refused, or
 * another option was accepted. completed and stopped: an accepted plan that is over. Codes are
 * stored: never rename or reuse one.
 */
export const PLAN_STATUSES = ['draft', 'accepted', 'declined', 'completed', 'stopped'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];
export const PlanStatusInput = z.enum(PLAN_STATUSES);

/** A mistaken click can be undone, except acceptance: another option is written instead. */
const NEXT: Record<PlanStatus, readonly PlanStatus[]> = {
  draft: ['accepted', 'declined'],
  accepted: ['completed', 'stopped'],
  declined: ['draft'],
  completed: ['accepted'],
  stopped: ['accepted'],
};
export const nextStatuses = (status: PlanStatus): readonly PlanStatus[] => NEXT[status];

export const PlanItemInputSchema = z
  .object({
    /** The item being kept or changed; null for a new one. */
    id: z.uuid().nullable(),
    procedureId: z.uuid(),
    phase: z.number().int().min(1).max(MAX_PHASES),
    tooth: z
      .number()
      .refine(isValidFdi, { message: 'invalid_tooth' })
      .transform((v): FdiCode => v as FdiCode)
      .nullable(),
    surfaces: z.array(z.enum(SURFACES)).max(5),
    /** Null while the fee is not decided: such a plan cannot be accepted. */
    feeMillimes: FeeInput,
  })
  .strict()
  .superRefine(({ tooth, surfaces }, ctx) => {
    const possible = tooth === null || !isValidFdi(tooth) ? [] : surfacesOf(tooth);
    if (surfaces.some((s) => !possible.includes(s)) || new Set(surfaces).size !== surfaces.length) {
      ctx.addIssue({ code: 'custom', path: ['surfaces'], message: 'invalid_surface' });
    }
  });
export type PlanItemInput = z.input<typeof PlanItemInputSchema>;
export type PlanItemData = z.output<typeof PlanItemInputSchema>;

export const PlanInputSchema = z
  .object({
    title: field(z.string().max(100)).refine((v) => v !== null, { message: 'field_required' }),
    /** In the order they are shown within a phase. */
    items: z.array(PlanItemInputSchema).max(MAX_ITEMS),
  })
  .strict()
  .refine(
    ({ items }) => {
      const ids = items.flatMap((i) => i.id ?? []);
      return new Set(ids).size === ids.length;
    },
    { message: 'duplicate', path: ['items'] },
  )
  .transform(({ title, items }) => ({ title: title!, items }));
export type PlanInput = z.input<typeof PlanInputSchema>;
export type PlanData = z.output<typeof PlanInputSchema>;

/** Names are those of the procedure when it was added: renaming it changes no plan. */
export interface PlanItemView extends Pick<ProcedureData, 'nameFr' | 'nameAr' | 'nameEn'> {
  id: string;
  procedureId: string;
  phase: number;
  tooth: FdiCode | null;
  surfaces: Surface[];
  feeMillimes: Millimes | null;
}

export interface PlanView {
  id: string;
  title: string;
  status: PlanStatus;
  /** The same for a plan and its other options. */
  optionGroup: string;
  /** By phase, then in the order of the plan. */
  items: PlanItemView[];
  createdAt: string;
  createdBy: string | null;
  /** The last change of status; null for a plan that never left the draft. */
  statusChanged: { at: string; by: string | null } | null;
  /** Kept when the plan is completed or stopped. */
  accepted: { at: string; totalMillimes: Millimes } | null;
  /** Version the next change is based on. */
  version: number;
}

/** The sum of the fees that are decided, and how many are not. */
export function estimate(items: readonly Pick<PlanItemView, 'feeMillimes'>[]): {
  total: Millimes;
  undecided: number;
} {
  const fees = items.flatMap((i) => i.feeMillimes ?? []);
  return { total: add(ZERO, ...fees), undecided: items.length - fees.length };
}

/** The phases that have something to do, in order. */
export function byPhase<T extends { phase: number }>(
  items: readonly T[],
): { phase: number; items: T[] }[] {
  const phases = [...new Set(items.map((i) => i.phase))].sort((a, b) => a - b);
  return phases.map((phase) => ({ phase, items: items.filter((i) => i.phase === phase) }));
}

/** A plan with nothing to do, or with a fee left open, says nothing that can be accepted. */
export const canBeAccepted = (items: readonly Pick<PlanItemView, 'feeMillimes'>[]): boolean =>
  items.length > 0 && estimate(items).undecided === 0;
