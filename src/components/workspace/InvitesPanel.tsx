import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  Ban, Copy, Download, ExternalLink, History, Link2, LoaderCircle, Lock, Pause, Pencil, Play, Plus, RefreshCw,
  RotateCcw, Search, Send, Share2, ShieldOff, Trash2, UserPlus, X,
} from 'lucide-react';
import { useApp } from '../../contexts/AppContext';
import { InvitationTemplate, downloadBulkInvitationsPdf } from '../../lib/invitationRenderer';
import { fallbackInviteTemplate } from '../../lib/inviteDesign';
import { formatPhone, splitFullName } from '../../lib/phone';
import { num } from '../../lib/num';
import { InviteLinksSection } from './InviteLinksSection';

interface InviteOverview {
  settings: {
    enabled: boolean;
    token: string | null;
    templateId: string | null;
    totalLimit: number;
    maxPerPhone: number;
    registrationStart: string | null;
    registrationDeadline: string | null;
    status: 'active' | 'paused' | 'closed';
    smsRequired: boolean;
  };
  availability: string;
  stats: {
    totalLimit: number; registrations: number; issued: number; active: number; used: number; revoked: number;
    allocated: number; available: number; allocatedPercent: number; blockedRegistrations: number;
  };
}

interface Registration {
  id: string; firstName: string; lastName: string; phone: string; phoneMasked: string; verified: boolean;
  status: 'active' | 'blocked'; source: 'public' | 'admin' | 'personal_link'; requested: number; total: number; used: number;
  active: number; revoked: number; createdAt: string;
}

interface RegDetail {
  registration: { id: string; firstName: string; lastName: string; phone: string; verifiedAt: string | null; status: string; source: string; requested: number; createdAt: string };
  passes: Array<{ id: string; number: number; ticketNumber: string; status: string; source: string; issuedAt: string; usedAt: string | null; revokedAt: string | null; revokedReason: string | null; revokedBy: string | null; templateId: string | null }>;
  history: Array<{ id: string; action: string; created_at: string; actor_name: string | null; before_json: string | null; after_json: string | null }>;
}

const toLocalInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 16);
};
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

