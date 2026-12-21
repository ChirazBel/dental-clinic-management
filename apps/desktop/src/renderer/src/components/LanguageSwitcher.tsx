import { LANGUAGES, SUPPORTED_LANGUAGES, type Language } from '@dcm/i18n';
import { useTranslation } from 'react-i18next';
import { usePreferences } from '../lib/preferences';
import { SegmentedControl } from './ui/segmented-control';

const LANGUAGE_SHORT: Record<Language, string> = { fr: 'FR', ar: 'ع', en: 'EN' };

export function LanguageSwitcher() {
  const { t } = useTranslation();
  const { preferences, setLanguage } = usePreferences();
  return (
    <SegmentedControl
      label={t('actions.changeLanguage')}
      value={preferences.language}
      onChange={(language) => void setLanguage(language)}
      options={SUPPORTED_LANGUAGES.map((lang) => ({
        value: lang,
        lang,
        label: LANGUAGE_SHORT[lang],
        ariaLabel: LANGUAGES[lang].nativeName,
      }))}
    />
  );
}
