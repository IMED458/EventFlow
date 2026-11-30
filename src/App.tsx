import React, { lazy, Suspense, useEffect, useState } from 'react';
import { AppProvider, useApp } from './contexts/AppContext';
import { AppShell, EVENT_PAGES, PageId } from './components/AppShell';
import { LoginPage } from './pages/LoginPage';

const MainDashboardPage = lazy(() => import('./pages/MainDashboardPage').then((module) => ({ default: module.MainDashboardPage })));
const EventsPage = lazy(() => import('./pages/EventsPage').then((module) => ({ default: module.EventsPage })));
const DoorCheckinPage = lazy(() => import('./pages/DoorCheckinPage').then((module) => ({ default: module.DoorCheckinPage })));
const EventWorkspacePage = lazy(() => import('./pages/EventWorkspacePage').then((module) => ({ default: module.EventWorkspacePage })));
const PublicInvitePage = lazy(() => import('./pages/PublicInvitePage').then((module) => ({ default: module.PublicInvitePage })));
const StaffPage = lazy(() => import('./pages/StaffPage').then((module) => ({ default: module.StaffPage })));
const LogsPage = lazy(() => import('./pages/LogsPage').then((module) => ({ default: module.LogsPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((module) => ({ default: module.SettingsPage })));

function AppRouter() {
  const { user, authLoading, t } = useApp();
  const [page, setPage] = useState<PageId>('dashboard');

  // Door staff & VIP staff land straight on the operational check-in scanner
  useEffect(() => {
    if (!user) return;
    if (user.orgRoleCode === 'door_staff' || user.orgRoleCode === 'vip_staff') {
      setPage('checkin');
    } else if (user.orgRoleCode === 'door_supervisor') {
      setPage('checkin');
    } else {
      setPage('dashboard');
    }
  }, [user?.id, user?.orgRoleCode]);

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-500 text-sm">
        {t.common.loading}
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  return (
    <AppShell activePage={page} onNavigate={setPage}>
      <Suspense fallback={<div className="surface-card grid min-h-64 place-items-center p-8 text-sm text-slate-500">{t.common.loading}</div>}>
        {page === 'dashboard' && <MainDashboardPage onNavigate={setPage} />}
        {page === 'events' && <EventsPage onNavigate={setPage} />}
        {EVENT_PAGES.includes(page) && <EventWorkspacePage page={page} onNavigate={setPage} />}
        {page === 'checkin' && <DoorCheckinPage />}
        {page === 'staff' && <StaffPage />}
        {page === 'logs' && <LogsPage />}
        {page === 'settings' && <SettingsPage />}
      </Suspense>
    </AppShell>
  );
}

export default function App() {
  // Guests open the shared registration link without any account.
  // GitHub Pages has no server-side routing, so the link is …/#/invite/<token>.
  const [hash, setHash] = useState(() => (typeof window !== 'undefined' ? window.location.hash : ''));
  useEffect(() => {
    const onHash = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const inviteMatch =
    typeof window !== 'undefined'
      ? hash.match(/^#\/invite\/([A-Za-z0-9_-]{6,64})\/?$/) || window.location.pathname.match(/\/invite\/([A-Za-z0-9_-]{6,64})\/?$/)
      : null;
  if (inviteMatch) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-stone-50" />}>
        <PublicInvitePage token={inviteMatch[1]} />
      </Suspense>
    );
  }
  return (
    <AppProvider>
      <AppRouter />
    </AppProvider>
  );
}
