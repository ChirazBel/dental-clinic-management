import { formatDateTime } from '@dcm/i18n';
import { useTranslation } from 'react-i18next';
import { FormAlert } from '../../components/ui/input';
import { usePreferences } from '../../lib/preferences';

/** Says that a form was filled in from a draft, or that what is typed is not being kept. */
export function DraftNotice({ savedAt, failed }: { savedAt: string | undefined; failed: boolean }) {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  return (
    <>
      {savedAt && (
        <p
          role="status"
          className="rounded-lg border border-warning bg-warning/10 p-3 text-sm"
          data-testid="draft-notice"
        >
          {t('drafts.restored', {
            date: formatDateTime(new Date(savedAt), preferences.language),
          })}
        </p>
      )}
      {failed && <FormAlert>{t('drafts.notKept')}</FormAlert>}
    </>
  );
}
