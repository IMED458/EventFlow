import React, { useState } from 'react';
import {
  BarChart3,
  Calendar,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  QrCode,
  Settings,
  Sun,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { PermissionCode } from '../lib/domain';

export type PageId =
  | 'dashboard'
  | 'events'
  | 'event-dashboard'
  | 'guests'
  | 'categories'
  | 'tickets'
  | 'studio'
  | 'gallery'
  | 'checkin'
  | 'access'
  | 'staff'
  | 'logs'
  | 'reports'
  | 'invites'
  | 'settings';

/** Pages that belong to one event and are shown inside the event workspace. */
export const EVENT_PAGES: PageId[] = ['event-dashboard', 'guests', 'categories', 'tickets', 'studio', 'gallery', 'access', 'reports', 'invites'];

type NavGroup = 'overview' | 'event' | 'manage';

interface NavItem {
  id: PageId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  permission?: PermissionCode;
  group: NavGroup;
}

export const AppShell: React.FC<{
  activePage: PageId;
  onNavigate: (p: PageId) => void;
  children: React.ReactNode;
}> = ({ activePage, onNavigate, children }) => {
  const {
    user,
    t,
    lang,
    setLang,
    theme,
    toggleTheme,
    online,
    can,
    logout,
  } = useApp();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Sidebar holds only global pages. Everything about one event (lists, tickets,
  // invitations, design, report) lives inside the event itself, behind its top panel.
  const navItems: NavItem[] = [
    { id: 'dashboard', label: t.nav.dashboard, icon: LayoutDashboard, group: 'overview' },
    { id: 'events', label: t.nav.events, icon: Calendar, permission: 'event:view', group: 'overview' },
    { id: 'checkin', label: lang === 'ka' ? 'სკანერი' : 'Scanner', icon: QrCode, permission: 'checkin:scan', group: 'overview' },
    { id: 'staff', label: t.nav.staff, icon: Users, permission: 'staff:view', group: 'manage' },
    { id: 'logs', label: t.nav.logs, icon: History, permission: 'checkin:view_logs', group: 'manage' },
    { id: 'settings', label: t.nav.settings, icon: Settings, group: 'manage' },
  ];
  const isEventPage = EVENT_PAGES.includes(activePage);

  const visibleItems = navItems.filter((item) => {
    if (item.id === 'checkin') {
      return can('checkin:scan') || can('checkin:zone_scan') || can('checkin:manual');
    }
    return !item.permission || can(item.permission);
  });

  const currentNav = isEventPage
    ? { label: lang === 'ka' ? 'ღონისძიება' : 'Event' }
    : navItems.find((item) => item.id === activePage);
  const groupLabels: Record<NavGroup, string> = {
    overview: lang === 'ka' ? 'მიმოხილვა' : 'Overview',
    event: lang === 'ka' ? 'ღონისძიების მართვა' : 'Event workspace',
    manage: lang === 'ka' ? 'ადმინისტრირება' : 'Administration',
  };
  const pageDescriptions: Record<PageId, string> = {
    dashboard: lang === 'ka' ? 'დღის მთავარი სურათი და სწრაფი მოქმედებები' : 'Today at a glance and quick actions',
    events: lang === 'ka' ? 'შექმენით, დაგეგმეთ და მართეთ ღონისძიებები' : 'Create, plan and manage events',
    'event-dashboard': lang === 'ka' ? 'ცოცხალი სტატისტიკა და ოპერაციული მდგომარეობა' : 'Live stats and operational status',
    guests: lang === 'ka' ? 'სტუმრები, სიები და იმპორტი' : 'Guests, lists and imports',
    categories: lang === 'ka' ? 'ბილეთების ტიპები, ფასები და ლიმიტები' : 'Ticket types, prices and limits',
    tickets: lang === 'ka' ? 'QR ბილეთების შექმნა და გაცემა' : 'Create and issue QR passes',
    studio: lang === 'ka' ? 'მოსაწვევების ვიზუალური რედაქტორი' : 'Visual invitation editor',
    gallery: lang === 'ka' ? 'შაბლონები და მომზადებული დიზაინები' : 'Templates and prepared designs',
    checkin: lang === 'ka' ? 'ერთი სკანერი ყველა ღონისძიების ბილეთისა და მოსაწვევისთვის' : 'One scanner for every event, ticket and invitation',
    access: lang === 'ka' ? 'გეითები, VIP და დახურული ზონები' : 'Gates, VIP and restricted zones',
    staff: lang === 'ka' ? 'გუნდი, როლები და უფლებები' : 'Team, roles and permissions',
    logs: lang === 'ka' ? 'შესვლისა და სისტემური მოქმედებების ისტორია' : 'Entry and system activity history',
    reports: lang === 'ka' ? 'დასწრება, გამტარობა და ექსპორტი' : 'Attendance, throughput and exports',
    invites: lang === 'ka' ? 'ერთი ლინკი, პირადი QR მოსაწვევები' : 'One link, personal QR invitations',
    settings: lang === 'ka' ? 'პროფილი, ორგანიზაცია და ინტეგრაციები' : 'Profile, organization and integrations',
  };

  const navigate = (page: PageId) => {
    onNavigate(page);
    setMobileNavOpen(false);
  };

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col">
      <div className="flex h-17 items-center justify-between px-4">
        <button type="button" onClick={() => navigate('dashboard')} className="flex items-center gap-3 rounded-xl text-left">
          <img src="icons/icon-192.png" alt="" className="h-9 w-9 shrink-0 rounded-xl" />
          <span>
            <span className="block text-base font-extrabold tracking-tight text-slate-950 dark:text-white">EventFlow</span>
            <span className="block text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Event OS</span>
          </span>
        </button>
        <button type="button" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} className="icon-button h-9 w-9 border-0 lg:hidden">
          <X className="h-4 w-4" />
        </button>
      </div>

      <nav aria-label="Primary Navigation" className="flex-1 overflow-y-auto px-3 pb-3">
        {(['overview', 'event', 'manage'] as NavGroup[]).map((group) => {
          const items = visibleItems.filter((item) => item.group === group);
          if (items.length === 0) return null;
          return (
            <div key={group} className="mb-4">
              <p className="mb-1 px-2 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">{groupLabels[group]}</p>
              <div className="space-y-0.5">
                {items.map((item) => {
                  const Icon = item.icon;
                  const active = activePage === item.id || (item.id === 'events' && isEventPage);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => navigate(item.id)}
                      className={`group relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13px] font-semibold transition ${
                        active
                          ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-white'
                      }`}
                    >
                      <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400 group-hover:text-slate-600 dark:group-hover:text-slate-200'}`} />
                      <span className="truncate">{item.label}</span>
                      {active && <span className="absolute right-2 h-1.5 w-1.5 rounded-full bg-indigo-500" />}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="border-t border-slate-200/80 p-3 dark:border-slate-800">
        <button type="button" onClick={() => navigate('settings')} className="mb-2 flex w-full items-center gap-3 rounded-xl p-2 text-left transition hover:bg-slate-100 dark:hover:bg-slate-800/70">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-slate-900 text-xs font-bold text-white dark:bg-slate-700">
            {(user?.fullName || 'EF').trim().slice(0, 1).toUpperCase()}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-bold text-slate-900 dark:text-slate-100">{user?.fullName}</span>
            <span className="block truncate text-[10px] text-slate-500 dark:text-slate-400">{user ? t.roles[user.orgRoleCode] : ''}</span>
          </span>
        </button>
        <div className="grid grid-cols-3 gap-1.5">
          <button type="button" onClick={() => setLang(lang === 'ka' ? 'en' : 'ka')} className="icon-button h-9 w-full text-[11px] font-bold" aria-label="Change language">
            {lang === 'ka' ? 'EN' : 'ქარ'}
          </button>
          <button type="button" onClick={toggleTheme} className="icon-button h-9 w-full" aria-label="Toggle dark mode">
            {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
          </button>
          <button type="button" onClick={logout} className="icon-button h-9 w-full hover:border-red-200 hover:bg-red-50 hover:text-red-600 dark:hover:border-red-900 dark:hover:bg-red-950/40" aria-label={t.auth.logoutBtn}>
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen text-slate-900 dark:text-slate-100 lg:flex">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-65 border-r border-slate-200/80 bg-white/95 backdrop-blur-xl dark:border-slate-800 dark:bg-slate-900/95 lg:block">
        {renderSidebarContent()}
      </aside>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <button type="button" aria-label="Close navigation" className="fixed inset-0 bg-slate-950/65 backdrop-blur-sm" onClick={() => setMobileNavOpen(false)} />
          <aside className="relative h-full w-72 max-w-[88vw] bg-white shadow-2xl dark:bg-slate-900">{renderSidebarContent()}</aside>
        </div>
      )}

      <div className="min-w-0 flex-1 lg:pl-65">
        {!online && (
          <div role="status" className="flex items-center justify-center gap-2 bg-red-600 px-4 py-2 text-xs font-semibold text-white">
            <WifiOff className="h-4 w-4" />
            <span>{t.common.offline}</span>
          </div>
        )}

        <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/85 px-4 py-3 backdrop-blur-xl dark:border-slate-800 dark:bg-slate-950/80 sm:px-6 lg:px-8">
          <div className="mx-auto flex max-w-[1540px] items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3">
              <button type="button" aria-label="Open menu" onClick={() => setMobileNavOpen(true)} className="icon-button border-0 lg:hidden">
                <Menu className="h-5 w-5" />
              </button>
              <div className="min-w-0">
                <h1 className="truncate text-base font-extrabold tracking-tight sm:text-lg">{currentNav?.label || 'EventFlow'}</h1>
                <p className="hidden truncate text-xs text-slate-500 dark:text-slate-400 sm:block">{pageDescriptions[activePage]}</p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {(can('checkin:scan') || can('checkin:zone_scan')) && activePage !== 'checkin' && !isEventPage && (
                <button type="button" onClick={() => navigate('checkin')} className="btn-primary hidden px-3 sm:px-4 lg:inline-flex" aria-label={t.nav.checkin}>
                  <QrCode className="h-4 w-4" />
                  <span className="hidden sm:inline">{lang === 'ka' ? 'სკანერი' : 'Scanner'}</span>
                </button>
              )}
              {activePage === 'checkin' && can('report:view') && (
                <button type="button" onClick={() => navigate('event-dashboard')} className="btn-secondary px-3 sm:px-4" aria-label={t.nav.eventDashboard}>
                  <BarChart3 className="h-4 w-4" />
                  <span className="hidden sm:inline">{t.nav.eventDashboard}</span>
                </button>
              )}
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1540px] p-4 pb-28 sm:p-6 sm:pb-28 lg:p-8">{children}</main>
      </div>

      {/* Phone bottom bar: the app is mostly used on phones at the door. */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200/80 bg-white/95 backdrop-blur-xl dark:border-slate-800 dark:bg-slate-950/95 lg:hidden"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="mx-auto grid max-w-md grid-cols-5 items-end px-2">
          {[
            { id: 'dashboard' as PageId, label: lang === 'ka' ? 'მთავარი' : 'Home', icon: LayoutDashboard, show: true },
            { id: 'events' as PageId, label: lang === 'ka' ? 'ივენთები' : 'Events', icon: Calendar, show: can('event:view') },
            { id: 'checkin' as PageId, label: lang === 'ka' ? 'სკანერი' : 'Scan', icon: QrCode, show: can('checkin:scan') || can('checkin:zone_scan'), primary: true },
            { id: 'logs' as PageId, label: lang === 'ka' ? 'ჟურნალი' : 'Log', icon: History, show: can('checkin:view_logs') },
          ].map((item) => {
            if (!item.show) return <span key={item.id} />;
            const Icon = item.icon;
            const active = activePage === item.id || (item.id === 'events' && isEventPage);
            if (item.primary) {
              return (
                <button key={item.id} type="button" onClick={() => navigate(item.id)} aria-label={item.label} className="flex flex-col items-center gap-1 pb-2">
                  <span className={`-mt-6 grid h-14 w-14 place-items-center rounded-2xl text-white shadow-lg shadow-indigo-600/30 ${active ? 'bg-indigo-700' : 'bg-indigo-600'}`}>
                    <Icon className="h-6 w-6" />
                  </span>
                  <span className={`text-[10px] font-bold ${active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-500'}`}>{item.label}</span>
                </button>
              );
            }
            return (
              <button key={item.id} type="button" onClick={() => navigate(item.id)} aria-current={active ? 'page' : undefined} className="flex flex-col items-center gap-1 py-2.5">
                <Icon className={`h-5 w-5 ${active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400'}`} />
                <span className={`text-[10px] font-semibold ${active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-500'}`}>{item.label}</span>
              </button>
            );
          })}
          <button type="button" onClick={() => setMobileNavOpen(true)} className="flex flex-col items-center gap-1 py-2.5">
            <Menu className="h-5 w-5 text-slate-400" />
            <span className="text-[10px] font-semibold text-slate-500">{lang === 'ka' ? 'მეტი' : 'More'}</span>
          </button>
        </div>
      </nav>
    </div>
  );
};
