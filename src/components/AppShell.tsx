import React, { useState } from 'react';
import {
  Activity,
  BarChart3,
  Calendar,
  FileSpreadsheet,
  FolderOpen,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Palette,
  QrCode,
  Settings,
  Shield,
  Sun,
  Tag,
  Ticket,
  Users,
  UserCheck,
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
  | 'settings';

interface NavItem {
  id: PageId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  permission?: PermissionCode;
  group: 'main' | 'operations' | 'admin';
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
    events,
    selectedEventId,
    setSelectedEventId,
    can,
    logout,
  } = useApp();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const navItems: NavItem[] = [
    { id: 'dashboard', label: t.nav.dashboard, icon: LayoutDashboard, group: 'main' },
    { id: 'events', label: t.nav.events, icon: Calendar, permission: 'event:view', group: 'main' },
    { id: 'event-dashboard', label: t.nav.eventDashboard, icon: Activity, permission: 'event:view', group: 'main' },
    { id: 'checkin', label: t.nav.checkin, icon: QrCode, permission: 'checkin:scan', group: 'operations' },
    { id: 'guests', label: t.nav.guests, icon: UserCheck, permission: 'guest:view', group: 'operations' },
    { id: 'categories', label: t.nav.categories, icon: Tag, permission: 'category:view', group: 'operations' },
    { id: 'tickets', label: t.nav.tickets, icon: Ticket, permission: 'pass:view', group: 'operations' },
    { id: 'studio', label: t.nav.studio, icon: Palette, permission: 'template:view', group: 'operations' },
    { id: 'gallery', label: t.nav.gallery, icon: FolderOpen, permission: 'template:view', group: 'operations' },
    { id: 'access', label: t.nav.access, icon: Shield, permission: 'access:manage', group: 'admin' },
    { id: 'staff', label: t.nav.staff, icon: Users, permission: 'staff:view', group: 'admin' },
    { id: 'logs', label: t.nav.logs, icon: History, permission: 'checkin:view_logs', group: 'admin' },
    { id: 'reports', label: t.nav.reports, icon: FileSpreadsheet, permission: 'report:view', group: 'admin' },
    { id: 'settings', label: t.nav.settings, icon: Settings, group: 'admin' },
  ];

  // Filter nav items by role permissions (allow vip_staff to see checkin too)
  const visibleItems = navItems.filter((item) => {
    if (item.id === 'checkin') {
      return can('checkin:scan') || can('checkin:zone_scan') || can('checkin:manual');
    }
    if (!item.permission) return true;
    return can(item.permission);
  });

  const currentNav = navItems.find((n) => n.id === activePage);

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full">
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
        <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
          EventFlow
        </span>
        <button
          type="button"
          aria-label="Close navigation"
          onClick={() => setMobileNavOpen(false)}
          className="lg:hidden p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Active Event Switcher */}
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
        <label htmlFor="sidebar-event-select" className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
          {t.common.selectEvent}
        </label>
        <select
          id="sidebar-event-select"
          value={selectedEventId}
          onChange={(e) => setSelectedEventId(e.target.value)}
          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-2 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-600"
        >
          {events.length === 0 && <option value="">—</option>}
          {events.map((ev) => (
            <option key={ev.id} value={ev.id}>
              {ev.name}
            </option>
          ))}
        </select>
      </div>

      <nav aria-label="Primary Navigation" className="flex-1 overflow-y-auto px-3 py-3 space-y-1">
        {visibleItems.map((item) => {
          const Icon = item.icon;
          const active = activePage === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onNavigate(item.id);
                setMobileNavOpen(false);
              }}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Account Footer */}
      <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
            {user?.fullName}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
            {user ? t.roles[user.orgRoleCode] : ''} · {user?.organizationName}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setLang(lang === 'ka' ? 'en' : 'ka')}
            className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 py-1.5 px-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            {lang === 'ka' ? 'ENG' : 'ქარ'}
          </button>
          <button
            type="button"
            aria-label="Toggle dark mode"
            onClick={toggleTheme}
            className="rounded-lg border border-slate-200 dark:border-slate-700 p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
          <button
            type="button"
            aria-label={t.auth.logoutBtn}
            onClick={logout}
            className="rounded-lg border border-slate-200 dark:border-slate-700 p-1.5 text-slate-600 dark:text-slate-300 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="sticky top-0 h-screen">{renderSidebarContent()}</div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-72 max-w-[85vw] bg-white dark:bg-slate-900 h-full shadow-xl z-10">
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {!online && (
          <div
            role="status"
            className="bg-red-600 text-white px-4 py-2 text-xs font-medium flex items-center justify-center gap-2"
          >
            <WifiOff className="w-4 h-4" />
            <span>{t.common.offline}</span>
          </div>
        )}

        {/* Top Bar (Clean 3-Zone Contract) */}
        <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open menu"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 -ml-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="text-base font-semibold tracking-tight truncate">
              {currentNav?.label || 'EventFlow'}
            </h1>
          </div>

          <div className="hidden md:flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 truncate">
            <span>{events.find((e) => e.id === selectedEventId)?.name || ''}</span>
            {selectedEventId && (
              <>
                <span aria-hidden="true">·</span>
                <span>{events.find((e) => e.id === selectedEventId)?.venue_name}</span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {(can('checkin:scan') || can('checkin:zone_scan')) && activePage !== 'checkin' && (
              <button
                type="button"
                aria-label={t.nav.checkin}
                onClick={() => onNavigate('checkin')}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-3 sm:px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors"
              >
                <QrCode className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{t.nav.checkin}</span>
              </button>
            )}
            {activePage === 'checkin' && can('report:view') && (
              <button
                type="button"
                aria-label={t.nav.eventDashboard}
                onClick={() => onNavigate('event-dashboard')}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 sm:px-3.5 py-2 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{t.nav.eventDashboard}</span>
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto">{children}</main>
      </div>
    </div>
  );
};
