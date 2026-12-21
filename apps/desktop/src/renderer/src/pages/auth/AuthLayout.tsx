import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { LanguageSwitcher } from '../../components/LanguageSwitcher';
import { ToothMark } from '../../components/ToothMark';
import { Card, CardContent, CardDescription, CardHeader } from '../../components/ui/card';

/** Centred card used by setup, login, lock and password screens. */
export function AuthLayout({
  title,
  description,
  step,
  children,
  showLanguage = true,
  wide = false,
}: {
  title: string;
  description?: string;
  /** e.g. "Step 2 of 4" */
  step?: string;
  children: ReactNode;
  showLanguage?: boolean;
  wide?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-screen flex-col bg-sidebar">
      <header className="flex items-center justify-between gap-4 px-8 py-5">
        <div className="flex items-center gap-3">
          <ToothMark />
          <div>
            <p className="text-sm font-semibold">{t('app.name')}</p>
            <p className="text-xs text-muted-foreground">{t('app.tagline')}</p>
          </div>
        </div>
        {showLanguage && <LanguageSwitcher />}
      </header>
      <main className="flex flex-1 items-start justify-center px-6 pb-12 pt-4 sm:pt-10">
        <Card className={wide ? 'w-full max-w-2xl' : 'w-full max-w-md'}>
          <CardHeader>
            {step && <p className="text-xs font-medium text-primary">{step}</p>}
            <h1 className="text-lg font-semibold leading-tight">{title}</h1>
            {description && <CardDescription>{description}</CardDescription>}
          </CardHeader>
          <CardContent>{children}</CardContent>
        </Card>
      </main>
    </div>
  );
}
