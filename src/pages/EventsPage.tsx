import React, { useState } from 'react';
import { Calendar, Edit2, Plus, Search, Trash2, X } from 'lucide-react';
import { useApp, EventSummary } from '../contexts/AppContext';
import { PageId } from '../components/AppShell';

export const EventsPage: React.FC<{ onNavigate: (p: PageId) => void }> = ({ onNavigate }) => {
  const { events, refreshEvents, setSelectedEventId, apiFetch, can, t, lang, showToast, confirmAction } = useApp();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<EventSummary | null>(null);
  const [saving, setSaving] = useState(false);

  const [form, setForm] = useState({
    name: '',
    description: '',
    venueName: '',
    location: 'Tbilisi, Georgia',
    startAt: '2027-09-10T19:00',
    endAt: '2027-09-11T04:00',
    status: 'published',
    totalCapacity: 1000,
    estimatedAttendees: 800,
    autoAdmitOnScan: false,
    hasVip: true,
    generalQuantity: 700,
    vipQuantity: 150,
    generalPriceGel: 60,
    vipPriceGel: 180,
  });

  const openCreate = () => {
    setEditing(null);
    setForm({
      name: '',
      description: '',
      venueName: '',
      location: 'Tbilisi, Georgia',
      startAt: '2027-09-10T19:00',
      endAt: '2027-09-11T04:00',
      status: 'published',
      totalCapacity: 1000,
      estimatedAttendees: 800,
      autoAdmitOnScan: false,
      hasVip: true,
      generalQuantity: 700,
      vipQuantity: 150,
      generalPriceGel: 60,
      vipPriceGel: 180,
    });
    setModalOpen(true);
  };

  const openEdit = (ev: EventSummary) => {
    setEditing(ev);
    setForm({
      name: ev.name,
      description: ev.description || '',
      venueName: ev.venue_name,
      location: ev.location || '',
      startAt: ev.start_at.slice(0, 16),
      endAt: ev.end_at.slice(0, 16),
      status: ev.status,
      totalCapacity: ev.total_capacity,
      estimatedAttendees: ev.estimated_attendees,
      autoAdmitOnScan: ev.auto_admit_on_scan === 1,
      hasVip: ev.has_vip !== 0,
      generalQuantity: Math.round(ev.total_capacity * 0.7),
      vipQuantity: Math.round(ev.total_capacity * 0.15),
      generalPriceGel: 60,
      vipPriceGel: 180,
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editing) {
        await apiFetch(`/events/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: form.name,
            description: form.description,
            venueName: form.venueName,
            location: form.location,
            startAt: form.startAt,
            endAt: form.endAt,
            status: form.status,
            totalCapacity: form.totalCapacity,
            estimatedAttendees: form.estimatedAttendees,
            autoAdmitOnScan: form.autoAdmitOnScan,
            hasVip: form.hasVip,
          }),
        });
        showToast(lang === 'ka' ? 'ღონისძიება განახლდა' : 'Event updated', 'success');
        await refreshEvents();
        setModalOpen(false);
      } else {
        const res = await apiFetch<{ event: EventSummary }>('/events', {
          method: 'POST',
          body: JSON.stringify(form),
        });
        await refreshEvents();
        setSelectedEventId(res.event.id);
        setModalOpen(false);
        showToast(
          lang === 'ka'
            ? 'ღონისძიება, კატეგორიები, სიები და დიზაინები შეიქმნა'
            : 'Event, categories, guest lists & designs created',
          'success'
        );
        onNavigate('event-dashboard');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'შენახვა ვერ მოხერხდა', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (ev: EventSummary) => {
    confirmAction({
      title: lang === 'ka' ? 'ღონისძიების წაშლა' : 'Delete Event',
      message: `${ev.name} — ${lang === 'ka' ? 'ნამდვილად გსურთ წაშლა?' : 'Are you sure you want to delete this event?'}`,
      destructive: true,
      onConfirm: async () => {
        await apiFetch(`/events/${ev.id}`, { method: 'DELETE' });
        await refreshEvents();
        showToast(lang === 'ka' ? 'ღონისძიება წაიშალა' : 'Event deleted', 'success');
      },
    });
  };

  const filtered = events.filter((ev) => {
    const matchesSearch =
      !search.trim() ||
      ev.name.toLowerCase().includes(search.toLowerCase()) ||
      ev.venue_name.toLowerCase().includes(search.toLowerCase());
    const matchesStatus = statusFilter === 'all' || ev.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.common.search}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-sm"
            />
          </div>
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
          >
            <option value="all">{t.common.all}</option>
            {(['draft', 'published', 'active', 'completed', 'cancelled', 'archived'] as const).map((st) => (
              <option key={st} value={st}>
                {t.eventStatuses[st]}
              </option>
            ))}
          </select>
        </div>

        {can('event:create') && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-4 py-2 text-sm font-semibold text-white whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>{lang === 'ka' ? 'ახალი ღონისძიება' : 'New Event'}</span>
          </button>
        )}
      </div>

      {/* Grid of Events */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {filtered.map((ev) => (
          <div
            key={ev.id}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden flex flex-col"
          >
            <div className="h-40 bg-slate-900 relative">
              <img
                src={ev.cover_image_url || '/src/assets/images/event_summer_festival_1794512419707.jpg'}
                alt={ev.name}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="p-5 flex-1 flex flex-col justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                    {t.eventStatuses[ev.status as keyof typeof t.eventStatuses] || ev.status}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{new Date(ev.start_at).toLocaleDateString('en-GB')}</span>
                  <span aria-hidden="true">·</span>
                  <span className={ev.has_vip !== 0 ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-slate-400'}>
                    {ev.has_vip !== 0 ? (lang === 'ka' ? 'VIP ზონით' : 'VIP Enabled') : (lang === 'ka' ? 'VIP გარეშე' : 'No VIP')}
                  </span>
                </div>
                <h3 className="mt-1.5 text-lg font-bold tracking-tight">{ev.name}</h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{ev.venue_name} · {ev.location}</p>
              </div>

              <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
                <div>
                  <span className="text-slate-500 block">{lang === 'ka' ? 'ტევადობა' : 'Capacity'}</span>
                  <span className="font-semibold tabular-nums">{ev.total_capacity.toLocaleString()}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{lang === 'ka' ? 'გაცემული' : 'Issued'}</span>
                  <span className="font-semibold tabular-nums">{(ev.stats?.totalIssuedPasses || 0).toLocaleString()}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{lang === 'ka' ? 'შესული' : 'Admitted'}</span>
                  <span className="font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                    {(ev.stats?.totalPeopleAdmitted || 0).toLocaleString()}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedEventId(ev.id);
                    onNavigate('event-dashboard');
                  }}
                  className="flex-1 rounded-lg bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white py-2 px-3 text-xs font-semibold whitespace-nowrap"
                >
                  {lang === 'ka' ? 'მართვა / პანელი' : 'Manage Event'}
                </button>
                {can('event:edit') && (
                  <button
                    type="button"
                    aria-label={`Edit ${ev.name}`}
                    onClick={() => openEdit(ev)}
                    className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                )}
                {can('event:delete') && (
                  <button
                    type="button"
                    aria-label={`Delete ${ev.name}`}
                    onClick={() => handleDelete(ev)}
                    className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      {filtered.length === 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center">
          <Calendar className="w-8 h-8 mx-auto text-slate-400" />
          <p className="mt-2 text-sm text-slate-500">{t.common.noData}</p>
        </div>
      )}

      {/* Create/Edit Modal */}
      {modalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <form
            onSubmit={handleSave}
            className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">
                {editing
                  ? lang === 'ka' ? 'ღონისძიების რედაქტირება' : 'Edit Event'
                  : lang === 'ka' ? 'ახალი ღონისძიება' : 'Create Event'}
              </h3>
              <button type="button" aria-label="Close" onClick={() => setModalOpen(false)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'დასახელება' : 'Event Name'}</label>
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'სივრცე / არენა' : 'Venue'}</label>
                <input
                  required
                  value={form.venueName}
                  onChange={(e) => setForm({ ...form, venueName: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'ქალაქი / მისამართი' : 'Location'}</label>
                <input
                  value={form.location}
                  onChange={(e) => setForm({ ...form, location: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'დაწყება' : 'Start'}</label>
                <input
                  type="datetime-local"
                  required
                  value={form.startAt}
                  onChange={(e) => setForm({ ...form, startAt: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'დასრულება' : 'End'}</label>
                <input
                  type="datetime-local"
                  required
                  value={form.endAt}
                  onChange={(e) => setForm({ ...form, endAt: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'ტევადობა' : 'Total Capacity'}</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={form.totalCapacity}
                  onChange={(e) => setForm({ ...form, totalCapacity: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{t.common.status}</label>
                <select
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  {(['draft', 'published', 'active', 'completed', 'cancelled', 'archived'] as const).map((st) => (
                    <option key={st} value={st}>
                      {t.eventStatuses[st]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'აღწერა' : 'Description'}</label>
                <textarea
                  rows={2}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <label htmlFor="ev-has-vip" className="text-xs font-bold block">
                      {lang === 'ka' ? 'აქვს VIP / ბექსთეიჯ ზონა?' : 'Does this event have VIP / Backstage?'}
                    </label>
                    <p className="text-[11px] text-slate-500">
                      {form.hasVip
                        ? lang === 'ka'
                          ? 'ავტომატურად შეიქმნება VIP Lounge, VIP Entrance, VIP კატეგორია და VIP სტუმრების სია'
                          : 'Auto-creates VIP Lounge, VIP Entrance, VIP Category & VIP Guest List'
                        : lang === 'ka'
                          ? 'შეიქმნება მხოლოდ ზოგადი დასწრების ზონა, ბილეთები და მთავარი სია (VIP-ის გარეშე)'
                          : 'Creates General Admission only (no VIP zones or VIP categories)'}
                    </p>
                  </div>
                  <input
                    id="ev-has-vip"
                    type="checkbox"
                    checked={form.hasVip}
                    onChange={(e) => setForm({ ...form, hasVip: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                </div>

                {!editing && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">
                        {lang === 'ka' ? 'General რაოდენობა' : 'General Qty'}
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={form.generalQuantity}
                        onChange={(e) => setForm({ ...form, generalQuantity: Number(e.target.value) })}
                        className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">
                        {lang === 'ka' ? 'General ფასი (₾)' : 'General Price (₾)'}
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={form.generalPriceGel}
                        onChange={(e) => setForm({ ...form, generalPriceGel: Number(e.target.value) })}
                        className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono"
                      />
                    </div>
                    {form.hasVip && (
                      <>
                        <div>
                          <label className="block text-[11px] text-slate-500 mb-1">
                            {lang === 'ka' ? 'VIP რაოდენობა' : 'VIP Qty'}
                          </label>
                          <input
                            type="number"
                            min={1}
                            value={form.vipQuantity}
                            onChange={(e) => setForm({ ...form, vipQuantity: Number(e.target.value) })}
                            className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-slate-500 mb-1">
                            {lang === 'ka' ? 'VIP ფასი (₾)' : 'VIP Price (₾)'}
                          </label>
                          <input
                            type="number"
                            min={0}
                            value={form.vipPriceGel}
                            onChange={(e) => setForm({ ...form, vipPriceGel: Number(e.target.value) })}
                            className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono"
                          />
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="sm:col-span-2 flex items-center gap-2">
                <input
                  id="ev-auto-admit"
                  type="checkbox"
                  checked={form.autoAdmitOnScan}
                  onChange={(e) => setForm({ ...form, autoAdmitOnScan: e.target.checked })}
                  className="rounded border-slate-300"
                />
                <label htmlFor="ev-auto-admit" className="text-xs font-medium">
                  {t.scanner.autoAdmit}
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
              <button type="button" onClick={() => setModalOpen(false)} className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium">
                {t.common.cancel}
              </button>
              <button type="submit" disabled={saving} className="rounded-lg bg-indigo-600 hover:bg-indigo-700 px-4 py-2 text-sm font-semibold text-white">
                {saving ? t.common.loading : t.common.save}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
