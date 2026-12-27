import type { TFunction } from 'i18next';
import { BridgeError } from './bridge';

const KNOWN = new Set([
  'invalid_credentials',
  'locked',
  'password_policy',
  'username_taken',
  'invalid_username',
  'user_not_found',
  'last_administrator',
  'cannot_change_own_admin_role',
  'cannot_disable_self',
  'role_option_not_allowed',
  'no_roles',
  'confirmation_mismatch',
  'nothing_to_confirm',
  'invalid_code',
  'not_an_administrator',
  'not_configured',
  'recovery_not_acknowledged',
  'forbidden',
  'reauth_required',
  'session_locked',
  'not_authenticated',
  'invalid_input',
  'use_change_password',
  'setup_complete',
  'setup_required',
  'recovery_not_configured',
  'clinic_not_configured',
  'no_destination',
  'destination_invalid',
  'destination_inside_data_dir',
  'destination_not_writable',
  'destination_duplicate',
  'destination_unavailable',
  'destination_full',
  'busy',
  'not_found',
  'snapshot_failed',
  'integrity_failed',
  'verification_failed',
  'documents_missing',
  'backup_failed',
  'blocked',
  'interrupted',
  'damaged',
  'missing',
  'not_a_backup',
  'unsupported_format',
  'corrupt_header',
  'invalid_content',
  'backup_too_new',
  'recovery_code_required',
  'audit_anchor_mismatch',
  'migration_failed',
  'restore_in_progress',
  'os_protection_unavailable',
  'restore_failed',
  'file_not_found',
  'restart_required',
  'recovery_mode',
  'first_run_pending',
  'restart_not_required',
  'patient_not_found',
  'stale_version',
  'file_number_taken',
  'file_number_required',
  'series_exhausted',
  'allergies_recorded',
  'allergy_exists',
  'allergy_not_found',
  'appointment_not_found',
  'appointment_changed',
  'appointment_in_past',
  'appointment_not_editable',
  'appointment_type_unavailable',
  'appointment_type_not_found',
  'appointment_type_exists',
  'practitioner_unavailable',
  'status_not_allowed',
  'status_too_early',
  'document_unreadable',
  'document_type',
  'document_too_large',
  'document_exists',
  'document_not_found',
  'document_withdrawn',
  'document_missing',
  'document_damaged',
  'storage_full',
  'closure_not_found',
  'waiting_entry_not_found',
  'waiting_entry_closed',
  'already_waiting',
]);

/** Translated message for an error code returned inside a successful result (backup runs). */
export function codeMessage(t: TFunction, code: string | null): string {
  return code && KNOWN.has(code) ? t(`errors.codes.${code}`) : t('errors.generic');
}

/**
 * A translated, user-facing message for a failed call. Codes only ever come from the main
 * process; unknown codes fall back to a generic message.
 */
export function errorMessage(t: TFunction, error: unknown): string {
  if (!(error instanceof BridgeError) || !KNOWN.has(error.code)) return t('errors.generic');
  if (error.code === 'password_policy' && error.issues.length > 0) {
    return error.issues.map((issue) => t(`password.issues.${issue}`)).join(' ');
  }
  return t(`errors.codes.${error.code}`);
}
