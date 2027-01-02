/**
 * Patient documents contract (T3.6). The schemas validate the forms in the renderer and every call
 * again in the main process; views are what the renderer receives.
 */
import { clinicDateKey } from '@dcm/i18n';
import { z } from 'zod';
import { choice, field } from './patients';

/** Codes are stored: never rename or reuse one. */
export const DOCUMENT_CATEGORIES = [
  'xray_panoramic',
  'xray_periapical',
  'xray_bitewing',
  'xray_other',
  'photo',
  'lab',
  'referral',
  'prescription',
  'consent',
  'administrative',
  'other',
] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

/**
 * File types that can be added. The type comes from the first bytes of the file, never from its
 * name. Formats that can carry scripts (SVG, HTML) are left out on purpose.
 */
export const DOCUMENT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
export const DOCUMENT_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'pdf'];

export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

export const DocumentInputSchema = z
  .object({
    category: choice(DOCUMENT_CATEGORIES),
    title: field(z.string().max(120)),
    /** Day the picture was taken or the document was written, if known (Africa/Tunis). */
    capturedOn: field(z.iso.date() as unknown as z.ZodString),
  })
  .strict()
  .superRefine((d, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (!d.category) issue('category', 'field_required');
    if (d.capturedOn && d.capturedOn > clinicDateKey(new Date())) {
      issue('capturedOn', 'document_date_future');
    }
  });
export type DocumentInput = z.input<typeof DocumentInputSchema>;
export type DocumentData = z.output<typeof DocumentInputSchema>;

export const DOCUMENT_WITHDRAW_REASONS = [
  'wrong_patient',
  'entered_in_error',
  'duplicate',
] as const;
export const DocumentWithdrawReason = z.enum(DOCUMENT_WITHDRAW_REASONS);
export type DocumentWithdrawReason = z.infer<typeof DocumentWithdrawReason>;

/** A file chosen in the native dialog; its path stays in the main process. */
export interface ChosenDocument {
  handle: string;
  fileName: string;
  type: DocumentType;
  size: number;
}

export interface DocumentView {
  id: string;
  patientId: string;
  category: DocumentCategory;
  title: string | null;
  capturedOn: string | null;
  type: DocumentType;
  size: number;
  addedAt: string;
  addedBy: string | null;
  /** The latest correction of the description, or null: the state a new one is based on. */
  amendmentId: string | null;
  amended: { at: string; by: string | null } | null;
  /** Set when the document was withdrawn; it stays in the record. */
  withdrawn: { at: string; by: string | null; reason: DocumentWithdrawReason } | null;
}

/** What a search for lost documents in the backups did (T3.16): counts only. */
export interface DocumentRecovery {
  /** Documents whose file was checked on this computer. */
  checked: number;
  /** Those that were missing or damaged, before anything was brought back. */
  missing: number;
  recovered: number;
  /** Backup folders that could not be read (a disk that is not connected). */
  unavailableFolders: number;
  /** Damaged backup files that were passed over. */
  unreadableBackups: number;
}

export interface DocumentContent {
  type: DocumentType;
  bytes: Uint8Array;
}
