import { useTranslation } from 'react-i18next';
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { AppShell } from './layout/AppShell';
import { ReauthProvider } from './lib/reauth';
import { useSession } from './lib/session';
import { useVisibleNav } from './lib/use-visible-nav';
import { NAV_ITEMS } from './navigation';
import { AdministrationPage } from './pages/admin/AdministrationPage';
import { ForcedPasswordChangePage } from './pages/auth/ChangePassword';
import { LockScreen } from './pages/auth/LockScreen';
import { LoginPage } from './pages/auth/LoginPage';
import { SetupWizard } from './pages/auth/SetupWizard';
import { DashboardPage } from './pages/DashboardPage';
import { PlannedModulePage } from './pages/PlannedModulePage';
import { SettingsPage } from './pages/SettingsPage';

const IMPLEMENTED: Record<string, () => React.JSX.Element> = {
  '/': DashboardPage,
  '/settings': SettingsPage,
  '/administration': AdministrationPage,
};

function Routed() {
  const { t } = useTranslation();
  const location = useLocation();
  const items = useVisibleNav();
  const current = NAV_ITEMS.find((item) => item.path === location.pathname);
  const title = current ? t(`nav.${current.labelKey}`) : t('errors.notFound');
  return (
    <AppShell title={title}>
      <Routes>
        {items.map((item) => {
          const Page = IMPLEMENTED[item.path];
          const element = Page ? (
            <Page />
          ) : (
            <PlannedModulePage labelKey={item.labelKey} phase={item.plannedPhase ?? 0} />
          );
          return <Route key={item.path} path={item.path} element={element} />;
        })}
        {/* A route the user may not see (e.g. after losing a role) leads back to the dashboard. */}
        {NAV_ITEMS.filter((i) => !items.includes(i)).map((item) => (
          <Route key={item.path} path={item.path} element={<Navigate to="/" replace />} />
        ))}
        <Route path="*" element={<p className="text-muted-foreground">{t('errors.notFound')}</p>} />
      </Routes>
    </AppShell>
  );
}

/**
 * Chooses the screen from the session of this window. Nothing behind the setup, login or lock
 * screens is rendered, so no data from a previous user stays in the page.
 */
function Gate() {
  const { view } = useSession();
  if (view.status === 'setup' || (view.status === 'active' && view.setupStep !== 'complete')) {
    return <SetupWizard />;
  }
  if (view.status === 'anonymous' || !view.user) return <LoginPage />;
  if (view.status === 'locked') return <LockScreen />;
  if (view.user.mustChangePassword) return <ForcedPasswordChangePage />;
  return (
    // Keyed by user: switching user discards every page state of the previous one.
    <HashRouter key={view.user.id}>
      <ReauthProvider>
        <Routed />
      </ReauthProvider>
    </HashRouter>
  );
}

/** Hash routing: the packaged renderer is served from app://, where path routing cannot work. */
export function App() {
  return <Gate />;
}
