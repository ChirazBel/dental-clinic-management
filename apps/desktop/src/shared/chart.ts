/**
 * Dental chart contract (T4.1, T4.3): what can be recorded on a tooth, and which findings exclude
 * each other. Used by the form in the renderer and again by the main process.
 */
import { clinicDateKey } from '@dcm/i18n';
import { describeTooth, isValidFdi, type FdiCode } from '@dcm/shared';
import { z } from 'zod';

/**
 * Mesial, occlusal, incisal, distal, vestibular (buccal), lingual or palatal: the order in which
 * they are written. Codes are stored: never rename or reuse one.
 */
export const SURFACES = ['M', 'O', 'I', 'D', 'B', 'L'] as const;
export type Surface = (typeof SURFACES)[number];

/** The five faces of a tooth: front teeth have an incisal edge instead of an occlusal face. */
export function surfacesOf(tooth: FdiCode): Surface[] {
  const { position } = describeTooth(tooth);
  return SURFACES.filter((s) => s !== (position <= 3 ? 'O' : 'I'));
}

/** A tooth and its faces, where a procedure may also concern no tooth (plans, treatments done). */
export const ToothInput = z
  .number()
  .refine(isValidFdi, { message: 'invalid_tooth' })
  .transform((v): FdiCode => v as FdiCode)
  .nullable();
export const SurfacesInput = z.array(z.enum(SURFACES)).max(5);
export function checkSurfaces(
  { tooth, surfaces }: { tooth: number | null; surfaces: readonly Surface[] },
  ctx: z.core.$RefinementCtx,
): void {
  const possible = tooth === null || !isValidFdi(tooth) ? [] : surfacesOf(tooth);
  if (surfaces.some((s) => !possible.includes(s)) || new Set(surfaces).size !== surfaces.length) {
    ctx.addIssue({ code: 'custom', path: ['surfaces'], message: 'invalid_surface' });
  }
}

/**
 * Findings and whether they are recorded on faces of the tooth. The clinic confirmed the list
 * (OPEN_QUESTIONS Q-B21). Codes are stored: never rename, reuse or remove one.
 */
const CONDITIONS = {
  caries: 'required',
  restoration: 'required',
  sealant: 'required',
  fracture: 'optional',
  crown: 'none',
  root_canal: 'none',
  periapical_lesion: 'none',
  mobility_1: 'none',
  mobility_2: 'none',
  mobility_3: 'none',
  impacted: 'none',
  root_remnant: 'none',
  missing: 'none',
  implant: 'none',
  bridge_pontic: 'none',
} as const satisfies Record<string, 'required' | 'optional' | 'none'>;
export type ToothCondition = keyof typeof CONDITIONS;
export const TOOTH_CONDITIONS = Object.keys(CONDITIONS) as [ToothCondition, ...ToothCondition[]];

export const surfaceRule = (condition: ToothCondition): 'required' | 'optional' | 'none' =>
  CONDITIONS[condition];

/** The natural tooth is no longer there. */
const ABSENT: ReadonlySet<ToothCondition> = new Set(['missing', 'implant', 'bridge_pontic']);
const isMobility = (c: ToothCondition) => c.startsWith('mobility_');

export interface Finding {
  condition: ToothCondition;
  surfaces: readonly Surface[];
}

/**
 * Whether two findings cannot both be true of one tooth today, or say the same thing twice. The
 * earlier one must then be closed when the new one is recorded.
 */
export function excludeEachOther(a: Finding, b: Finding): boolean {
  if (a.condition === b.condition) {
    return (
      a.surfaces.length === 0 ||
      b.surfaces.length === 0 ||
      a.surfaces.some((s) => b.surfaces.includes(s))
    );
  }
  if (isMobility(a.condition) && isMobility(b.condition)) return true;
  if (!ABSENT.has(a.condition) && !ABSENT.has(b.condition)) return false;
  // An implant carries a crown and can become loose; nothing else is found on an absent tooth.
  const onImplant = (x: Finding, y: Finding) =>
    x.condition === 'implant' && (y.condition === 'crown' || isMobility(y.condition));
  return !onImplant(a, b) && !onImplant(b, a);
}

/** Without a new finding: a mistake, or something that is no longer there. */
export const FINDING_END_REASONS = ['entered_in_error', 'resolved'] as const;
export const FindingEndReason = z.enum(FINDING_END_REASONS);
export type FindingEndReason = z.infer<typeof FindingEndReason>;

export const FindingInputSchema = z
  .object({
    tooth: z.number().refine(isValidFdi, { message: 'invalid_tooth' }),
    condition: z.enum(TOOTH_CONDITIONS),
    surfaces: z.array(z.enum(SURFACES)).max(5),
    /** Current findings that this one closes, as the user saw them. */
    replaces: z
      .array(z.object({ id: z.uuid(), version: z.number().int().positive() }).strict())
      .max(50),
  })
  .strict()
  .superRefine(({ tooth, condition, surfaces, replaces }, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    const rule = surfaceRule(condition);
    if (rule === 'required' && surfaces.length === 0) issue('surfaces', 'field_required');
    if (rule === 'none' && surfaces.length > 0) issue('surfaces', 'invalid_surface');
    if (new Set(surfaces).size !== surfaces.length) issue('surfaces', 'invalid_surface');
    if (isValidFdi(tooth) && surfaces.some((s) => !surfacesOf(tooth).includes(s))) {
      issue('surfaces', 'invalid_surface');
    }
    if (new Set(replaces.map((r) => r.id)).size !== replaces.length) {
      issue('replaces', 'duplicate');
    }
  });
export type FindingInput = z.input<typeof FindingInputSchema>;
export type FindingData = z.output<typeof FindingInputSchema>;

export interface FindingView extends Finding {
  id: string;
  tooth: FdiCode;
  recordedAt: string;
  /** Display name of the user who recorded it, if known. */
  recordedBy: string | null;
  /** Set when it no longer applies; it stays in the history. */
  ended: { at: string; by: string | null; reason: FindingEndReason | 'replaced' } | null;
  version: number;
}

/**
 * The findings that applied at the end of a day of the clinic (YYYY-MM-DD), or now (null). A past
 * day shows what was recorded then, mistakes included: they are part of what the clinic knew.
 */
export function findingsOn(findings: readonly FindingView[], day: string | null): FindingView[] {
  if (day === null) return findings.filter((f) => !f.ended);
  const dayOf = (at: string) => clinicDateKey(new Date(at));
  return findings.filter(
    (f) => dayOf(f.recordedAt) <= day && (!f.ended || dayOf(f.ended.at) > day),
  );
}
