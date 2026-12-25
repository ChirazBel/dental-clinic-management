import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppModeView } from '../../shared/ipc';
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { ToastProvider } from './components/ui/toast';
import { AppShell } from './layout/AppShell';
import { ReauthProvider } from './lib/reauth';
import { useSession } from './lib/session';
import { useVisibleNav } from './lib/use-visible-nav';
import { NAV_ITEMS, type NavItem } from './navigation';
import { AdministrationPage } from './pages/admin/AdministrationPage';
import { AuditLogPage } from './pages/AuditLogPage';
import { BackupsPage } from './pages/BackupsPage';
import { ForcedPasswordChangePage } from './pages/auth/ChangePassword';
import { LockScreen } from './pages/auth/LockScreen';
import { LoginPage } from './pages/auth/LoginPage';
import { SetupWizard } from './pages/auth/SetupWizard';
import { AppointmentsPage } from './pages/appointments/AppointmentsPage';
import { DashboardPage } from './pages/DashboardPage';
import { PatientsPage } from './pages/patients/PatientsPage';
import { PlannedModulePage } from './pages/PlannedModulePage';
import { SecurityPage } from './pages/SecurityPage';
import { SettingsPage } from './pages/SettingsPage';

const IMPLEMENTED: Record<string, () => React.JSX.Element> = {
  '/': DashboardPage,
  '/settings': SettingsPage,
  '/administration': AdministrationPage,
  '/backups': BackupsPage,
  '/security': SecurityPage,
  '/audit': AuditLogPage,
  '/patients': PatientsPage,
  '/appointments': AppointmentsPage,
};

const routePath = (item: NavItem) => (item.nested ? `${item.path}/*` : item.path);

function Routed() {
  const { t } = useTranslation();
  const location = useLocation();
  const items = useVisibleNav();
  const current = NAV_ITEMS.find(
    (item) =>
      item.path === location.pathname ||
      (item.nested && location.pathname.startsWith(`${item.path}/`)),
  );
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
          return <Route key={item.path} path={routePath(item)} element={element} />;
        })}
        {/* A route the user may not see (e.g. after losing a role) leads back to the dashboard. */}
        {NAV_ITEMS.filter((i) => !items.includes(i)).map((item) => (
          <Route key={item.path} path={routePath(item)} element={<Navigate to="/" replace />} />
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
      <ToastProvider>
        <ReauthProvider>
          <Routed />
        </ReauthProvider>
      </ToastProvider>
    </HashRouter>
  );
}

/** One-time notice after a restore was applied (or rolled back) at this start. */
function RestoreNotice({ notice }: { notice: NonNullable<RestoreNoticeValue> }) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(true);
  if (!visible) return null;
  const ok = notice.outcome === 'applied';
  return (
    <div
      role="status"
      data-testid="restore-notice"
      data-outcome={notice.outcome}
      className={
        ok
          ? 'flex items-center justify-between gap-4 bg-success/12 px-6 py-2 text-sm text-success'
          : 'flex items-center justify-between gap-4 bg-destructive/12 px-6 py-2 text-sm text-destructive'
      }
    >
      <span>{ok ? t('restore.appliedNotice') : t('restore.rolledBackNotice')}</span>
      <button type="button" className="text-xs underline" onClick={() => setVisible(false)}>
        {t('actions.close')}
      </button>
    </div>
  );
}

type RestoreNoticeValue = Extract<AppModeView, { mode: 'normal' }>['restore'];

/** Hash routing: the packaged renderer is served from app://, where path routing cannot work. */
export function App({ restoreNotice = null }: { restoreNotice?: RestoreNoticeValue }) {
  return (
    <>
      {restoreNotice && <RestoreNotice notice={restoreNotice} />}
      <Gate />
    </>
  );
}
