import { Lock, LogOut, Moon, Sun, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { LanguageSwitcher } from '../components/LanguageSwitcher';
import { useVisibleNav } from '../lib/use-visible-nav';
import { call } from '../lib/bridge';
import { usePreferences } from '../lib/preferences';
import { useSession } from '../lib/session';
import { cn } from '../lib/utils';
import { ToothMark } from '../components/ToothMark';

function Sidebar() {
  const { t } = useTranslation();
  const nav = useVisibleNav().filter((item) => !item.hidden);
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
          {nav.map((item) => (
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

function UserMenu() {
  const { t } = useTranslation();
  const { view, refresh } = useSession();
  const act = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } finally {
      await refresh();
    }
  };
  if (!view.user) return null;
  return (
    <div className="flex items-center gap-1 border-s ps-3">
      <div className="me-1 hidden min-w-0 text-end sm:block">
        <p className="truncate text-sm font-medium" data-testid="current-user">
          {view.user.displayName}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          {view.user.roles.map((r) => t(`roles.${r}`)).join(' · ')}
        </p>
      </div>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('session.lock')}
        title={t('session.lock')}
        onClick={() => void act(() => call(window.dcm.session.lock()))}
      >
        <Lock />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('session.logout')}
        title={t('session.logout')}
        onClick={() => void act(() => call(window.dcm.session.logout()))}
      >
        <LogOut />
      </Button>
    </div>
  );
}

function Header({ title }: { title: string }) {
  const { t } = useTranslation();
  const { setTheme, isDark: dark } = usePreferences();
  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b bg-background/80 px-8 backdrop-blur">
      <h1 className="truncate text-lg font-semibold">{title}</h1>
      <div className="flex items-center gap-2">
        <LanguageSwitcher />
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('actions.toggleTheme')}
          title={t('actions.toggleTheme')}
          onClick={() => void setTheme(dark ? 'light' : 'dark')}
        >
          {dark ? <Sun /> : <Moon />}
        </Button>
        <UserMenu />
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
