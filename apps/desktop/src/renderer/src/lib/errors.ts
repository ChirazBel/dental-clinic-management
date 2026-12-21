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
]);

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
