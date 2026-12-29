/**
 * Patient register contract: the schemas validate the form in the renderer and every call again
 * in the main process; views are what the renderer receives.
 */
import { clinicDateKey } from '@dcm/i18n';
import { toAsciiDigits } from '@dcm/shared';
import { z } from 'zod';

/** Control characters and bidi overrides, which could disguise what a field contains. */
const UNSAFE_CHARS = /(?![\n\t])\p{Cc}|[\u202a-\u202e\u2066-\u2069]/gu;

export const clean = (text: string) => text.normalize('NFC').replace(UNSAFE_CHARS, '');
export const oneLine = (text: string) => clean(text).replace(/\s+/g, ' ').trim();
const digitsAscii = (text: string) => toAsciiDigits(oneLine(text));

/** Raw input is bounded before any processing; empty text means "not given". */
export function field(schema: z.ZodString, normalize: (text: string) => string = oneLine) {
  return z
    .string()
    .max(4000)
    .transform((v) => normalize(v) || null)
    .pipe(schema.nullable())
    .nullish()
    .transform((v) => v ?? null);
}

const PHONE = z
  .string()
  .max(30)
  .regex(/^\+?[0-9()\s.-]*$/)
  .refine((v) => v.replace(/\D/g, '').length >= 8, { message: 'phone_too_short' });

export const PATIENT_SEX = ['female', 'male'] as const;
export const NATIONAL_ID_TYPES = ['cin', 'passport'] as const;
export const CNAM_REGIMES = ['public', 'private', 'reimbursement'] as const;

export const choice = <const T extends readonly [string, ...string[]]>(values: T) =>
  z
    .union([z.literal(''), z.enum(values)])
    .nullish()
    .transform((v) => (v ? (v as T[number]) : null));

export const PatientInputSchema = z
  .object({
    /** Empty on registration: the next number is allocated. Otherwise the existing paper number. */
    fileNumber: field(
      z
        .string()
        .max(20)
        .regex(/^[A-Z0-9]+(?:[-/][A-Z0-9]+)*$/),
      (v) => digitsAscii(v).toUpperCase(),
    ),
    lastName: field(z.string().max(80)),
    firstName: field(z.string().max(80)),
    lastNameAr: field(z.string().max(80)),
    firstNameAr: field(z.string().max(80)),
    sex: choice(PATIENT_SEX),
    birthDate: field(z.iso.date() as unknown as z.ZodString, digitsAscii),
    phonePrimary: field(PHONE, digitsAscii),
    phoneSecondary: field(PHONE, digitsAscii),
    email: field(z.email().max(120) as unknown as z.ZodString),
    address: field(z.string().max(250)),
    city: field(z.string().max(80)),
    nationalIdType: choice(NATIONAL_ID_TYPES),
    nationalId: field(
      z
        .string()
        .max(20)
        .regex(/^[A-Z0-9]+$/),
      (v) => digitsAscii(v).replace(/ /g, '').toUpperCase(),
    ),
    cnamRegime: choice(CNAM_REGIMES),
    cnamNumber: field(z.string().max(30), digitsAscii),
    mutualName: field(z.string().max(80)),
    guardianName: field(z.string().max(160)),
    guardianPhone: field(PHONE, digitsAscii),
    notesAdmin: field(z.string().max(1000), (v) => clean(v).trim()),
  })
  .strict()
  .superRefine((p, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    const latin = Boolean(p.lastName && p.firstName);
    const arabic = Boolean(p.lastNameAr && p.firstNameAr);
    if (!latin && !arabic) {
      // Point at the half of the name that is missing, in the script that was started.
      const started = p.lastName || p.firstName || !(p.lastNameAr || p.firstNameAr);
      if (started) issue(p.lastName ? 'firstName' : 'lastName', 'patient_name_required');
      else issue(p.lastNameAr ? 'firstNameAr' : 'lastNameAr', 'patient_name_required');
    }
    if (p.birthDate) {
      if (p.birthDate > clinicDateKey(Date.now())) issue('birthDate', 'birth_date_future');
      else if (p.birthDate < '1900-01-01') issue('birthDate', 'birth_date_too_old');
    }
    if (p.nationalId && !p.nationalIdType) issue('nationalIdType', 'national_id_type_required');
    if (!p.nationalId && p.nationalIdType) issue('nationalId', 'national_id_required');
    if (p.nationalIdType === 'cin' && p.nationalId && !/^\d{8}$/.test(p.nationalId)) {
      issue('nationalId', 'cin_format');
    }
  });
export type PatientInput = z.input<typeof PatientInputSchema>;
export type PatientData = z.output<typeof PatientInputSchema>;

export const PATIENT_PAGE_SIZE = 50;
export const PatientSearchQuerySchema = z
  .object({
    text: z.string().max(100),
    offset: z.number().int().min(0).max(100_000).optional(),
  })
  .strict();
export type PatientSearchQuery = z.infer<typeof PatientSearchQuerySchema>;

export const VersionInput = z.number().int().positive();
/** The user was shown the possible duplicates and confirmed that this is another person. */
export const PatientCreateOptionsSchema = z.object({ confirmedNew: z.boolean() }).strict();

export interface PatientNames {
  lastName: string | null;
  firstName: string | null;
  lastNameAr: string | null;
  firstNameAr: string | null;
}

export interface PatientSummary extends PatientNames {
  id: string;
  fileNumber: string;
  birthDate: string | null;
  phonePrimary: string | null;
}

/** The administrative content of one file. */
export interface PatientFields extends Omit<PatientData, 'fileNumber'> {
  id: string;
  fileNumber: string;
  /** Version the next edit is based on. */
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** A duplicate merged into another file (T3.10): its details are kept as they were. */
export interface MergedFile extends PatientFields {
  mergedAt: string;
  mergedBy: string | null;
}

export interface PatientView extends PatientFields {
  mergedFiles: MergedFile[];
}

/** A file and the version of it that the user was shown. */
const FileVersionInput = z.object({ id: z.uuid(), version: VersionInput }).strict();
export const MergeInputSchema = z
  .object({ kept: FileVersionInput, duplicate: FileVersionInput })
  .strict()
  .refine((m) => m.kept.id !== m.duplicate.id);
export type MergeInput = z.infer<typeof MergeInputSchema>;

export interface PatientSearchResult {
  patients: PatientSummary[];
  hasMore: boolean;
}

export type DuplicateReason = 'national_id' | 'name_birth_date' | 'name' | 'phone';
export interface PossibleDuplicate extends PatientSummary {
  reasons: DuplicateReason[];
}

export type PatientCreateResult =
  | { status: 'created'; patient: PatientView }
  /** Nothing was saved: the user decides whether this is one of these patients. */
  | { status: 'possible_duplicates'; duplicates: PossibleDuplicate[] };
