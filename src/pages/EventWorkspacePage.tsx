import React, { lazy, Suspense, useState } from 'react';
import { cropImageFile } from '../lib/imageCompress';
import {
  ArrowLeft, BarChart3, CalendarDays, ChevronDown, LayoutDashboard, Link2, ListChecks, MapPin, Palette, QrCode, Settings2, Ticket, Trash2,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import type { PageId } from '../components/AppShell';
import { EventOverviewPanel, WorkspaceTab } from '../components/workspace/EventOverviewPanel';

const EventDashboardPage = lazy(() => import('./EventDashboardPage').then((m) => ({ default: m.EventDashboardPage })));
const GuestListPage = lazy(() => import('./GuestListPage').then((m) => ({ default: m.GuestListPage })));
const TicketGenerationPage = lazy(() => import('./TicketGenerationPage').then((m) => ({ default: m.TicketGenerationPage })));
const TicketCategoriesPage = lazy(() => import('./TicketCategoriesPage').then((m) => ({ default: m.TicketCategoriesPage })));
const AccessControlPage = lazy(() => import('./AccessControlPage').then((m) => ({ default: m.AccessControlPage })));
const InvitationStudioPage = lazy(() => import('./InvitationStudioPage').then((m) => ({ default: m.InvitationStudioPage })));
const InvitationGalleryPage = lazy(() => import('./InvitationGalleryPage').then((m) => ({ default: m.InvitationGalleryPage })));
const ReportsPage = lazy(() => import('./ReportsPage').then((m) => ({ default: m.ReportsPage })));
const InvitesPanel = lazy(() => import('../components/workspace/InvitesPanel').then((m) => ({ default: m.InvitesPanel })));
const EventReportPanel = lazy(() => import('../components/workspace/EventReportPanel').then((m) => ({ default: m.EventReportPanel })));

const TAB_OF: Record<string, WorkspaceTab> = {
  'event-dashboard': 'event-dashboard',
  guests: 'guests',
  tickets: 'tickets',
  invites: 'invites',
  gallery: 'design',
  studio: 'design',
  reports: 'reports',
  categories: 'setup',
  access: 'setup',
};
const PAGE_OF_TAB: Record<WorkspaceTab, PageId> = {
  'event-dashboard': 'event-dashboard',
  guests: 'guests',
  tickets: 'tickets',
  invites: 'invites',
  design: 'gallery',
  reports: 'reports',
  setup: 'categories',
};

export const EventWorkspacePage: React.FC<{ page: PageId; onNavigate: (p: PageId) => void }> = ({ page, onNavigate }) => {
  const { events, selectedEvent, selectedEventId, setSelectedEventId, can, lang, t, apiFetch, refreshEvents, refreshEventContext, showToast, confirmAction } = useApp();
  const [coverBusy, setCoverBusy] = useState(false);
  const L = (ka: string, en: string) => (lang === 'ka' ? ka : en);
  const tab = TAB_OF[page] || 'event-dashboard';
  const openTab = (next: WorkspaceTab) => onNavigate(PAGE_OF_TAB[next]);

  if (!selectedEvent) {
    return (
      <div className="surface-card p-10 text-center">
        <p className="text-sm text-slate-500">{L('აირჩიეთ ან შექმენით ღონისძიება', 'Choose or create an event')}</p>
        <button type="button" onClick={() => onNavigate('events')} className="btn-primary mt-4">{t.nav.events}</button>
      </div>
    );
  }

  const tabs: Array<{ id: WorkspaceTab; label: string; icon: React.ReactNode; show: boolean }> = [
    { id: 'event-dashboard', label: L('მიმოხილვა', 'Overview'), icon: <LayoutDashboard className="h-4 w-4" />, show: true },
    { id: 'guests', label: L('სტუმრების სია', 'Guest list'), icon: <ListChecks className="h-4 w-4" />, show: can('guest:view') },
    { id: 'tickets', label: L('ბილეთები', 'Tickets'), icon: <Ticket className="h-4 w-4" />, show: can('pass:view') },
    { id: 'invites', label: L('ინვაით ლინკი', 'Invite link'), icon: <Link2 className="h-4 w-4" />, show: can('pass:view') },
    { id: 'design', label: L('დიზაინი', 'Design'), icon: <Palette className="h-4 w-4" />, show: can('template:view') },
    { id: 'reports', label: L('რეპორტი', 'Report'), icon: <BarChart3 className="h-4 w-4" />, show: can('report:view') },
    { id: 'setup', label: L('პარამეტრები', 'Setup'), icon: <Settings2 className="h-4 w-4" />, show: can('category:view') || can('access:manage') },
  ];

  const start = new Date(selectedEvent.start_at);
  const dateLabel = Number.isNaN(start.getTime())
    ? selectedEvent.start_at
    : start.toLocaleString(lang === 'ka' ? 'ka-GE' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  const subToggle = (items: Array<{ id: PageId; label: string }>) => (
    <div className="mb-4 inline-flex rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900">
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          onClick={() => onNavigate(it.id)}
          className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${page === it.id ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'}`}
        >
          {it.label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Event header + top panel */}
      <div className="surface-card overflow-hidden">
        <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:p-5">
          <button type="button" onClick={() => onNavigate('events')} className="icon-button hidden sm:inline-flex" aria-label={t.nav.events}>
            <ArrowLeft className="h-4 w-4" />
          </button>
          <label
            title={L('ქავერის შეცვლა', 'Change cover')}
            className={`relative h-14 w-14 shrink-0 overflow-hidden rounded-xl bg-slate-100 dark:bg-slate-800 ${can('event:edit') ? 'cursor-pointer' : ''}`}
          >
            {selectedEvent.cover_image_url && <img src={selectedEvent.cover_image_url} alt="" className="h-full w-full object-cover" />}
            {can('event:edit') && (
              <>
                <span className="absolute inset-x-0 bottom-0 bg-black/55 py-0.5 text-center text-[9px] font-bold text-white">{coverBusy ? '…' : L('შეცვლა', 'Edit')}</span>
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    setCoverBusy(true);
                    try {
                      const coverImageUrl = await cropImageFile(file, 1800, 600);
                      await apiFetch(`/events/${selectedEventId}`, { method: 'PATCH', body: JSON.stringify({ coverImageUrl }) });
                      await Promise.all([refreshEvents(), refreshEventContext()]);
                      showToast(L('ქავერი შენახულია', 'Cover saved'), 'success');
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : 'Upload failed', 'error');
                    } finally {
                      setCoverBusy(false);
                    }
                  }}
                />
              </>
            )}
          </label>
          <div className="min-w-0 flex-1">
            <div className="relative inline-flex max-w-full items-center">
              <select
                value={selectedEventId}
                onChange={(e) => setSelectedEventId(e.target.value)}
                aria-label={t.common.selectEvent}
                className="max-w-full cursor-pointer appearance-none truncate bg-transparent pr-6 text-xl font-extrabold tracking-tight outline-none sm:text-2xl"
              >
                {events.map((ev) => <option key={ev.id} value={ev.id}>{ev.name}</option>)}
              </select>
              <ChevronDown className="pointer-events-none absolute right-0 h-4 w-4 text-slate-400" />
            </div>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5"><CalendarDays className="h-3.5 w-3.5" />{dateLabel}</span>
              {selectedEvent.venue_name && <span className="inline-flex items-center gap-1.5"><MapPin className="h-3.5 w-3.5" />{selectedEvent.venue_name}</span>}
              <span className="font-semibold text-emerald-600">{t.eventStatuses[selectedEvent.status as keyof typeof t.eventStatuses] || selectedEvent.status}</span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {(can('checkin:scan') || can('checkin:zone_scan')) && (
              <button type="button" onClick={() => onNavigate('checkin')} className="btn-primary hidden lg:inline-flex">
                <QrCode className="h-4 w-4" />{L('სკანერი', 'Scanner')}
              </button>
            )}
            {can('event:delete') && (
              <button
                type="button"
                aria-label={L('ღონისძიების წაშლა', 'Delete event')}
                title={L('ღონისძიების წაშლა', 'Delete event')}
                onClick={() =>
                  confirmAction({
                    title: L('ღონისძიების წაშლა', 'Delete event'),
                    message: L(
                      `„${selectedEvent.name}“ წაიშლება ყველაფერთან ერთად: ბილეთები, სტუმრები, დიზაინები, სკანირებები. ეს შეუქცევადია.`,
                      `“${selectedEvent.name}” will be deleted with everything in it: tickets, guests, designs, scans. This cannot be undone.`
                    ),
                    confirmLabel: L('წაშლა', 'Delete'),
                    destructive: true,
                    onConfirm: async () => {
                      await apiFetch(`/events/${selectedEventId}`, { method: 'DELETE' });
                      await refreshEvents();
                      showToast(L('ღონისძიება წაიშალა', 'Event deleted'), 'success');
                      onNavigate('events');
                    },
                  })
                }
                className="icon-button text-red-600 hover:border-red-200 hover:bg-red-50 dark:hover:bg-red-950/40"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Tabs stay pinned under the app header while scrolling (handy on phones). */}
      <nav
        aria-label={L('ღონისძიების მენიუ', 'Event menu')}
        className="sticky top-16 z-20 -mx-4 flex gap-1 overflow-x-auto border-y border-slate-200/80 bg-white/95 px-3 py-2 backdrop-blur-xl [scrollbar-width:none] dark:border-slate-800 dark:bg-slate-950/95 sm:-mx-6 sm:px-5 lg:mx-0 lg:rounded-2xl lg:border"
      >
          {tabs.filter((x) => x.show).map((x) => {
            const active = tab === x.id;
            return (
              <button
                key={x.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                ref={active ? (el) => { const bar = el?.parentElement; if (el && bar) bar.scrollLeft = el.offsetLeft - bar.clientWidth / 2 + el.clientWidth / 2; } : undefined}
                onClick={() => openTab(x.id)}
                className={`inline-flex shrink-0 items-center gap-2 rounded-xl px-3.5 py-2 text-[13px] font-semibold transition ${
                  active
                    ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/20'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {x.icon}{x.label}
              </button>
            );
          })}
      </nav>

      <Suspense fallback={<div className="surface-card grid min-h-48 place-items-center text-sm text-slate-500">{t.common.loading}</div>}>
        {tab === 'event-dashboard' && (
          <div className="space-y-6">
            <EventOverviewPanel onOpenTab={openTab} />
            <EventDashboardPage onNavigate={onNavigate} embedded />
          </div>
        )}
        {tab === 'guests' && <GuestListPage />}
        {tab === 'tickets' && <TicketGenerationPage />}
        {tab === 'invites' && <InvitesPanel />}
        {tab === 'design' && (
          <>
            {subToggle([
              { id: 'gallery', label: L('მზა დიზაინები', 'Designs') },
              { id: 'studio', label: L('რედაქტორი', 'Editor') },
            ])}
            {page === 'studio' ? <InvitationStudioPage /> : <InvitationGalleryPage />}
          </>
        )}
        {tab === 'reports' && (
          <div className="space-y-6">
            <EventReportPanel />
            <ReportsPage />
          </div>
        )}
        {tab === 'setup' && (
          <>
            {subToggle([
              ...(can('category:view') ? [{ id: 'categories' as PageId, label: L('ბილეთის ტიპები', 'Ticket types') }] : []),
              ...(can('access:manage') ? [{ id: 'access' as PageId, label: L('VIP, ზონები, შესასვლელები', 'VIP, zones, gates') }] : []),
            ])}
            {page === 'access' ? <AccessControlPage /> : <TicketCategoriesPage />}
          </>
        )}
      </Suspense>
    </div>
  );
};