export const InvitesPanel: React.FC = () => {
  const { selectedEventId, selectedEvent, apiFetch, can, lang, showToast, confirmAction } = useApp();
  const L = (ka: string, en: string) => (lang === 'ka' ? ka : en);

  const [data, setData] = useState<InviteOverview | null>(null);
  const [templates, setTemplates] = useState<InvitationTemplate[]>([]);
  const [regs, setRegs] = useState<Registration[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ enabled: true, templateId: '', totalLimit: 100, maxPerPhone: 4, start: '', deadline: '', smsRequired: true });
  const [filters, setFilters] = useState({ q: '', status: 'all', from: '', to: '' });
  const [detail, setDetail] = useState<RegDetail | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [newGuest, setNewGuest] = useState({ fullName: '', phone: '+995 ', quantity: 1 });
  const [editOpen, setEditOpen] = useState(false);
  const [editForm, setEditForm] = useState({ fullName: '', phone: '' });
  const [qtyInput, setQtyInput] = useState(1);
  const [busy, setBusy] = useState('');

  const canEditSettings = can('event:edit');
  const canIssue = can('pass:issue');
  const canRevoke = can('pass:revoke');

  const link = data?.settings.token ? `${window.location.origin}${window.location.pathname}#/invite/${data.settings.token}` : '';

  const load = useCallback(async () => {
    if (!selectedEventId) return;
    try {
      const [ov, tpl] = await Promise.all([
        apiFetch<InviteOverview>(`/events/${selectedEventId}/invites`),
        apiFetch<{ templates: InvitationTemplate[] }>(`/events/${selectedEventId}/templates`).catch(() => ({ templates: [] })),
      ]);
      setData(ov);
      setTemplates(tpl.templates);
      setForm({
        enabled: ov.settings.enabled || !ov.settings.token,
        templateId: ov.settings.templateId || tpl.templates[0]?.id || '',
        totalLimit: ov.settings.token ? ov.settings.totalLimit : Math.max(10, Math.round((selectedEvent?.total_capacity || 100) * 0.5)),
        maxPerPhone: ov.settings.maxPerPhone || 4,
        start: toLocalInput(ov.settings.registrationStart),
        deadline: toLocalInput(ov.settings.registrationDeadline),
        smsRequired: ov.settings.smsRequired,
      });
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Error', 'error');
    } finally {
      setLoading(false);
    }
  }, [selectedEventId, apiFetch, showToast, selectedEvent?.total_capacity]);

  const loadRegs = useCallback(async () => {
    if (!selectedEventId) return;
    const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v && v !== 'all') as Array<[string, string]>);
    try {
      const res = await apiFetch<{ registrations: Registration[] }>(`/events/${selectedEventId}/invites/registrations?${qs}`);
      setRegs(res.registrations);
    } catch {
      setRegs([]);
    }
  }, [selectedEventId, apiFetch, filters]);

  useEffect(() => {
    setLoading(true);
    load();
  }, [load]);

  useEffect(() => {
    const t = setTimeout(loadRegs, 200);
    return () => clearTimeout(t);
  }, [loadRegs]);

  const refreshAll = async () => {
    await Promise.all([load(), loadRegs()]);
    if (detail) await openDetail(detail.registration.id);
  };

  const run = async (key: string, fn: () => Promise<unknown>, success?: string) => {
    setBusy(key);
    try {
      await fn();
      if (success) showToast(success, 'success');
      await refreshAll();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Error', 'error');
    } finally {
      setBusy('');
    }
  };

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiFetch<InviteOverview>(`/events/${selectedEventId}/invites/settings`, {
        method: 'PUT',
        body: JSON.stringify({
          enabled: form.enabled,
          templateId: form.templateId || null,
          totalLimit: Number(form.totalLimit),
          maxPerPhone: Number(form.maxPerPhone),
          registrationStart: fromLocalInput(form.start),
          registrationDeadline: fromLocalInput(form.deadline),
          smsRequired: false,
        }),
      });
      setData(res);
      showToast(L('პარამეტრები შენახულია', 'Settings saved'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    } finally {
      setSaving(false);
    }
  };

  const setStatus = (status: 'active' | 'paused' | 'closed') =>
    run('status', () => apiFetch(`/events/${selectedEventId}/invites/status`, { method: 'POST', body: JSON.stringify({ status }) }),
      status === 'active' ? L('რეგისტრაცია გაიხსნა', 'Registration opened') : status === 'paused' ? L('რეგისტრაცია შეჩერდა', 'Registration paused') : L('რეგისტრაცია დაიხურა', 'Registration closed'));

  const disableLink = () =>
    confirmAction({
      title: L('ლინკის გაუქმება', 'Cancel link'),
      message: L(
        'ლინკი მაშინვე შეწყვეტს მუშაობას და ახალი რეგისტრაცია ვეღარ მოხდება. უკვე გაცემული მოსაწვევები ძალაში რჩება. ლინკის ხელახლა ჩართვა პარამეტრებიდან შეიძლება.',
        'The link stops working at once and no one can register. Invitations already issued stay valid. You can turn it on again in the settings.'
      ),
      confirmLabel: L('გაუქმება', 'Cancel link'),
      destructive: true,
      onConfirm: () => run('disable', () => apiFetch(`/events/${selectedEventId}/invites/disable`, { method: 'POST' }), L('ლინკი გაუქმდა', 'Link cancelled')),
    });

  const deleteLink = () =>
    confirmAction({
      title: L('ლინკის სრული წაშლა', 'Delete link completely'),
      message: L(
        `წაიშლება ლინკი, ყველა რეგისტრაცია და ამ ლინკით გაცემული ყველა მოსაწვევი (${data?.stats.issued ?? 0} QR) მათი სკანირების ისტორიით. მათი QR კოდები აღარ იმუშავებს. ეს შეუქცევადია.`,
        `The link, every registration and every invitation issued through it (${data?.stats.issued ?? 0} QR) with their scan history will be deleted. Their QR codes stop working. This cannot be undone.`
      ),
      confirmLabel: L('ყველაფრის წაშლა', 'Delete everything'),
      destructive: true,
      onConfirm: async () => {
        const res = await apiFetch<{ deleted: number }>(`/events/${selectedEventId}/invites/delete`, { method: 'POST' });
        showToast(L(`ლინკი წაიშალა (${res.deleted} მოსაწვევი)`, `Link deleted (${res.deleted} invitations)`), 'success');
        setDetail(null);
        await refreshAll();
      },
    });

  const regenerate = () =>
    confirmAction({
      title: L('ახალი ლინკის შექმნა', 'Replace link'),
      message: L('ძველი ლინკი აღარ იმუშავებს. უკვე გაცემული მოსაწვევები ძალაში რჩება.', 'The old URL will stop working. Invitations already issued stay valid.'),
      confirmLabel: L('ჩანაცვლება', 'Replace'),
      destructive: true,
      onConfirm: () => run('regen', () => apiFetch(`/events/${selectedEventId}/invites/regenerate-link`, { method: 'POST' }), L('ახალი ლინკი მზადაა', 'New link ready')),
    });

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      showToast(L('ლინკი დაკოპირდა', 'Link copied'), 'success');
    } catch {
      showToast(link, 'info');
    }
  };

  const shareText = `${selectedEvent?.name || ''} — ${L('მოსაწვევის მისაღებად', 'Get your invitation')}: ${link}`;
  const share = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: selectedEvent?.name, text: shareText, url: link });
      } catch {
        // dismissed
      }
    } else {
      copyLink();
    }
  };

  const openDetail = async (regId: string) => {
    try {
      const res = await apiFetch<RegDetail>(`/events/${selectedEventId}/invites/registrations/${regId}`);
      setDetail(res);
      setQtyInput(res.passes.filter((p) => p.status !== 'revoked').length);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Error', 'error');
    }
  };

  const addGuest = async (e: React.FormEvent) => {
    e.preventDefault();
    const { firstName, lastName } = splitFullName(newGuest.fullName);
    if (!firstName || !lastName) {
      showToast(L('ჩაწერეთ სახელი და გვარი', 'Enter first and last name'), 'warning');
      return;
    }
    await run('add-guest', () => apiFetch(`/events/${selectedEventId}/invites/registrations`, {
      method: 'POST',
      body: JSON.stringify({ firstName, lastName, phone: newGuest.phone, quantity: Number(newGuest.quantity) }),
    }), L('სტუმარი დაემატა', 'Guest added'));
    setAddOpen(false);
    setNewGuest({ fullName: '', phone: '+995 ', quantity: 1 });
  };

  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    const { firstName, lastName } = splitFullName(editForm.fullName);
    if (!firstName || !lastName) {
      showToast(L('ჩაწერეთ სახელი და გვარი', 'Enter first and last name'), 'warning');
      return;
    }
    await run('edit', () => apiFetch(`/events/${selectedEventId}/invites/registrations/${detail.registration.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ firstName, lastName, phone: editForm.phone }),
    }), L('მონაცემები განახლდა', 'Details updated'));
    setEditOpen(false);
  };

  const downloadGuestInvites = async () => {
    if (!detail) return;
    const ids = detail.passes.filter((p) => p.status === 'active').map((p) => p.id);
    if (ids.length === 0) return;
    setBusy('download');
    try {
      const res = await apiFetch<{ items: Array<{ pass: any; qrDataUrl: string }> }>(`/events/${selectedEventId}/passes/bulk-qr`, {
        method: 'POST', body: JSON.stringify({ passIds: ids }),
      });
      const tpl = templates.find((t) => t.id === (res.items[0]?.pass.template_id || data?.settings.templateId)) || fallbackInviteTemplate();
      await downloadBulkInvitationsPdf(tpl, res.items.map((i) => ({ ...i.pass, qrDataUrl: i.qrDataUrl })));
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Error', 'error');
    } finally {
      setBusy('');
    }
  };

  const exportRows = async (format: 'csv' | 'xlsx') => {
    let all = regs;
    try {
      all = (await apiFetch<{ registrations: Registration[] }>(`/events/${selectedEventId}/invites/registrations?all=1`)).registrations;
    } catch {
      // fall back to what is on screen
    }
    const rows = all.map((r) => ({
      [L('სახელი და გვარი', 'Full name')]: `${r.firstName} ${r.lastName}`,
      [L('ტელეფონი', 'Phone')]: r.phone,
      [L('დადასტურებული', 'Verified')]: r.verified ? 'Yes' : 'No',
      [L('წყარო', 'Source')]: r.source,
      [L('მოთხოვნილი', 'Requested')]: r.requested,
      [L('მოქმედი + გამოყენებული', 'Valid')]: r.total,
      [L('გამოყენებული', 'Used')]: r.used,
      [L('გაუქმებული', 'Revoked')]: r.revoked,
      [L('სტატუსი', 'Status')]: r.status,
      [L('თარიღი', 'Registered')]: r.createdAt,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Invitations');
    XLSX.writeFile(wb, `invitations_${(selectedEvent?.name || 'event').replace(/\s+/g, '_')}.${format}`);
  };

  const availabilityLabel = useMemo(() => {
    const m: Record<string, [string, string, string]> = {
      open: ['ღიაა', 'Open', 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'],
      paused: ['შეჩერებული', 'Paused', 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300'],
      closed: ['დახურული', 'Closed', 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'],
      full: ['ადგილები ამოიწურა', 'Full', 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'],
      not_started: ['ჯერ არ დაწყებულა', 'Not started', 'bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300'],
      ended: ['ვადა ამოიწურა', 'Ended', 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'],
      disabled: ['გამორთული', 'Disabled', 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'],
    };
    const [ka, en, cls] = m[data?.availability || 'disabled'] || m.disabled;
    return { text: L(ka, en), cls };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.availability, lang]);

  if (loading || !data) {
    return <div className="surface-card grid min-h-48 place-items-center text-sm text-slate-500"><LoaderCircle className="h-5 w-5 animate-spin" /></div>;
  }

  const configured = Boolean(data.settings.token);
  const s = data.stats;

  return (
    <div className="space-y-5">
      {/* Link + capacity */}
      {configured && (
        <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
          <section className="surface-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Link2 className="h-4 w-4 text-indigo-500" />
                <h3 className="text-sm font-bold">{L('საერთო სარეგისტრაციო ლინკი', 'Shared registration link')}</h3>
              </div>
              <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${availabilityLabel.cls}`}>{availabilityLabel.text}</span>
            </div>
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-1.5 pl-3 dark:border-slate-700 dark:bg-slate-950">
              <code className="min-w-0 flex-1 truncate text-xs text-slate-700 dark:text-slate-300">{link}</code>
              <button type="button" onClick={copyLink} className="btn-primary min-h-9 px-3 text-xs"><Copy className="h-3.5 w-3.5" />{L('კოპირება', 'Copy')}</button>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <a href={link} target="_blank" rel="noreferrer" className="btn-secondary min-h-9 px-3 text-xs"><ExternalLink className="h-3.5 w-3.5" />{L('გახსნა', 'Open page')}</a>
              <button type="button" onClick={share} className="btn-secondary min-h-9 px-3 text-xs"><Share2 className="h-3.5 w-3.5" />{L('გაზიარება', 'Share')}</button>
              <a href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noreferrer" className="btn-secondary min-h-9 px-3 text-xs">WhatsApp</a>
              <a href={`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(selectedEvent?.name || '')}`} target="_blank" rel="noreferrer" className="btn-secondary min-h-9 px-3 text-xs">Telegram</a>
              <a href={`fb-messenger://share/?link=${encodeURIComponent(link)}`} className="btn-secondary min-h-9 px-3 text-xs">Messenger</a>
              <a href={`viber://forward?text=${encodeURIComponent(shareText)}`} className="btn-secondary min-h-9 px-3 text-xs">Viber</a>
            </div>
            {canEditSettings && (
              <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
                {data.settings.status !== 'active' ? (
                  <button type="button" disabled={busy === 'status'} onClick={() => setStatus('active')} className="btn-secondary min-h-9 px-3 text-xs text-emerald-700"><Play className="h-3.5 w-3.5" />{L('განახლება', 'Resume')}</button>
                ) : (
                  <button type="button" disabled={busy === 'status'} onClick={() => setStatus('paused')} className="btn-secondary min-h-9 px-3 text-xs text-amber-700"><Pause className="h-3.5 w-3.5" />{L('შეჩერება', 'Pause')}</button>
                )}
                {data.settings.status !== 'closed' && (
                  <button type="button" disabled={busy === 'status'} onClick={() => setStatus('closed')} className="btn-secondary min-h-9 px-3 text-xs"><Lock className="h-3.5 w-3.5" />{L('დახურვა', 'Close')}</button>
                )}
                <button type="button" disabled={busy === 'regen'} onClick={regenerate} className="btn-secondary min-h-9 px-3 text-xs text-rose-700"><RefreshCw className="h-3.5 w-3.5" />{L('ახალი ლინკი', 'New link')}</button>
                <button type="button" disabled={busy === 'disable'} onClick={disableLink} className="btn-secondary min-h-9 px-3 text-xs text-rose-700"><Ban className="h-3.5 w-3.5" />{L('ლინკის გაუქმება', 'Cancel link')}</button>
                <button type="button" onClick={deleteLink} className="btn-secondary min-h-9 border-red-200 px-3 text-xs font-bold text-red-700 hover:bg-red-50 dark:border-red-900 dark:hover:bg-red-950/40"><Trash2 className="h-3.5 w-3.5" />{L('ლინკის წაშლა მოსაწვევებით', 'Delete link + invitations')}</button>
              </div>
            )}
            <p className="mt-3 text-[11px] text-slate-500">
              {L('შეჩერებისას ან დახურვისას ახალი რეგისტრაცია ჩერდება, უკვე რეგისტრირებულები კი თავიანთ მოსაწვევებს კვლავ ხედავენ.', 'Paused or closed: no new registrations, but registered guests can still open their invitations.')}
            </p>
          </section>

          <section className="surface-card p-5">
            <h3 className="text-sm font-bold">{L('მოსაწვევების ტევადობა', 'Invitation capacity')}</h3>
            <div className="mt-3 grid grid-cols-3 gap-3 text-center">
              <Stat label={L('სულ', 'Total')} value={s.totalLimit || '∞'} />
              <Stat label={L('გაცემული', 'Issued')} value={s.allocated} />
              <Stat label={L('თავისუფალი', 'Available')} value={s.totalLimit ? s.available : '∞'} accent />
            </div>
            <div className="mt-4 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
              <div className="h-full rounded-full bg-indigo-500 transition-all" style={{ width: `${Math.min(100, s.allocatedPercent)}%` }} />
            </div>
            <p className="mt-1.5 text-[11px] text-slate-500">{s.allocatedPercent}% {L('გაცემულია', 'of capacity allocated')}</p>
            <div className="mt-4 grid grid-cols-4 gap-2 border-t border-slate-100 pt-4 text-center dark:border-slate-800">
              <Stat small label={L('სტუმარი', 'Guests')} value={s.registrations} />
              <Stat small label={L('მოქმედი', 'Active')} value={s.active} />
              <Stat small label={L('დასკანერდა', 'Scanned')} value={s.used} />
              <Stat small label={L('გაუქმდა', 'Revoked')} value={s.revoked} />
            </div>
          </section>
        </div>
      )}

      {/* All links: shared + personal */}
      <InviteLinksSection onChanged={() => void refreshAll()} onOpenRegistration={(id) => void openDetail(id)} />

      {/* Settings */}
      {canEditSettings && (
        <form onSubmit={saveSettings} className="surface-card p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold">{configured ? L('რეგისტრაციის პარამეტრები', 'Registration settings') : L('საჯარო მოსაწვევის ჩართვა', 'Enable public invitations')}</h3>
              <p className="mt-0.5 max-w-xl text-xs text-slate-500">
                {L('ერთი ლინკი ყველასთვის: სტუმარი წერს სახელს, გვარს, ნომერს და რაოდენობას და მაშინვე იღებს თავის QR მოსაწვევებს. ერთ ნომერზე — ერთი რეგისტრაცია.',
                  'One link for everyone: guests enter name, phone and quantity and get their own QR invitations right away. One registration per phone.')}
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold">
              <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} className="h-4 w-4 accent-indigo-600" />
              {L('ჩართულია', 'Enabled')}
            </label>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label={L('მოსაწვევის დიზაინი', 'Invitation design')}>
              <select value={form.templateId} onChange={(e) => setForm({ ...form, templateId: e.target.value })} className="field">
                <option value="">{L('სტანდარტული (მარტივი)', 'Default (simple)')}</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </Field>
            <Field label={L('საერთო ლიმიტი (0 = ლიმიტის გარეშე)', 'Total limit (0 = no limit)')}>
              <input type="number" min={0} value={form.totalLimit} onChange={(e) => setForm({ ...form, totalLimit: num(e.target.value) })} className="field tabular-nums" />
            </Field>
            <Field label={L('მაქს. ერთ ნომერზე', 'Max per phone number')}>
              <input type="number" min={1} max={100} value={form.maxPerPhone} onChange={(e) => setForm({ ...form, maxPerPhone: num(e.target.value) })} className="field tabular-nums" />
            </Field>
            <Field label={L('რეგისტრაციის დაწყება', 'Registration start')}>
              <input type="datetime-local" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} className="field" />
            </Field>
            <Field label={L('რეგისტრაციის დასრულება', 'Registration deadline')}>
              <input type="datetime-local" value={form.deadline} onChange={(e) => setForm({ ...form, deadline: e.target.value })} className="field" />
            </Field>
          </div>
          <div className="mt-4 flex justify-end">
            <button type="submit" disabled={saving} className="btn-primary">
              {saving && <LoaderCircle className="h-4 w-4 animate-spin" />}
              {configured ? L('შენახვა', 'Save') : L('ჩართვა და ლინკის შექმნა', 'Enable and create link')}
            </button>
          </div>
        </form>
      )}

      {/* Guests */}
      {(configured || regs.length > 0) && (
        <section className="surface-card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4 dark:border-slate-800">
            <h3 className="text-sm font-bold">{L('რეგისტრირებული სტუმრები', 'Registered guests')} <span className="font-mono text-xs text-slate-400">({regs.length})</span></h3>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => exportRows('xlsx')} className="btn-secondary min-h-9 px-3 text-xs"><Download className="h-3.5 w-3.5" />Excel</button>
              <button type="button" onClick={() => exportRows('csv')} className="btn-secondary min-h-9 px-3 text-xs"><Download className="h-3.5 w-3.5" />CSV</button>
              {canIssue && <button type="button" onClick={() => setAddOpen(true)} className="btn-primary min-h-9 px-3 text-xs"><UserPlus className="h-3.5 w-3.5" />{L('სტუმრის დამატება', 'Add guest')}</button>}
            </div>
          </div>
          <div className="grid gap-2 border-b border-slate-100 p-4 sm:grid-cols-[1fr_auto_auto_auto] dark:border-slate-800">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
              <input value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} placeholder={L('სახელი, გვარი ან ნომერი', 'Name or phone')} className="field pl-9" />
            </div>
            <select value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })} className="field sm:w-40">
              <option value="all">{L('ყველა', 'All')}</option>
              <option value="active">{L('აქვს მოქმედი', 'Has active')}</option>
              <option value="used">{L('აქვს გამოყენებული', 'Has used')}</option>
              <option value="revoked">{L('აქვს გაუქმებული', 'Has revoked')}</option>
              <option value="blocked">{L('დაბლოკილი', 'Blocked')}</option>
            </select>
            <input type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} className="field sm:w-40" aria-label="From" />
            <input type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} className="field sm:w-40" aria-label="To" />
          </div>
          {regs.length === 0 ? (
            <p className="p-10 text-center text-sm text-slate-500">{L('ჯერ არავინ დარეგისტრირებულა. გააზიარეთ ლინკი.', 'No registrations yet. Share the link.')}</p>
          ) : (
            <>
            {/* Phones: tap a guest to manage */}
            <ul className="divide-y divide-slate-100 dark:divide-slate-800 sm:hidden">
              {regs.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => openDetail(r.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[15px] font-semibold">{r.firstName} {r.lastName}</p>
                      <p className="truncate font-mono text-xs text-slate-500">{r.phoneMasked}</p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-mono text-sm font-bold tabular-nums">{r.used}/{r.total}</p>
                      {r.status === 'blocked' ? (
                        <Pill tone="rose">{L('დაბლოკილი', 'Blocked')}</Pill>
                      ) : r.total === 0 && r.revoked > 0 ? (
                        <Pill tone="slate">{L('გაუქმებული', 'Revoked')}</Pill>
                      ) : (
                        <Pill tone="emerald">{L('მოქმედი', 'Active')}</Pill>
                      )}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wider text-slate-500 dark:bg-slate-950/50">
                  <tr>
                    <th className="px-4 py-2.5">{L('სტუმარი', 'Guest')}</th>
                    <th className="px-4 py-2.5">{L('ტელეფონი', 'Phone')}</th>
                    <th className="px-4 py-2.5 text-right">{L('სულ', 'Total')}</th>
                    <th className="px-4 py-2.5 text-right">{L('დასკანერდა', 'Used')}</th>
                    <th className="px-4 py-2.5">{L('სტატუსი', 'Status')}</th>
                    <th className="px-4 py-2.5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {regs.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                      <td className="px-4 py-3">
                        <button type="button" onClick={() => openDetail(r.id)} className="text-left font-semibold hover:text-indigo-600">{r.firstName} {r.lastName}</button>
                        <span className="block text-[11px] text-slate-400">{r.source === 'admin' ? L('დაამატა ადმინმა', 'Added by admin') : r.source === 'personal_link' ? L('პერსონალური ლინკი', 'Personal link') : L('საჯარო ლინკი', 'Public link')} · {r.createdAt.slice(0, 16).replace('T', ' ')}</span>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs">{r.phoneMasked}{r.verified && <span className="ml-1.5 text-emerald-600" title="Verified">✓</span>}</td>
                      <td className="px-4 py-3 text-right tabular-nums font-semibold">{r.total}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{r.used}</td>
                      <td className="px-4 py-3">
                        {r.status === 'blocked' ? (
                          <Pill tone="rose">{L('დაბლოკილი', 'Blocked')}</Pill>
                        ) : r.total === 0 && r.revoked > 0 ? (
                          <Pill tone="slate">{L('გაუქმებული', 'Revoked')}</Pill>
                        ) : (
                          <Pill tone="emerald">{L('მოქმედი', 'Active')}</Pill>
                        )}
                        {r.revoked > 0 && r.total > 0 && <span className="ml-1.5 text-[11px] text-slate-400">−{r.revoked}</span>}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button type="button" onClick={() => openDetail(r.id)} className="btn-secondary min-h-8 px-3 text-xs">{L('მართვა', 'Manage')}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>
          )}
        </section>
      )}

      {/* Add (pre-assign) guest */}
      {addOpen && (
        <Modal title={L('სტუმრის წინასწარ დამატება', 'Pre-assign invitations')} onClose={() => setAddOpen(false)}>
          <form onSubmit={addGuest} className="space-y-3">
            <p className="text-xs text-slate-500">{L('როცა ამ ნომრის მფლობელი ლინკს გახსნის და ნომერს დაადასტურებს, ეს მოსაწვევები ავტომატურად გამოუჩნდება.', 'When the owner of this number opens the link and verifies, these invitations appear automatically.')}</p>
            <Field label={L('სახელი და გვარი', 'Full name')}>
              <input required autoFocus value={newGuest.fullName} onChange={(e) => setNewGuest({ ...newGuest, fullName: e.target.value })} placeholder={L('მაგ. ნინო კაპანაძე', 'e.g. Nino Kapanadze')} className="field" />
            </Field>
            <Field label={L('ტელეფონი', 'Phone')}>
              <input required type="tel" value={newGuest.phone} onChange={(e) => setNewGuest({ ...newGuest, phone: e.target.value })} className="field" />
            </Field>
            <Field label={L('მოსაწვევების რაოდენობა', 'Invitations')}>
              <input type="number" min={1} max={500} value={newGuest.quantity} onChange={(e) => setNewGuest({ ...newGuest, quantity: num(e.target.value) })} className="field" />
            </Field>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setAddOpen(false)} className="btn-secondary">{L('გაუქმება', 'Cancel')}</button>
              <button type="submit" disabled={busy === 'add-guest'} className="btn-primary">{L('დამატება', 'Add')}</button>
            </div>
          </form>
        </Modal>
      )}

      {/* Guest detail */}
      {detail && (
        <Modal wide title={`${detail.registration.firstName} ${detail.registration.lastName}`} onClose={() => setDetail(null)}>
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
              <span className="font-mono">{formatPhone(detail.registration.phone)}</span>
              <span>{detail.registration.verifiedAt ? L('ნომერი დადასტურებულია', 'Phone verified') : L('ნომერი დაუდასტურებელია', 'Not verified yet')}</span>
              <span>{L('მოითხოვა', 'Requested')}: {detail.registration.requested}</span>
              {detail.registration.status === 'blocked' && <Pill tone="rose">{L('დაბლოკილი', 'Blocked')}</Pill>}
            </div>

            <div className="flex flex-wrap gap-2">
              {canIssue && (
                <div className="flex items-center gap-1.5 rounded-xl border border-slate-200 p-1 dark:border-slate-700">
                  <input type="number" min={0} value={qtyInput} onChange={(e) => setQtyInput(num(e.target.value))} className="w-16 bg-transparent px-2 text-sm tabular-nums outline-none" aria-label="Quantity" />
                  <button type="button" disabled={Boolean(busy)} onClick={() => run('qty', () => apiFetch(`/events/${selectedEventId}/invites/registrations/${detail.registration.id}/quantity`, { method: 'POST', body: JSON.stringify({ total: qtyInput }) }), L('რაოდენობა განახლდა', 'Quantity updated'))} className="btn-primary min-h-8 px-3 text-xs">
                    {L('რაოდენობის დაყენება', 'Set total')}
                  </button>
                </div>
              )}
              {canIssue && (
                <button type="button" disabled={Boolean(busy)} onClick={() => run('add1', () => apiFetch(`/events/${selectedEventId}/invites/registrations/${detail.registration.id}/add`, { method: 'POST', body: JSON.stringify({ quantity: 1 }) }), L('დაემატა 1 მოსაწვევი', '1 invitation added'))} className="btn-secondary min-h-9 px-3 text-xs"><Plus className="h-3.5 w-3.5" />{L('+1 მოსაწვევი', 'Add 1')}</button>
              )}
              <button type="button" disabled={busy === 'download'} onClick={downloadGuestInvites} className="btn-secondary min-h-9 px-3 text-xs"><Download className="h-3.5 w-3.5" />PDF</button>
              {canIssue && (
                <button type="button" onClick={() => { setEditForm({ fullName: `${detail.registration.firstName} ${detail.registration.lastName}`, phone: formatPhone(detail.registration.phone) }); setEditOpen(true); }} className="btn-secondary min-h-9 px-3 text-xs"><Pencil className="h-3.5 w-3.5" />{L('რედაქტირება', 'Edit details')}</button>
              )}
              {canRevoke && (
                <button type="button" disabled={Boolean(busy)} onClick={() => run('block', () => apiFetch(`/events/${selectedEventId}/invites/registrations/${detail.registration.id}/block`, { method: 'POST', body: JSON.stringify({ blocked: detail.registration.status !== 'blocked' }) }))} className="btn-secondary min-h-9 px-3 text-xs">
                  {detail.registration.status === 'blocked' ? <><ShieldOff className="h-3.5 w-3.5" />{L('განბლოკვა', 'Unblock')}</> : <><Ban className="h-3.5 w-3.5" />{L('დაბლოკვა', 'Block new')}</>}
                </button>
              )}
              {canRevoke && (
                <button
                  type="button"
                  onClick={() => confirmAction({
                    title: L('ყველა მოსაწვევის გაუქმება', 'Revoke all invitations'),
                    message: L('ამ სტუმრის ყველა QR კოდი მაშინვე შეწყვეტს მუშაობას.', "All of this guest's QR codes stop working immediately."),
                    destructive: true,
                    confirmLabel: L('გაუქმება', 'Revoke all'),
                    onConfirm: () => run('revoke-all', () => apiFetch(`/events/${selectedEventId}/invites/registrations/${detail.registration.id}/revoke-all`, { method: 'POST', body: JSON.stringify({}) }), L('გაუქმდა', 'Revoked')),
                  })}
                  className="btn-secondary min-h-9 px-3 text-xs text-rose-700"
                >
                  <Trash2 className="h-3.5 w-3.5" />{L('ყველას გაუქმება', 'Revoke all')}
                </button>
              )}
            </div>

            <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-sm">
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {detail.passes.map((p) => (
                    <tr key={p.id}>
                      <td className="px-3 py-2.5 font-mono text-xs">#{String(p.number).padStart(3, '0')} · {p.ticketNumber}</td>
                      <td className="px-3 py-2.5">
                        <Pill tone={p.status === 'active' ? 'emerald' : p.status === 'used' ? 'slate' : p.status === 'revoked' ? 'rose' : 'amber'}>
                          {{ active: L('მოქმედი', 'Active'), used: L('გამოყენებული', 'Used'), revoked: L('გაუქმებული', 'Revoked'), expired: L('ვადაგასული', 'Expired') }[p.status] || p.status}
                        </Pill>
                        <span className="ml-2 text-[11px] text-slate-400">
                          {p.source === 'admin' ? L('ადმინი', 'admin') : L('ავტომატური', 'automatic')}
                          {p.usedAt && ` · ${p.usedAt.slice(0, 16)}`}
                          {p.revokedAt && ` · ${p.revokedAt.slice(0, 16)}${p.revokedBy ? ` · ${p.revokedBy}` : ''}`}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {p.status === 'active' && canRevoke && (
                          <button type="button" disabled={Boolean(busy)} onClick={() => run(`rv-${p.id}`, () => apiFetch(`/events/${selectedEventId}/invites/passes/${p.id}/revoke`, { method: 'POST', body: JSON.stringify({}) }), L('მოსაწვევი გაუქმდა', 'Invitation revoked'))} className="text-xs font-semibold text-rose-600 hover:underline">{L('გაუქმება', 'Revoke')}</button>
                        )}
                        {p.status === 'revoked' && !p.usedAt && canIssue && (
                          <button type="button" disabled={Boolean(busy)} onClick={() => run(`re-${p.id}`, () => apiFetch(`/events/${selectedEventId}/invites/passes/${p.id}/reactivate`, { method: 'POST' }), L('ხელახლა გააქტიურდა', 'Re-activated'))} className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:underline"><RotateCcw className="h-3 w-3" />{L('აღდგენა', 'Re-activate')}</button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {detail.passes.length === 0 && <tr><td className="p-6 text-center text-xs text-slate-500">—</td></tr>}
                </tbody>
              </table>
            </div>

            <details className="rounded-xl border border-slate-200 dark:border-slate-800">
              <summary className="flex cursor-pointer items-center gap-2 px-3 py-2.5 text-xs font-bold"><History className="h-3.5 w-3.5" />{L('ისტორია', 'History')} ({detail.history.length})</summary>
              <ul className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
                {detail.history.map((h) => (
                  <li key={h.id} className="flex justify-between gap-3 px-3 py-2">
                    <span className="font-mono">{h.action}</span>
                    <span className="text-slate-500">{h.actor_name || L('სტუმარი', 'Guest')} · {h.created_at}</span>
                  </li>
                ))}
              </ul>
            </details>
          </div>
        </Modal>
      )}

      {editOpen && detail && (
        <Modal title={L('მონაცემების რედაქტირება', 'Edit details')} onClose={() => setEditOpen(false)}>
          <form onSubmit={saveEdit} className="space-y-3">
            <Field label={L('სახელი და გვარი', 'Full name')}>
              <input required value={editForm.fullName} onChange={(e) => setEditForm({ ...editForm, fullName: e.target.value })} className="field" />
            </Field>
            <Field label={L('ტელეფონი', 'Phone')}>
              <input required type="tel" value={editForm.phone} onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })} className="field" />
            </Field>
            <p className="text-[11px] text-slate-500">{L('ნომრის შეცვლისას სტუმარმა ახალი ნომერი თავიდან უნდა დაადასტუროს.', 'If the phone changes, the guest must verify the new number.')}</p>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditOpen(false)} className="btn-secondary">{L('გაუქმება', 'Cancel')}</button>
              <button type="submit" disabled={busy === 'edit'} className="btn-primary"><Send className="h-4 w-4" />{L('შენახვა', 'Save')}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
};

const Stat: React.FC<{ label: string; value: number | string; accent?: boolean; small?: boolean }> = ({ label, value, accent, small }) => (
  <div>
    <p className={`font-bold tabular-nums ${small ? 'text-lg' : 'text-2xl'} ${accent ? 'text-indigo-600 dark:text-indigo-400' : ''}`}>{value}</p>
    <p className="text-[11px] text-slate-500">{label}</p>
  </div>
);

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label className="block">
    <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">{label}</span>
    {children}
  </label>
);

const Pill: React.FC<{ tone: 'emerald' | 'rose' | 'slate' | 'amber'; children: React.ReactNode }> = ({ tone, children }) => {
  const cls = {
    emerald: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
    rose: 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300',
    slate: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
    amber: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
  }[tone];
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${cls}`}>{children}</span>;
};

export const Modal: React.FC<{ title: string; onClose: () => void; wide?: boolean; children: React.ReactNode }> = ({ title, onClose, wide, children }) => (
  <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-sm sm:items-center sm:p-4" onClick={onClose}>
    <div
      role="dialog"
      aria-modal="true"
      onClick={(e) => e.stopPropagation()}
      className={`max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl dark:bg-slate-900 sm:rounded-2xl ${wide ? 'sm:max-w-3xl' : 'sm:max-w-md'}`}
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <h3 className="text-base font-bold">{title}</h3>
        <button type="button" onClick={onClose} className="icon-button h-8 w-8 border-0" aria-label="Close"><X className="h-4 w-4" /></button>
      </div>
      {children}
    </div>
  </div>
);
