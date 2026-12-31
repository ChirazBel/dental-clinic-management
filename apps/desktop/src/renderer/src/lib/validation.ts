/**
 * Form validation with the same zod schemas the main process applies (shared/ipc.ts), and
 * translated messages (T2.12).
 *
 * zod's own messages are English and may quote the input; they are never shown. Each issue is
 * mapped to a key under `validation.*` with only numeric parameters (a length limit), so the
 * message is translated in fr/ar/en and never echoes what was typed. The main process validates
 * again regardless: this only spares a round trip and points at the field.
 */
import type { TFunction } from 'i18next';
import type { z } from 'zod';

export interface FieldMessage {
  key: string;
  values?: Record<string, number>;
}

export type FieldErrors<K extends string = string> = Partial<Record<K, FieldMessage>>;

/** The top-level field names of a schema's input. */
export type FieldOf<S extends z.ZodType> = Extract<keyof z.input<S>, string>;

/** Field-specific messages for a format check (e.g. which characters a phone number may use). */
export type FormatHints<K extends string> = Partial<Record<K, string>>;

/** Messages for the codes that shared schemas put in `refine()` checks. */
const CUSTOM_MESSAGES: Record<string, string> = {
  name_required: 'setup.nameRequired',
  patient_name_required: 'validation.patientName',
  birth_date_future: 'validation.birthDateFuture',
  birth_date_too_old: 'validation.birthDateTooOld',
  phone_too_short: 'validation.phoneTooShort',
  national_id_required: 'validation.required',
  national_id_type_required: 'validation.nationalIdType',
  procedure_name_required: 'validation.procedureName',
  field_required: 'validation.required',
  exam_empty: 'validation.examEmpty',
  medical_profile_empty: 'validation.medicalEmpty',
  cin_format: 'validation.cin',
  document_date_future: 'validation.dateFuture',
  hours_order: 'validation.hoursOrder',
  closure_range: 'validation.closureRange',
  waiting_window: 'validation.waitingWindow',
  appointment_past_midnight: 'validation.pastMidnight',
};

/** The message for one zod issue. Unknown issue kinds fall back to a generic message. */
export function issueMessage(issue: z.core.$ZodIssue, formatKey?: string): FieldMessage {
  switch (issue.code) {
    case 'too_big':
      return typeof issue.maximum === 'number' || typeof issue.maximum === 'bigint'
        ? { key: 'validation.tooLong', values: { max: Number(issue.maximum) } }
        : { key: 'validation.invalid' };
    case 'too_small':
      return Number(issue.minimum) <= 1
        ? { key: 'validation.required' }
        : { key: 'validation.tooShort', values: { min: Number(issue.minimum) } };
    case 'invalid_format':
      if (issue.format === 'email') return { key: 'validation.email' };
      if (issue.format === 'date') return { key: 'validation.date' };
      return { key: formatKey ?? 'validation.format' };
    case 'custom':
      return { key: CUSTOM_MESSAGES[issue.message] ?? 'validation.invalid' };
    default:
      return { key: 'validation.invalid' };
  }
}

/**
 * Validates `values` with `schema`. On failure, returns the first message for each top-level
 * field; issues not attached to a field are returned under `_form`.
 */
export function validateWith<S extends z.ZodType, K extends string = FieldOf<S>>(
  schema: S,
  values: unknown,
  hints: FormatHints<NoInfer<K>> = {},
): { ok: true; data: z.output<S> } | { ok: false; errors: FieldErrors<K | '_form'> } {
  const result = schema.safeParse(values);
  if (result.success) return { ok: true, data: result.data };
  const errors: FieldErrors<K | '_form'> = {};
  for (const issue of result.error.issues) {
    const field = (typeof issue.path[0] === 'string' ? issue.path[0] : '_form') as K | '_form';
    if (errors[field]) continue;
    errors[field] = issueMessage(issue, field === '_form' ? undefined : hints[field as K]);
  }
  return { ok: false, errors };
}

/** Translates a field message (null when there is none). */
export function fieldMessage(t: TFunction, message: FieldMessage | undefined): string | null {
  return message ? t(message.key, message.values ?? {}) : null;
}
