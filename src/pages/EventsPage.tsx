import React, { useEffect, useState } from 'react';
import { Calendar, Edit2, LoaderCircle, MapPin, Plus, Search, Sparkles, Trash2, X } from 'lucide-react';
import { useApp, EventSummary } from '../contexts/AppContext';
import { cropImageFile } from '../lib/imageCompress';
import { PageId } from '../components/AppShell';
import { num } from '../lib/num';

export const EventsPage: React.FC<{ onNavigate: (p: PageId) => void }> = ({ onNavigate }) => {
  const { events, refreshEvents, setSelectedEventId, apiFetch, can, t, lang, showToast, confirmAction } = useApp();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<EventSummary | null>(null);
  const [saving, setSaving] = useState(false);
  const [aiBrief, setAiBrief] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiAvailable, setAiAvailable] = useState<boolean | null>(null);
  const [coverUploading, setCoverUploading] = useState(false);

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
    coverImageUrl: '',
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
      coverImageUrl: '',
    });
    setAiBrief('');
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
      coverImageUrl: ev.cover_image_url || '',
    });
    setAiBrief('');
    setModalOpen(true);
  };

  useEffect(() => {
    if (!modalOpen) return;
    apiFetch<{ configured: boolean }>('/ai/status')
      .then((result) => setAiAvailable(result.configured))
      .catch(() => setAiAvailable(false));
  }, [apiFetch, modalOpen]);

  const handleAiDraft = async () => {
    if (aiBrief.trim().length < 10 || aiLoading) return;
    setAiLoading(true);
    try {
      const result = await apiFetch<{
        draft: {
          name: string;
          description: string;
          venueName: string;
          location: string;
          totalCapacity: number;
          estimatedAttendees: number;
          hasVip: boolean;
          generalQuantity: number;
          vipQuantity: number;
          generalPriceGel: number;
          vipPriceGel: number;
        };
      }>('/ai/event-draft', {
        method: 'POST',
        body: JSON.stringify({
          brief: aiBrief.trim(),
          language: lang,
          current: {
            name: form.name,
            description: form.description,
            venueName: form.venueName,
            location: form.location,
            totalCapacity: form.totalCapacity,
          },
        }),
      });
      setForm((current) => ({ ...current, ...result.draft }));
      showToast(
        lang === 'ka' ? 'AI მონახაზი მომზადდა — გადაამოწმეთ და შეინახეთ' : 'AI draft is ready — review and save',
        'success'
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'AI generation failed', 'error');
    } finally {
      setAiLoading(false);
    }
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
            coverImageUrl: form.coverImageUrl || undefined,
          }),
        });
        showToast(lang === 'ka' ? 'ღონისძიება განახლდა' : 'Event updated', 'success');
        await refreshEvents();
        setModalOpen(false);
      } else {
        const res = await apiFetch<{ event: EventSummary }>('/events', {
          method: 'POST',
          body: JSON.stringify({ ...form, coverImageUrl: form.coverImageUrl || undefined }),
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
      <div className="surface-card flex flex-col lg:flex-row lg:items-center justify-between gap-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.common.search}
              className="field pl-9"
            />
          </div>
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="field sm:w-auto"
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
            className="btn-primary"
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
            className="surface-card group overflow-hidden flex flex-col transition duration-200 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-slate-900/5"
          >
            <div className="relative aspect-[3/1] bg-slate-900">
              <img
                src={ev.cover_image_url || 'assets/images/event_summer_festival_1794512419707.jpg'}
                alt={ev.name}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-slate-950/40 via-transparent to-transparent" />
              <span className="absolute left-3 bottom-3 rounded-full border border-white/20 bg-slate-950/55 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur">
                {t.eventStatuses[ev.status as keyof typeof t.eventStatuses] || ev.status}
              </span>
            </div>
            <div className="p-5 flex-1 flex flex-col justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span className="tabular-nums">{new Date(ev.start_at).toLocaleDateString('en-GB')}</span>
                  <span aria-hidden="true">·</span>
                  <span className={ev.has_vip !== 0 ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-slate-400'}>
                    {ev.has_vip !== 0 ? (lang === 'ka' ? 'VIP ზონით' : 'VIP Enabled') : (lang === 'ka' ? 'VIP გარეშე' : 'No VIP')}
                  </span>
                </div>
                <h3 className="mt-1.5 text-lg font-bold tracking-tight">{ev.name}</h3>
                <p className="mt-2 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                  <MapPin className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{ev.venue_name} · {ev.location}</span>
                </p>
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
                  className="btn-secondary flex-1 justify-center border-transparent bg-slate-900 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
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
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-3 sm:p-6 overflow-y-auto backdrop-blur-sm">
          <form
            onSubmit={handleSave}
            className="my-auto w-full max-w-2xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold">
                  {editing
                    ? lang === 'ka' ? 'ღონისძიების რედაქტირება' : 'Edit Event'
                    : lang === 'ka' ? 'ახალი ღონისძიება' : 'Create Event'}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  {lang === 'ka' ? 'შეავსეთ ხელით ან დაიწყეთ AI მონახაზით' : 'Fill it manually or start with an AI draft'}
                </p>
              </div>
              <button type="button" aria-label="Close" onClick={() => setModalOpen(false)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
                <X className="w-5 h-5" />
              </button>
            </div>

            {aiAvailable && (
            <section className="rounded-2xl border border-violet-200 bg-gradient-to-br from-violet-50 to-indigo-50 p-4 dark:border-violet-900/70 dark:from-violet-950/40 dark:to-indigo-950/30">
              <div className="flex items-start gap-3">
                <div className="rounded-xl bg-violet-600 p-2 text-white shadow-lg shadow-violet-600/20">
                  <Sparkles className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-bold">{lang === 'ka' ? 'AI ღონისძიების დამგეგმავი' : 'AI Event Planner'}</p>
                      <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
                        {lang === 'ka' ? 'აღწერეთ იდეა ერთი–ორი წინადადებით' : 'Describe the idea in one or two sentences'}
                      </p>
                    </div>
                    <span className={`rounded-full px-2 py-1 text-[10px] font-bold ${aiAvailable ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-white/80 text-slate-500 dark:bg-slate-900/70'}`}>
                      {aiAvailable === null
                        ? lang === 'ka' ? 'მოწმდება…' : 'Checking…'
                        : aiAvailable
                          ? 'Google AI Studio'
                          : lang === 'ka' ? 'საჭიროა API გასაღები' : 'API key required'}
                    </span>
                  </div>
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <textarea
                      rows={2}
                      value={aiBrief}
                      onChange={(event) => setAiBrief(event.target.value)}
                      placeholder={
                        lang === 'ka'
                          ? 'მაგ: 500-კაციანი ტექნოლოგიური კონფერენცია თბილისში, ერთი VIP ზონით…'
                          : 'e.g. A 500-person technology conference in Tbilisi with one VIP area…'
                      }
                      className="field min-h-20 flex-1 resize-none bg-white/90 dark:bg-slate-950/80"
                    />
                    <button
                      type="button"
                      onClick={handleAiDraft}
                      disabled={aiLoading || aiBrief.trim().length < 10}
                      className="btn-primary self-stretch sm:self-end"
                    >
                      {aiLoading ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                      <span>{lang === 'ka' ? 'მონახაზის შექმნა' : 'Create draft'}</span>
                    </button>
                  </div>
                </div>
              </div>
            </section>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <span className="block text-xs font-medium mb-1">{lang === 'ka' ? 'ქავერის ფოტო (1800×600, ავტომატურად მოიჭრება)' : 'Cover photo (1800×600, cropped automatically)'}</span>
                <label className="relative flex aspect-[3/1] w-full cursor-pointer items-center justify-center overflow-hidden rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 text-xs font-semibold text-slate-500 hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-950">
                  {form.coverImageUrl ? (
                    <img src={form.coverImageUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
                  ) : null}
                  <span className={`relative rounded-lg px-3 py-1.5 ${form.coverImageUrl ? 'bg-black/55 text-white' : ''}`}>
                    {coverUploading ? (lang === 'ka' ? 'მუშავდება…' : 'Processing…') : form.coverImageUrl ? (lang === 'ka' ? 'ფოტოს შეცვლა' : 'Change photo') : (lang === 'ka' ? '+ ქავერის ატვირთვა' : '+ Upload cover')}
                  </span>
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      setCoverUploading(true);
                      try {
                        const dataUrl = await cropImageFile(file, 1800, 600);
                        setForm((f) => ({ ...f, coverImageUrl: dataUrl }));
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : 'Upload failed', 'error');
                      } finally {
                        setCoverUploading(false);
                      }
                    }}
                  />
                </label>
              </div>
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
                  onChange={(e) => setForm({ ...form, totalCapacity: num(e.target.value) })}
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
                        onChange={(e) => setForm({ ...form, generalQuantity: num(e.target.value) })}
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
                        onChange={(e) => setForm({ ...form, generalPriceGel: num(e.target.value) })}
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
                            onChange={(e) => setForm({ ...form, vipQuantity: num(e.target.value) })}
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
                            onChange={(e) => setForm({ ...form, vipPriceGel: num(e.target.value) })}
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

            <div className="flex justify-end gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
              <button type="button" onClick={() => setModalOpen(false)} className="btn-secondary">
                {t.common.cancel}
              </button>
              <button type="submit" disabled={saving} className="btn-primary">
                {saving ? t.common.loading : t.common.save}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
