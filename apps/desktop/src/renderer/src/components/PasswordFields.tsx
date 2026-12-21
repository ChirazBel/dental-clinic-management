import { useTranslation } from 'react-i18next';
import { Field, Input } from './ui/input';

/** Client-side length hint only; the main process applies the full policy. */
export const PASSWORD_MIN_LENGTH = 12;

export function passwordLength(value: string): number {
  return [...value.normalize('NFC')].length;
}

/** New password + confirmation, with the policy explained up front. */
export function NewPasswordFields({
  password,
  confirm,
  onPassword,
  onConfirm,
  label,
  showMismatch,
}: {
  password: string;
  confirm: string;
  onPassword(value: string): void;
  onConfirm(value: string): void;
  label?: string;
  showMismatch: boolean;
}) {
  const { t } = useTranslation();
  const tooShort = password.length > 0 && passwordLength(password) < PASSWORD_MIN_LENGTH;
  return (
    <>
      <Field
        label={label ?? t('password.new')}
        hint={t('password.policyHint')}
        error={tooShort ? t('password.issues.too_short') : null}
      >
        {(props) => (
          <Input
            {...props}
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => onPassword(e.target.value)}
            required
          />
        )}
      </Field>
      <Field
        label={t('password.confirm')}
        error={showMismatch && confirm !== password ? t('password.mismatch') : null}
      >
        {(props) => (
          <Input
            {...props}
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => onConfirm(e.target.value)}
            required
          />
        )}
      </Field>
    </>
  );
}

export function newPasswordReady(password: string, confirm: string): boolean {
  return passwordLength(password) >= PASSWORD_MIN_LENGTH && password === confirm;
}
