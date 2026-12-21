import { useTranslation } from 'react-i18next';
import { HashRouter, Route, Routes, useLocation } from 'react-router';
import { AppShell } from './layout/AppShell';
import { NAV_ITEMS } from './navigation';
import { DashboardPage } from './pages/DashboardPage';
import { PlannedModulePage } from './pages/PlannedModulePage';
import { SettingsPage } from './pages/SettingsPage';

const IMPLEMENTED: Record<string, () => React.JSX.Element> = {
  '/': DashboardPage,
  '/settings': SettingsPage,
};

function Routed() {
  const { t } = useTranslation();
  const location = useLocation();
  const current = NAV_ITEMS.find((item) => item.path === location.pathname);
  const title = current ? t(`nav.${current.labelKey}`) : t('errors.notFound');
  return (
    <AppShell title={title}>
      <Routes>
        {NAV_ITEMS.map((item) => {
          const Page = IMPLEMENTED[item.path];
          const element = Page ? (
            <Page />
          ) : (
            <PlannedModulePage labelKey={item.labelKey} phase={item.plannedPhase ?? 0} />
          );
          return <Route key={item.path} path={item.path} element={element} />;
        })}
        <Route path="*" element={<p className="text-muted-foreground">{t('errors.notFound')}</p>} />
      </Routes>
    </AppShell>
  );
}

/** Hash routing: the packaged renderer is served from file://, where path routing cannot work. */
export function App() {
  return (
    <HashRouter>
      <Routed />
    </HashRouter>
  );
}
