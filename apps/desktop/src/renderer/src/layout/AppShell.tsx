import { SUPPORTED_LANGUAGES, LANGUAGES, type Language } from '@dcm/i18n';
import { Moon, Sun, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { SegmentedControl } from '../components/ui/segmented-control';
import { usePreferences } from '../lib/preferences';
import { cn } from '../lib/utils';
import { NAV_ITEMS } from '../navigation';

function ToothMark() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className="size-8">
      <rect width="32" height="32" rx="9" className="fill-primary" />
      <path
        d="M10.5 8.5c-2.2 0-3.5 1.9-3.5 4.3 0 2.6 1.3 4.2 1.9 6.6.6 2.4.9 5.1 2.4 5.1 1.6 0 1.6-3.9 2.7-5.1.5-.6 1.5-.6 2 0 1.1 1.2 1.1 5.1 2.7 5.1 1.5 0 1.8-2.7 2.4-5.1.6-2.4 1.9-4 1.9-6.6 0-2.4-1.3-4.3-3.5-4.3-1.8 0-2.6 1-4.5 1s-2.7-1-4.5-1Z"
        className="fill-primary-foreground"
        transform="translate(3 0)"
      />
    </svg>
  );
}

function Sidebar() {
  const { t } = useTranslation();
  return (
    <aside className="flex w-64 shrink-0 flex-col border-e bg-sidebar text-sidebar-foreground">
      <div className="flex items-center gap-3 px-5 py-5">
        <ToothMark />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{t('app.name')}</p>
          <p className="truncate text-xs text-muted-foreground">{t('app.tagline')}</p>
        </div>
      </div>
      <nav aria-label={t('nav.mainLabel')} className="flex-1 overflow-y-auto px-3 pb-4">
        <ul className="flex flex-col gap-0.5">
          {NAV_ITEMS.map((item) => (
            <li key={item.path}>
              <NavLink
                to={item.path}
                end={item.path === '/'}
                className={({ isActive }) =>
                  cn(
                    'group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    isActive
                      ? 'bg-primary/10 text-primary'
                      : 'text-sidebar-foreground/80 hover:bg-accent hover:text-accent-foreground',
                  )
                }
              >
                <item.icon className="size-4 shrink-0" aria-hidden="true" />
                <span className="flex-1 truncate">{t(`nav.${item.labelKey}`)}</span>
                {item.plannedPhase !== null && (
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground ltr-isolate">
                    P{item.plannedPhase}
                  </span>
                )}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </aside>
  );
}

const LANGUAGE_SHORT: Record<Language, string> = { fr: 'FR', ar: 'ع', en: 'EN' };

function Header({ title }: { title: string }) {
  const { t } = useTranslation();
  const { preferences, setLanguage, setTheme, isDark: dark } = usePreferences();
  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b bg-background/80 px-8 backdrop-blur">
      <h1 className="truncate text-lg font-semibold">{title}</h1>
      <div className="flex items-center gap-2">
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
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('actions.toggleTheme')}
          title={t('actions.toggleTheme')}
          onClick={() => void setTheme(dark ? 'light' : 'dark')}
        >
          {dark ? <Sun /> : <Moon />}
        </Button>
      </div>
    </header>
  );
}

function StatusBar() {
  const { t } = useTranslation();
  return (
    <footer className="flex h-8 shrink-0 items-center gap-3 border-t bg-sidebar px-4 text-xs text-muted-foreground">
      <Badge tone="info" className="py-0">
        <WifiOff className="size-3" aria-hidden="true" />
        {t('status.offlineReady')}
      </Badge>
    </footer>
  );
}

export function AppShell({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex h-screen flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-card focus:px-3 focus:py-2 focus:shadow"
      >
        {t('app.skipToContent')}
      </a>
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <Header title={title} />
          <main
            id="main"
            tabIndex={-1}
            className="min-h-0 flex-1 overflow-y-auto px-8 py-6 outline-none"
          >
            <div className="mx-auto w-full max-w-6xl">{children}</div>
          </main>
        </div>
      </div>
      <StatusBar />
    </div>
  );
}
