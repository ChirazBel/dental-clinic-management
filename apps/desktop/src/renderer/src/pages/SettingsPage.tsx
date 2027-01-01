import { LANGUAGES, SUPPORTED_LANGUAGES } from '@dcm/i18n';
import { fdi, TOOTH_NOTATIONS } from '@dcm/shared';
import { useTranslation } from 'react-i18next';
import type { ThemePreference } from '../../../shared/ipc';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { SegmentedControl } from '../components/ui/segmented-control';
import { useToast } from '../components/ui/toast';
import { useDentalWords } from '../lib/dental-words';
import { usePreferences } from '../lib/preferences';
import { useSession } from '../lib/session';
import { ChangePasswordForm } from './auth/ChangePassword';

/** The upper right first molar, whose number differs in every notation. */
const EXAMPLE = fdi(16);

export function SettingsPage() {
  const { t } = useTranslation();
  const { preferences, setLanguage, setTheme, setToothNotation, saveError } = usePreferences();
  const { can } = useSession();
  const { toothNumber, toothName } = useDentalWords();
  const toast = useToast();
  const themes: ThemePreference[] = ['light', 'dark', 'system'];
  const themeLabel = {
    light: 'settings.themeLight',
    dark: 'settings.themeDark',
    system: 'settings.themeSystem',
  } as const;

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-muted-foreground">{t('settings.subtitle')}</p>
      {saveError && (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          {t('errors.savePreferences')}
        </p>
      )}
      <Card>
        <CardHeader>
          <CardTitle id="language-title">{t('settings.language')}</CardTitle>
          <CardDescription>{t('settings.languageHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          <SegmentedControl
            label={t('settings.language')}
            value={preferences.language}
            onChange={(language) => void setLanguage(language)}
            options={SUPPORTED_LANGUAGES.map((lang) => ({
              value: lang,
              lang,
              label: LANGUAGES[lang].nativeName,
            }))}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t('settings.theme')}</CardTitle>
        </CardHeader>
        <CardContent>
          <SegmentedControl
            label={t('settings.theme')}
            value={preferences.theme}
            onChange={(theme) => void setTheme(theme)}
            options={themes.map((theme) => ({ value: theme, label: t(themeLabel[theme]) }))}
          />
        </CardContent>
      </Card>
      {can('clinical.chart.read') && (
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.toothNotation')}</CardTitle>
            <CardDescription>{t('settings.toothNotationHint')}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col items-start gap-3">
            <SegmentedControl
              label={t('settings.toothNotation')}
              value={preferences.toothNotation}
              onChange={(notation) => void setToothNotation(notation)}
              options={TOOTH_NOTATIONS.map((value) => ({
                value,
                label: t(`settings.toothNotations.${value}`),
              }))}
            />
            <p role="status" className="text-sm">
              {t('settings.toothExample', {
                tooth: toothNumber(EXAMPLE),
                name: toothName(EXAMPLE),
              })}
            </p>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>{t('password.change')}</CardTitle>
          <CardDescription>{t('password.policyHint')}</CardDescription>
        </CardHeader>
        <CardContent className="max-w-md">
          <ChangePasswordForm onDone={() => toast.success(t('password.changed'))} />
        </CardContent>
      </Card>
    </div>
  );
}
