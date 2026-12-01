import React, { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  Crown,
  LayoutDashboard,
  Palette,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Ticket,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { splitFullName } from '../lib/phone';
import { PageId } from '../components/AppShell';
import { InvitationTemplate } from '../lib/invitationRenderer';
import { TicketDesignGenerator } from '../components/TicketDesignGenerator';
import { TemplateLiveThumb } from '../components/TemplateLiveThumb';
import { PassDesignPreviewModal } from '../components/PassDesignPreviewModal';
import { num } from '../lib/num';

type EventTab = 'overview' | 'tickets' | 'guests' | 'designs';

/**
 * `embedded` renders only the live overview (KPIs, charts, gates, zones) so the
 * event workspace can show it under its own top panel.
 */
export const EventDashboardPage: React.FC<{ onNavigate: (p: PageId) => void; embedded?: boolean }> = ({ onNavigate, embedded = false }) => {
  const {
    selectedEvent,
    selectedEventId,
    liveStats: contextStats,
    refreshEventContext,
    refreshEvents,
    apiFetch,
    lang,
    t,
    can,
    showToast,
    confirmAction,
    setStudioTemplateId,
  } = useApp();

  const [activeTab, setActiveTab] = useState<EventTab>('overview');
  // Charts need the full breakdown; the shared context only carries light counts.
  const [liveStats, setFullStats] = useState<Record<string, unknown> | null>(null);
  useEffect(() => {
    if (!selectedEventId) return;
    let alive = true;
    const load = () =>
      apiFetch<{ stats: Record<string, unknown> }>(`/events/${selectedEventId}/stats`)
        .then((r) => alive && setFullStats(r.stats))
        .catch(() => alive && setFullStats((prev) => prev || contextStats));
    load();
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), 120_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEventId, apiFetch]);
  const [preferredTemplateId, setPreferredTemplateId] = useState<string>('');

  const [categories, setCategories] = useState<Array<Record<string, any>>>([]);
  const [templates, setTemplates] = useState<InvitationTemplate[]>([]);
  const [guestLists, setGuestLists] = useState<Array<Record<string, any>>>([]);
  const [passes, setPasses] = useState<Array<Record<string, any>>>([]);
  const [guests, setGuests] = useState<Array<Record<string, any>>>([]);

  const [guestSearch, setGuestSearch] = useState('');
  const [selectedListId, setSelectedListId] = useState('');
  const [vipFilter, setVipFilter] = useState(false);

  const [previewPass, setPreviewPass] = useState<Record<string, any> | null>(null);
  const [togglingVip, setTogglingVip] = useState(false);
  const [restoringDesigns, setRestoringDesigns] = useState(false);

  // Quick Add List inside event
  const [newListName, setNewListName] = useState('');
  const [creatingList, setCreatingList] = useState(false);

  // Quick Add Guest modal inside event
  const [guestModalOpen, setGuestModalOpen] = useState(false);
  const [guestForm, setGuestForm] = useState({
    firstName: '',
    lastName: '',
    phone: '',
    company: '',
    guestListId: '',
    categoryId: '',
    allowedAttendees: 1,
    isVip: false,
    issueQrImmediately: true,
  });

  const loadWorkspace = useCallback(async () => {
    if (!selectedEventId) return;
    try {
      const [catRes, tplRes, glRes, passRes] = await Promise.all([
        apiFetch<{ categories: Array<Record<string, any>> }>(`/events/${selectedEventId}/categories`),
        apiFetch<{ templates: InvitationTemplate[] }>(`/events/${selectedEventId}/templates`),
        apiFetch<{ guestLists: Array<Record<string, any>> }>(`/events/${selectedEventId}/guest-lists`),
        apiFetch<{ passes: Array<Record<string, any>> }>(`/events/${selectedEventId}/passes`),
      ]);
      setCategories(catRes.categories);
      setTemplates(tplRes.templates);
      setGuestLists(glRes.guestLists);
      setPasses(passRes.passes);
    } catch {
      // handled cleanly if role lacks certain endpoints
    }
  }, [selectedEventId, apiFetch]);

  const loadEventGuests = useCallback(async () => {
    if (!selectedEventId || !can('guest:view')) return;
    try {
      const params = new URLSearchParams({ pageSize: '100' });
      if (guestSearch.trim()) params.set('q', guestSearch.trim());
      if (selectedListId) params.set('listId', selectedListId);
      if (vipFilter) params.set('vipOnly', 'true');
      const res = await apiFetch<{ guests: Array<Record<string, any>> }>(
        `/events/${selectedEventId}/guests?${params.toString()}`
      );
      setGuests(res.guests);
    } catch {
      // ignore if restricted
    }
  }, [selectedEventId, guestSearch, selectedListId, vipFilter, apiFetch, can]);

  useEffect(() => {
    setSelectedListId('');
    setPreferredTemplateId('');
    loadWorkspace();
  }, [selectedEventId, loadWorkspace]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadEventGuests();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadEventGuests]);

  if (!selectedEvent || !liveStats) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500">
        {t.common.loading}
      </div>
    );
  }

  const s = liveStats as any;
  const pct = s.totalCapacity > 0 ? Math.min(100, Math.round((s.totalPeopleAdmitted / s.totalCapacity) * 100)) : 0;
  const maxHourly = Math.max(1, ...(s.byHour || []).map((h: any) => Number(h.people_admitted || 0)));
  const hasVip = selectedEvent.has_vip !== 0;

  const handleToggleEventVip = async () => {
    if (!can('event:edit')) return;
    setTogglingVip(true);
    try {
      const nextVip = !hasVip;
      await apiFetch(`/events/${selectedEvent.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ hasVip: nextVip }),
      });
      showToast(
        lang === 'ka'
          ? nextVip
            ? 'VIP ზონა, კატეგორია და სია გააქტიურდა'
            : 'VIP სტატუსი გამოირთო'
          : nextVip
            ? 'VIP zone, category & guest list enabled'
            : 'VIP status disabled',
        'success'
      );
      await Promise.all([refreshEventContext(), refreshEvents(), loadWorkspace()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update VIP setting', 'error');
    } finally {
      setTogglingVip(false);
    }
  };

  const handleRestoreDefaults = async () => {
    if (!selectedEventId) return;
    setRestoringDesigns(true);
    try {
      const res = await apiFetch<{ added: number; templates: InvitationTemplate[] }>(
        `/events/${selectedEventId}/templates/restore-defaults`,
        { method: 'POST' }
      );
      setTemplates(res.templates);
      showToast(
        lang === 'ka'
          ? res.added > 0
            ? `დაემატა ${res.added} ორიგინალური დიზაინი`
            : 'ყველა სტანდარტული დიზაინი უკვე არსებობს'
          : res.added > 0
            ? `Added ${res.added} original designs`
            : 'All default designs are already present',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to restore designs', 'error');
    } finally {
      setRestoringDesigns(false);
    }
  };

  const handleCreateGuestList = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newListName.trim() || !selectedEventId) return;
    setCreatingList(true);
    try {
      const res = await apiFetch<{ guestList: Record<string, any> }>(`/events/${selectedEventId}/guest-lists`, {
        method: 'POST',
        body: JSON.stringify({
          name: newListName.trim(),
          defaultCategoryId: categories[0]?.id || null,
        }),
      });
      setNewListName('');
      setSelectedListId(String(res.guestList.id));
      showToast(lang === 'ka' ? 'სია შეიქმნა' : 'Guest list created', 'success');
      await loadWorkspace();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create list', 'error');
    } finally {
      setCreatingList(false);
    }
  };

  const openQuickGuestModal = () => {
    const defaultCat = categories[0]?.id || '';
    setGuestForm({
      firstName: '',
      lastName: '',
      phone: '',
      company: '',
      guestListId: selectedListId || guestLists[0]?.id || '',
      categoryId: String(defaultCat),
      allowedAttendees: 1,
      isVip: false,
      issueQrImmediately: true,
    });
    setGuestModalOpen(true);
  };

  const handleQuickCreateGuest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId) return;
    try {
      await apiFetch(`/events/${selectedEventId}/guests`, {
        method: 'POST',
        body: JSON.stringify({ ...guestForm, ...splitFullName(guestForm.firstName) }),
      });
      setGuestModalOpen(false);
      showToast(lang === 'ka' ? 'სტუმარი დაემატა ივენთის სიაში' : 'Guest added to event list', 'success');
      await Promise.all([loadEventGuests(), loadWorkspace(), refreshEventContext()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to add guest', 'error');
    }
  };

  const handleRevokePass = (p: Record<string, any>) => {
    confirmAction({
      title: lang === 'ka' ? 'ბილეთის გაუქმება' : 'Revoke Pass',
      message: `${p.ticket_number} (${p.guest_name || (lang === 'ka' ? 'უსახელო' : 'Unnamed')})`,
      destructive: true,
      onConfirm: async () => {
        await apiFetch(`/events/${selectedEventId}/passes/${p.id}/revoke`, {
          method: 'POST',
          body: JSON.stringify({ reason: 'Revoked from event workspace' }),
        });
        showToast(lang === 'ka' ? 'ბილეთი გაუქმდა' : 'Pass revoked', 'success');
        await Promise.all([loadWorkspace(), refreshEventContext()]);
      },
    });
  };

  const tabBtn = (id: EventTab, label: string, icon: React.ReactNode, count?: number) => {
    const active = activeTab === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => setActiveTab(id)}
        className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
          active
            ? 'bg-indigo-600 text-white shadow-sm'
            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
        }`}
      >
        {icon}
        <span>{label}</span>
        {typeof count === 'number' && (
          <span
            className={`font-mono tabular-nums text-[11px] ${
              active ? 'text-indigo-100' : 'text-slate-400'
            }`}
          >
            ({count})
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="space-y-6">
      {!embedded && (<>
      {/* Event Header + In-Event Navigation Tabs */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                {t.eventStatuses[selectedEvent.status as keyof typeof t.eventStatuses] || selectedEvent.status}
              </span>
              <span aria-hidden="true">·</span>
              <span>{selectedEvent.venue_name}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {new Date(selectedEvent.start_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
              </span>
              <span aria-hidden="true">·</span>
              <span className={`font-semibold ${hasVip ? 'text-amber-600 dark:text-amber-400' : 'text-slate-500'}`}>
                {hasVip
                  ? lang === 'ka'
                    ? 'VIP ზონით'
                    : 'VIP Enabled'
                  : lang === 'ka'
                    ? 'VIP გარეშე'
                    : 'No VIP'}
              </span>
            </div>
            <h2 className="mt-1 text-2xl font-bold tracking-tight">{selectedEvent.name}</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {can('event:edit') && (
              <button
                type="button"
                disabled={togglingVip}
                onClick={handleToggleEventVip}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold whitespace-nowrap ${
                  hasVip
                    ? 'border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Crown className="w-3.5 h-3.5" />
                <span>
                  {hasVip
                    ? lang === 'ka'
                      ? 'VIP აქტიურია'
                      : 'VIP Active'
                    : lang === 'ka'
                      ? 'VIP-ის დამატება'
                      : 'Enable VIP'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                refreshEventContext();
                loadWorkspace();
                loadEventGuests();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{lang === 'ka' ? 'განახლება' : 'Refresh'}</span>
            </button>
            {can('checkin:scan') && (
              <button
                type="button"
                onClick={() => onNavigate('checkin')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
              >
                <QrCode className="w-3.5 h-3.5" />
                <span>{t.nav.checkin}</span>
              </button>
            )}
          </div>
        </div>

        {/* Unified In-Event Workspace Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 pt-4 border-t border-slate-100 dark:border-slate-800">
          {tabBtn('overview', lang === 'ka' ? 'მიმოხილვა' : 'Overview', <LayoutDashboard className="w-3.5 h-3.5" />)}
          {can('pass:issue') &&
            tabBtn(
              'tickets',
              lang === 'ka' ? 'ბილეთები და დიზაინი' : 'Tickets & Design',
              <Ticket className="w-3.5 h-3.5" />,
              passes.length
            )}
          {can('guest:view') &&
            tabBtn(
              'guests',
              lang === 'ka' ? 'ამ ივენთის სია' : 'Event Guest List',
              <Users className="w-3.5 h-3.5" />,
              guests.length
            )}
          {tabBtn(
            'designs',
            lang === 'ka' ? 'დიზაინები' : 'Designs',
            <Palette className="w-3.5 h-3.5" />,
            templates.length
          )}
        </div>
      </div>
      </>)}

      {/* TAB 1: OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          {!embedded && (<>
          {/* Quick In-Event Action Strip */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {can('pass:issue') && (
              <button
                type="button"
                onClick={() => setActiveTab('tickets')}
                className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 hover:border-indigo-400 transition-colors"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                    {lang === 'ka' ? 'ბილეთის გაცემა' : 'Issue Tickets'}
                  </span>
                  <Ticket className="w-4 h-4 text-indigo-500" />
                </div>
                <p className="mt-1.5 text-sm font-bold">
                  {lang === 'ka' ? 'დაუგენერირე სტუმარს N ბილეთი' : 'Generate N Designed Passes'}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {lang === 'ka' ? 'არჩეული დიზაინით · PNG, PDF, ZIP' : 'Rendered on design · PNG, PDF, ZIP'}
                </p>
              </button>
            )}

            {can('guest:view') && (
              <button
                type="button"
                onClick={() => setActiveTab('guests')}
                className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 hover:border-indigo-400 transition-colors"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                    {lang === 'ka' ? 'ივენთის სტუმრები' : 'Event Lists'}
                  </span>
                  <Users className="w-4 h-4 text-emerald-500" />
                </div>
                <p className="mt-1.5 text-sm font-bold tabular-nums">
                  {guestLists.length} {lang === 'ka' ? 'სია' : 'Lists'} · {guests.length} {lang === 'ka' ? 'სტუმარი' : 'Guests'}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {lang === 'ka' ? 'დამატება და ძიება პირდაპირ ივენთში' : 'Manage lists directly in this event'}
                </p>
              </button>
            )}

            <button
              type="button"
              onClick={() => setActiveTab('designs')}
              className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 hover:border-indigo-400 transition-colors"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-amber-600 dark:text-amber-400">
                  {lang === 'ka' ? 'მოსაწვევების სტუდია' : 'Design Templates'}
                </span>
                <Palette className="w-4 h-4 text-amber-500" />
              </div>
              <p className="mt-1.5 text-sm font-bold tabular-nums">
                {templates.length} {lang === 'ka' ? 'ორიგინალური დიზაინი' : 'Original Designs'}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {hasVip
                  ? lang === 'ka'
                    ? 'VIP და სტანდარტული ბილეთების შაბლონები'
                    : 'VIP & General ticket templates ready'
                  : lang === 'ka'
                    ? 'სტანდარტული ბილეთების შაბლონები'
                    : 'General pass templates ready'}
              </p>
            </button>
          </div>
          </>)}

          {/* Attendance Progress Bar */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3">
            <div className="flex items-center justify-between text-sm">
              <span className="font-semibold">
                {lang === 'ka' ? 'ღონისძიების დასწრების პროგრესი' : 'Live Attendance Progress'}
              </span>
              <span className="font-mono tabular-nums font-semibold">
                {Number(s.totalPeopleAdmitted).toLocaleString()} / {Number(s.totalCapacity).toLocaleString()} ({pct}%)
              </span>
            </div>
            <div className="w-full h-3 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div className="h-full bg-emerald-600 transition-all duration-300" style={{ width: `${pct}%` }} />
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-500 dark:text-slate-400 pt-1">
              <span>
                {lang === 'ka' ? 'დარჩენილი ადგილი:' : 'Remaining capacity:'}{' '}
                <strong className="text-slate-900 dark:text-slate-100 tabular-nums">
                  {Number(s.remainingCapacity).toLocaleString()}
                </strong>
              </span>
              <span>
                {lang === 'ka' ? 'მოსალოდნელი დაშვებები:' : 'Expected allowances:'}{' '}
                <strong className="text-slate-900 dark:text-slate-100 tabular-nums">
                  {Number(s.totalExpectedAttendees).toLocaleString()}
                </strong>
              </span>
              <span>
                {lang === 'ka' ? 'დარჩენილი ბილეთების დაშვება:' : 'Remaining pass allowances:'}{' '}
                <strong className="text-slate-900 dark:text-slate-100 tabular-nums">
                  {Number(s.remainingAdmissionAllowances).toLocaleString()}
                </strong>
              </span>
            </div>
          </div>

          {/* Primary KPI Grid */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {lang === 'ka' ? 'შესული ადამიანები' : 'People Admitted'}
              </p>
              <p className="mt-1.5 text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                {Number(s.totalPeopleAdmitted).toLocaleString()}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {lang === 'ka' ? 'უნიკალური გამოყენებული ბილეთი' : 'Unique Passes Used'}
              </p>
              <p className="mt-1.5 text-2xl font-bold tabular-nums">
                {Number(s.uniquePassesUsed).toLocaleString()} / {Number(s.totalIssuedPasses).toLocaleString()}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {lang === 'ka' ? 'QR vs ხელით შეშვება' : 'QR vs Manual Entry'}
              </p>
              <p className="mt-1.5 text-lg font-bold tabular-nums">
                <span className="text-indigo-600 dark:text-indigo-400">{s.qrAdmissions} QR</span>
                <span className="mx-1.5 text-slate-400">/</span>
                <span>
                  {s.manualAdmissions} {lang === 'ka' ? 'სიით' : 'List'}
                </span>
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {lang === 'ka' ? 'უარყოფილი / არავალიდური მცდელობა' : 'Denied / Invalid Scans'}
              </p>
              <p className="mt-1.5 text-2xl font-bold tabular-nums text-red-600 dark:text-red-400">
                {Number(s.invalidScanAttempts + s.deniedEntries + s.revokedPassAttempts)}
              </p>
            </div>
          </div>

          {/* Category Breakdown + Hourly Chart */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <h3 className="text-sm font-semibold">
                  {lang === 'ka' ? 'დასწრება კატეგორიების მიხედვით' : 'Attendance by Category'}
                </h3>
                <Users className="w-4 h-4 text-slate-400" />
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-950/50 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-4 py-2.5">{lang === 'ka' ? 'კატეგორია' : 'Category'}</th>
                      <th className="px-4 py-2.5 text-right">{lang === 'ka' ? 'ლიმიტი' : 'Allocated'}</th>
                      <th className="px-4 py-2.5 text-right">{lang === 'ka' ? 'გაცემული' : 'Issued'}</th>
                      <th className="px-4 py-2.5 text-right">{lang === 'ka' ? 'დარჩენილი' : 'Available'}</th>
                      <th className="px-4 py-2.5 text-right">{lang === 'ka' ? 'შესული' : 'Checked-in'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(s.byCategory || []).map((c: any) => (
                      <tr key={c.id}>
                        <td className="px-4 py-2.5 font-medium flex items-center gap-2">
                          <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: c.color }} />
                          <span>{c.name}</span>
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums">{c.totalQuantity.toLocaleString()}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums">{c.issuedCount.toLocaleString()}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums">{c.remainingCount.toLocaleString()}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                          {c.checkedInPeople.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between">
              <h3 className="text-sm font-semibold mb-4">
                {lang === 'ka' ? 'შესვლების დინამიკა საათების მიხედვით' : 'Entries Over Time'}
              </h3>
              {(s.byHour || []).length === 0 ? (
                <p className="text-xs text-slate-500 py-8 text-center">{t.common.noData}</p>
              ) : (
                <div className="space-y-2.5">
                  {(s.byHour || []).map((h: any) => {
                    const w = Math.max(4, Math.round((Number(h.people_admitted) / maxHourly) * 100));
                    return (
                      <div key={h.hour_bucket} className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="font-mono text-slate-500">{h.hour_bucket.slice(11)}</span>
                          <span className="font-mono font-semibold tabular-nums">{h.people_admitted}</span>
                        </div>
                        <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div className="h-full bg-indigo-600 rounded-full" style={{ width: `${w}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Gates, Staff, & Zone Activity */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <h3 className="text-sm font-semibold mb-3">
                {lang === 'ka' ? 'შესვლა გეითების მიხედვით' : 'Admissions by Gate'}
              </h3>
              <div className="space-y-2 text-xs">
                {(s.byGate || []).length === 0 && <p className="text-slate-500">{t.common.noData}</p>}
                {(s.byGate || []).map((g: any) => (
                  <div
                    key={g.gate_id}
                    className="flex items-center justify-between py-1.5 border-b border-slate-100 dark:border-slate-800 last:border-0"
                  >
                    <span className="truncate pr-2">{g.gate_name}</span>
                    <span className="font-mono font-semibold tabular-nums">{g.people_admitted}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-slate-400" />
                <span>{lang === 'ka' ? 'ოპერატორების აქტივობა' : 'Staff Check-ins'}</span>
              </h3>
              <div className="space-y-2 text-xs">
                {(s.byOperator || []).length === 0 && <p className="text-slate-500">{t.common.noData}</p>}
                {(s.byOperator || []).map((op: any) => (
                  <div
                    key={op.operator_id}
                    className="flex items-center justify-between py-1.5 border-b border-slate-100 dark:border-slate-800 last:border-0"
                  >
                    <span className="truncate pr-2">{op.operator_name}</span>
                    <span className="font-mono font-semibold tabular-nums">{op.people_admitted}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-amber-500" />
                <span>{lang === 'ka' ? 'ზონების აქტივობა' : 'Access Zone Checkpoints'}</span>
              </h3>
              <div className="space-y-2 text-xs">
                {(s.zoneActivity || []).length === 0 && <p className="text-slate-500">{t.common.noData}</p>}
                {(s.zoneActivity || []).map((z: any) => (
                  <div
                    key={z.zoneId}
                    className="flex items-center justify-between py-1.5 border-b border-slate-100 dark:border-slate-800 last:border-0"
                  >
                    <div>
                      <span className="font-medium block">{z.zoneName}</span>
                      <span className="text-slate-500">
                        {lang === 'ka'
                          ? `შემოსვლა: ${z.entries} · უარი: ${z.denied}`
                          : `Entries: ${z.entries} · Denied: ${z.denied}`}
                      </span>
                    </div>
                    <span className="font-mono font-semibold tabular-nums">
                      {z.currentOccupancy} / {z.capacity}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: IN-EVENT TICKET & DESIGN GENERATOR */}
      {activeTab === 'tickets' && (
        <div className="space-y-6">
          <TicketDesignGenerator
            categories={categories}
            templates={templates}
            guestLists={guestLists}
            preferredTemplateId={preferredTemplateId}
            onGenerated={async () => {
              await Promise.all([loadWorkspace(), loadEventGuests()]);
            }}
          />

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                {lang === 'ka' ? 'ამ ივენთის ბილეთები' : 'Event Passes'} ({passes.length})
              </h3>
              <button
                type="button"
                onClick={() => onNavigate('tickets')}
                className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                {lang === 'ka' ? 'სრული პარტიული გენერაცია →' : 'Batch Pass Console →'}
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">{lang === 'ka' ? 'ბილეთის #' : 'Ticket #'}</th>
                    <th className="px-4 py-3">{lang === 'ka' ? 'კატეგორია' : 'Category'}</th>
                    <th className="px-4 py-3">{lang === 'ka' ? 'სტუმარი' : 'Guest'}</th>
                    <th className="px-4 py-3 text-right">{lang === 'ka' ? 'დაშვება' : 'Admissions'}</th>
                    <th className="px-4 py-3 text-right">{t.common.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {passes.slice(0, 40).map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3 font-mono font-semibold">{p.ticket_number}</td>
                      <td className="px-4 py-3">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: p.category_color }} />
                          <span>{p.category_name}</span>
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        {p.guest_name || (
                          <span className="text-slate-400">{lang === 'ka' ? 'უსახელო' : 'Unnamed'}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {p.used_admissions} / {p.allowed_admissions}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {p.has_qr === 1 && (
                            <button
                              type="button"
                              onClick={() => setPreviewPass(p)}
                              className="inline-flex items-center gap-1 rounded border border-indigo-200 dark:border-indigo-900 bg-indigo-50/70 dark:bg-indigo-950/30 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100"
                            >
                              <Sparkles className="w-3 h-3" />
                              <span>{lang === 'ka' ? 'დიზაინი / PNG' : 'Design / PNG'}</span>
                            </button>
                          )}
                          {p.status === 'active' && can('pass:revoke') && (
                            <button
                              type="button"
                              title={lang === 'ka' ? 'გაუქმება' : 'Revoke'}
                              onClick={() => handleRevokePass(p)}
                              className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                            >
                              <Ban className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {passes.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                        {lang === 'ka'
                          ? 'ამ ივენთზე ბილეთები ჯერ არ გაცემულა — შექმენით ზემოთ მოცემული ფორმით'
                          : 'No passes issued yet — generate designed passes above'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: THIS EVENT'S GUEST LIST */}
      {activeTab === 'guests' && (
        <div className="space-y-5">
          {/* Lists Bar + Quick New List */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold">
                  {lang === 'ka' ? `${selectedEvent.name} — სტუმრების სიები` : `${selectedEvent.name} — Guest Lists`}
                </h3>
                <p className="text-xs text-slate-500">
                  {lang === 'ka'
                    ? 'მართეთ კონკრეტული ივენთის სიები, დაამატეთ სტუმრები და შექმენით მათთვის QR ბილეთები'
                    : 'Create lists and manage guests directly inside this event'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {can('guest:create') && (
                  <button
                    type="button"
                    onClick={openQuickGuestModal}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{lang === 'ka' ? 'სტუმრის დამატება' : 'Add Guest'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onNavigate('guests')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <span>{lang === 'ka' ? 'Excel / CSV იმპორტი' : 'Excel / CSV Import'}</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedListId('')}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  !selectedListId
                    ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                    : 'border-slate-200 dark:border-slate-700'
                }`}
              >
                {lang === 'ka' ? 'ყველა სია' : 'All Lists'}
              </button>
              {guestLists.map((gl) => (
                <button
                  key={gl.id}
                  type="button"
                  onClick={() => setSelectedListId(String(gl.id))}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                    selectedListId === gl.id
                      ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                      : 'border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {gl.name}
                </button>
              ))}

              {can('guest:create') && (
                <form onSubmit={handleCreateGuestList} className="flex items-center gap-1.5 ml-auto">
                  <input
                    value={newListName}
                    onChange={(e) => setNewListName(e.target.value)}
                    placeholder={lang === 'ka' ? 'ახალი სიის სახელი...' : 'New list name...'}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs w-44"
                  />
                  <button
                    type="submit"
                    disabled={creatingList || !newListName.trim()}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                  >
                    + {lang === 'ka' ? 'სია' : 'List'}
                  </button>
                </form>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  value={guestSearch}
                  onChange={(e) => setGuestSearch(e.target.value)}
                  placeholder={lang === 'ka' ? 'ძებნა სახელით, ტელეფონით, ბილეთით...' : 'Search by name, phone, ticket #...'}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-9 pr-3 py-2 text-xs"
                />
              </div>
              {hasVip && (
                <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={vipFilter}
                    onChange={(e) => setVipFilter(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  <span>{lang === 'ka' ? 'მხოლოდ VIP სტუმრები' : 'VIP only'}</span>
                </label>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">{lang === 'ka' ? 'სტუმარი' : 'Guest'}</th>
                    <th className="px-4 py-3">{lang === 'ka' ? 'სია' : 'List'}</th>
                    <th className="px-4 py-3">{lang === 'ka' ? 'კატეგორია' : 'Category'}</th>
                    <th className="px-4 py-3">{lang === 'ka' ? 'ბილეთი / QR' : 'Ticket / QR'}</th>
                    <th className="px-4 py-3 text-right">{t.common.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {guests.map((g) => (
                    <tr key={g.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3">
                        <div className="font-semibold flex items-center gap-1.5">
                          <span>{g.full_name}</span>
                          {g.is_vip === 1 && <Crown className="w-3.5 h-3.5 text-amber-500" />}
                        </div>
                        {g.phone && <div className="text-slate-400 font-mono text-[11px]">{g.phone}</div>}
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{g.guest_list_name || '—'}</td>
                      <td className="px-4 py-3">{g.category_name || '—'}</td>
                      <td className="px-4 py-3 font-mono">{g.ticket_number || '—'}</td>
                      <td className="px-4 py-3 text-right">
                        {g.pass_id ? (
                          <button
                            type="button"
                            onClick={() => {
                              const foundPass = passes.find((p) => p.id === g.pass_id);
                              if (foundPass) setPreviewPass(foundPass);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-indigo-200 dark:border-indigo-900 bg-indigo-50/70 dark:bg-indigo-950/30 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300"
                          >
                            <Sparkles className="w-3 h-3" />
                            <span>{lang === 'ka' ? 'ბილეთის ნახვა' : 'View Ticket'}</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setActiveTab('tickets')}
                            className="text-xs text-indigo-600 hover:underline"
                          >
                            {lang === 'ka' ? 'ბილეთის გაცემა' : 'Issue pass'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {guests.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                        {lang === 'ka' ? 'ამ ივენთის სიაში სტუმრები არ არიან' : 'No guests found for this event'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: EVENT DESIGNS */}
      {activeTab === 'designs' && (
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold">
                {lang === 'ka' ? 'ამ ივენთის მოსაწვევებისა და ბილეთების დიზაინები' : 'Event Ticket & Invitation Designs'}
              </h3>
              <p className="text-xs text-slate-500">
                {lang === 'ka'
                  ? 'აირჩიეთ დიზაინი ბილეთების გენერაციისთვის ან შეცვალეთ იგი მოსაწვევების სტუდიაში'
                  : 'Select a design to generate tickets or customize it inside Invitation Studio'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {can('template:manage') && (
                <button
                  type="button"
                  disabled={restoringDesigns}
                  onClick={handleRestoreDefaults}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                  <span>{lang === 'ka' ? 'სტანდარტული დიზაინების დამატება' : 'Add Original Presets'}</span>
                </button>
              )}
              {can('template:manage') && (
                <button
                  type="button"
                  onClick={() => {
                    setStudioTemplateId('');
                    onNavigate('studio');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap"
                >
                  <Palette className="w-3.5 h-3.5" />
                  <span>{lang === 'ka' ? 'სტუდიაში გახსნა' : 'Open Studio'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col justify-between gap-4"
              >
                <div className="rounded-lg bg-slate-100 dark:bg-slate-950 p-3 flex items-center justify-center min-h-[220px]">
                  <TemplateLiveThumb
                    template={tpl}
                    pass={{
                      event_name: selectedEvent.name,
                      venue_name: selectedEvent.venue_name,
                      start_at: selectedEvent.start_at,
                      guest_name: 'გიორგი ბერიძე',
                      category_name: hasVip ? 'VIP Invitation' : 'Regular Invitation',
                      allowed_admissions: 2,
                    }}
                    className="max-h-56 w-auto rounded shadow-md"
                  />
                </div>
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-bold truncate">{tpl.name}</h4>
                    <span className="text-[11px] font-mono text-slate-400">
                      {tpl.width}×{tpl.height}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {can('pass:issue') && (
                      <button
                        type="button"
                        onClick={() => {
                          setPreferredTemplateId(tpl.id);
                          setActiveTab('tickets');
                        }}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 py-2 px-3 text-xs font-semibold text-white whitespace-nowrap"
                      >
                        <Ticket className="w-3.5 h-3.5" />
                        <span>{lang === 'ka' ? 'ბილეთის შექმნა' : 'Use Design'}</span>
                      </button>
                    )}
                    {can('template:manage') && (
                      <button
                        type="button"
                        onClick={() => {
                          setStudioTemplateId(tpl.id);
                          onNavigate('studio');
                        }}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 py-2 px-3 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                      >
                        <Palette className="w-3.5 h-3.5" />
                        <span>{lang === 'ka' ? 'რედაქტირება' : 'Edit'}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Quick Add Guest Modal inside Event */}
      {guestModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleQuickCreateGuest}
            className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">
                {lang === 'ka' ? 'სტუმრის დამატება ივენთის სიაში' : 'Add Guest to Event List'}
              </h3>
              <button type="button" onClick={() => setGuestModalOpen(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'სახელი და გვარი *' : 'Full name *'}</label>
                <input
                  required
                  value={guestForm.firstName}
                  onChange={(e) => setGuestForm({ ...guestForm, firstName: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'ტელეფონი' : 'Phone'}</label>
                <input
                  value={guestForm.phone}
                  onChange={(e) => setGuestForm({ ...guestForm, phone: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'პერსონა' : 'Allowances'}</label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={guestForm.allowedAttendees}
                  onChange={(e) => setGuestForm({ ...guestForm, allowedAttendees: num(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'სია' : 'Guest List'}</label>
                <select
                  value={guestForm.guestListId}
                  onChange={(e) => setGuestForm({ ...guestForm, guestListId: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  {guestLists.map((gl) => (
                    <option key={gl.id} value={gl.id}>
                      {gl.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'კატეგორია' : 'Category'}</label>
                <select
                  value={guestForm.categoryId}
                  onChange={(e) => setGuestForm({ ...guestForm, categoryId: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs">
              {hasVip && (
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={guestForm.isVip}
                    onChange={(e) => setGuestForm({ ...guestForm, isVip: e.target.checked })}
                  />
                  <span>{lang === 'ka' ? 'VIP სტუმარი' : 'VIP Guest'}</span>
                </label>
              )}
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={guestForm.issueQrImmediately}
                  onChange={(e) => setGuestForm({ ...guestForm, issueQrImmediately: e.target.checked })}
                />
                <span>{lang === 'ka' ? 'მაშინვე QR ბილეთის შექმნა' : 'Issue QR ticket immediately'}</span>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setGuestModalOpen(false)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs"
              >
                {t.common.cancel}
              </button>
              <button type="submit" className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white">
                {t.common.save}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Designed Pass Preview & Download Modal */}
      <PassDesignPreviewModal pass={previewPass} templates={templates} onClose={() => setPreviewPass(null)} />
    </div>
  );
};
