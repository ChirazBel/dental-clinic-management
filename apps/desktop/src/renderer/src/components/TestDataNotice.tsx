import { useTranslation } from 'react-i18next';

/** Go-live gate (docs/SECURITY_REVIEW.md §6): entry works before real data is allowed. */
export function TestDataNotice() {
  const { t } = useTranslation();
  return (
    <p
      role="note"
      className="rounded-lg bg-warning/15 px-4 py-2 text-sm font-medium"
      data-testid="synthetic-only"
    >
      {t('patients.testDataOnly')}
    </p>
  );
}
