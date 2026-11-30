import React, { useEffect, useState } from 'react';
import { AppProvider, useApp } from './contexts/AppContext';
import { AppShell, PageId } from './components/AppShell';
import { LoginPage } from './pages/LoginPage';
import { MainDashboardPage } from './pages/MainDashboardPage';
import { EventsPage } from './pages/EventsPage';
import { EventDashboardPage } from './pages/EventDashboardPage';
import { GuestListPage } from './pages/GuestListPage';
import { TicketCategoriesPage } from './pages/TicketCategoriesPage';
import { TicketGenerationPage } from './pages/TicketGenerationPage';
import { InvitationStudioPage } from './pages/InvitationStudioPage';
import { InvitationGalleryPage } from './pages/InvitationGalleryPage';
import { DoorCheckinPage } from './pages/DoorCheckinPage';
import { AccessControlPage } from './pages/AccessControlPage';
import { StaffPage } from './pages/StaffPage';
import { LogsPage } from './pages/LogsPage';
import { ReportsPage } from './pages/ReportsPage';
import { SettingsPage } from './pages/SettingsPage';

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
      {page === 'dashboard' && <MainDashboardPage onNavigate={setPage} />}
      {page === 'events' && <EventsPage onNavigate={setPage} />}
      {page === 'event-dashboard' && <EventDashboardPage onNavigate={setPage} />}
      {page === 'guests' && <GuestListPage />}
      {page === 'categories' && <TicketCategoriesPage />}
      {page === 'tickets' && <TicketGenerationPage />}
      {page === 'studio' && <InvitationStudioPage />}
      {page === 'gallery' && <InvitationGalleryPage />}
      {page === 'checkin' && <DoorCheckinPage />}
      {page === 'access' && <AccessControlPage />}
      {page === 'staff' && <StaffPage />}
      {page === 'logs' && <LogsPage />}
      {page === 'reports' && <ReportsPage />}
      {page === 'settings' && <SettingsPage />}
    </AppShell>
  );
}

export default function App() {
  return (
    <AppProvider>
      <AppRouter />
    </AppProvider>
  );
}
