import React, { useCallback, useEffect, useState } from 'react';
import { Ban, Copy, ExternalLink, Link2, LoaderCircle, Play, Plus, Share2, Trash2, UserRound, Users } from 'lucide-react';
import { useApp } from '../../contexts/AppContext';
import { num } from '../../lib/num';

interface InviteLink {
  token: string;
  kind: 'common' | 'personal';
  main: boolean;
  label: string;
  quantity: number | null;
  status: 'active' | 'cancelled' | 'used';
  claimedBy: { name: string; phone: string; registrationId: string; at: string } | null;
  registrations: number;
  createdAt: string;
}

/**
 * Every invitation link of the event: the shared ones (anyone registers) and
 * personal ones (a fixed number of tickets for one person; used once).
 */
export const InviteLinksSection: React.FC<{ onChanged: () => void; onOpenRegistration: (id: string) => void }> = ({ onChanged, onOpenRegistration }) => {
  const { selectedEventId, apiFetch, can, lang, showToast, confirmAction } = useApp();
  const L = (ka: string, en: string) => (lang === 'ka' ? ka : en);
  const [links, setLinks] = useState<InviteLink[] | null>(null);
  const [form, setForm] = useState({ kind: 'personal' as 'personal' | 'common', label: '', quantity: 500 });
  const [busy, setBusy] = useState('');
  const canEdit = can('event:edit');

  const url = (token: string) => `${window.location.origin}${window.location.pathname}#/invite/${token}`;

  const load = useCallback(async () => {
    if (!selectedEventId) return;
    try {
      setLinks((await apiFetch<{ links: InviteLink[] }>(`/events/${selectedEventId}/invites/links`)).links);
    } catch {
      setLinks([]);
    }
  }, [selectedEventId, apiFetch]);
  useEffect(() => {
    load();
  }, [load]);

  const act = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try {
      await fn();
      if (ok) showToast(ok, 'success');
      await load();
      onChanged();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Error', 'error');
    } finally {
      setBusy('');
    }
  };

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    if (form.kind === 'personal' && !(form.quantity >= 1)) return showToast(L('მიუთითეთ ბილეთების რაოდენობა', 'Enter the number of tickets'), 'error');
    void act(
      'create',
      async () => {
        const res = await apiFetch<{ token: string }>(`/events/${selectedEventId}/invites/links`, {
          method: 'POST',
          body: JSON.stringify(form),
        });
        try {
          await navigator.clipboard.writeText(url(res.token));
        } catch {
          // copying is a convenience
        }
        setForm((f) => ({ ...f, label: '' }));
      },
      L('ლინკი შეიქმნა და დაკოპირდა', 'Link created and copied')
    );
  };

  const copy = async (token: string) => {
    try {
      await navigator.clipboard.writeText(url(token));
      showToast(L('ლინკი დაკოპირდა', 'Link copied'), 'success');
    } catch {
      showToast(url(token), 'info');
    }
  };
  const share = async (l: InviteLink) => {
    const text = l.kind === 'personal' ? L(`თქვენი ${l.quantity} მოსაწვევი`, `Your ${l.quantity} invitations`) : L('რეგისტრაცია', 'Registration');
    if (navigator.share) {
      try {
        await navigator.share({ url: url(l.token), text });
        return;
      } catch {
        return;
      }
    }
    void copy(l.token);
  };

  const setActive = (l: InviteLink, active: boolean) =>
    act(`st-${l.token}`, () => apiFetch(`/events/${selectedEventId}/invites/links/${encodeURIComponent(l.token)}/status`, { method: 'POST', body: JSON.stringify({ active }) }),
      active ? L('ლინკი ისევ მუშაობს', 'Link is active again') : L('ლინკი გაუქმდა', 'Link cancelled'));

  const remove = (l: InviteLink) =>
    confirmAction({
      title: L('ლინკის წაშლა', 'Delete link'),
      message:
        l.kind === 'personal'
          ? L(`წაიშლება ლინკი „${l.label || l.token}“ და მისით გაცემული ყველა ბილეთი${l.claimedBy ? ` (${l.quantity}, ${l.claimedBy.name})` : ''}. მათი QR კოდები აღარ იმუშავებს.`,
              `The link and all tickets issued through it will be deleted. Their QR codes stop working.`)
          : L(`წაიშლება ლინკი „${l.label || l.token}“, მისი ${l.registrations} რეგისტრაცია და მათი ბილეთები. QR კოდები აღარ იმუშავებს.`,
              `The link, its ${l.registrations} registrations and their tickets will be deleted.`),
      confirmLabel: L('წაშლა', 'Delete'),
      destructive: true,
      onConfirm: () =>
        act(`del-${l.token}`, async () => {
          const path = l.main ? `/events/${selectedEventId}/invites/delete` : `/events/${selectedEventId}/invites/links/${encodeURIComponent(l.token)}/delete`;
          const res = await apiFetch<{ deleted: number }>(path, { method: 'POST' });
          showToast(L(`ლინკი წაიშალა (${res.deleted} ბილეთი)`, `Link deleted (${res.deleted} tickets)`), 'success');
        }),
    });

  const statusPill = (l: InviteLink) => {
    const [ka, en, cls] =
      l.status === 'cancelled'
        ? ['გაუქმებული', 'Cancelled', 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300']
        : l.status === 'used'
          ? ['გამოყენებული', 'Used', 'bg-violet-50 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300']
          : ['მოქმედი', 'Active', 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'];
    return <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${cls}`}>{L(ka, en)}</span>;
  };

  return (
    <section className="surface-card p-5">
      <div className="flex items-center gap-2">
        <Link2 className="h-4 w-4 text-indigo-500" />
        <h3 className="text-sm font-bold">{L('ლინკები', 'Links')}</h3>
        {links && <span className="font-mono text-xs text-slate-400">({links.length})</span>}
      </div>
      <p className="mt-0.5 text-xs text-slate-500">
        {L('საერთო ლინკზე ნებისმიერი რეგისტრირდება. პერსონალური ლინკი ერთ ადამიანს აძლევს ზუსტად მითითებულ რაოდენობას — შეიყვანს მონაცემებს და მიიღებს ყველა ბილეთს. ლინკების რაოდენობა შეუზღუდავია.',
          'Anyone can register on a shared link. A personal link gives one person exactly the set number of tickets. Create as many links as you like.')}
      </p>

      {canEdit && (
        <form onSubmit={create} className="mt-4 grid gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700 sm:grid-cols-[auto_1fr_auto_auto] sm:items-end">
          <div className="flex rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
            {(['personal', 'common'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setForm({ ...form, kind: k })}
                aria-pressed={form.kind === k}
                className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-bold ${form.kind === k ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white' : 'text-slate-500'}`}
              >
                {k === 'personal' ? <UserRound className="h-3.5 w-3.5" /> : <Users className="h-3.5 w-3.5" />}
                {k === 'personal' ? L('პერსონალური', 'Personal') : L('საერთო', 'Shared')}
              </button>
            ))}
          </div>
          <label className="block">
            <span className="mb-1 block text-[11px] font-semibold text-slate-500">{form.kind === 'personal' ? L('ვისთვის (შენიშვნა)', 'For whom (note)') : L('სახელი (მაგ. Facebook)', 'Name (e.g. Facebook)')}</span>
            <input value={form.label} maxLength={80} onChange={(e) => setForm({ ...form, label: e.target.value })} className="field" placeholder={form.kind === 'personal' ? L('მაგ. ნიკა — სპონსორი', 'e.g. Nika — sponsor') : ''} />
          </label>
          {form.kind === 'personal' && (
            <label className="block">
              <span className="mb-1 block text-[11px] font-semibold text-slate-500">{L('ბილეთები', 'Tickets')}</span>
              <input type="number" inputMode="numeric" min={1} max={5000} value={form.quantity} onChange={(e) => setForm({ ...form, quantity: num(e.target.value) })} className="field w-28 tabular-nums" />
            </label>
          )}
          <button type="submit" disabled={busy === 'create'} className="btn-primary min-h-11">
            {busy === 'create' ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            {L('ლინკის შექმნა', 'Create link')}
          </button>
        </form>
      )}

      <div className="mt-4 space-y-2">
        {links === null ? (
          <div className="grid h-16 place-items-center"><LoaderCircle className="h-4 w-4 animate-spin text-slate-400" /></div>
        ) : links.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-200 p-5 text-center text-xs text-slate-500 dark:border-slate-700">{L('ჯერ ლინკი არ არის.', 'No links yet.')}</p>
        ) : (
          links.map((l) => (
            <div key={l.token} className={`rounded-xl border p-3 ${l.status === 'cancelled' ? 'border-slate-200 opacity-60 dark:border-slate-800' : 'border-slate-200 dark:border-slate-700'}`}>
              <div className="flex flex-wrap items-center gap-2">
                {l.kind === 'personal' ? <UserRound className="h-4 w-4 text-violet-500" /> : <Users className="h-4 w-4 text-indigo-500" />}
                <span className="text-sm font-bold">
                  {l.label || (l.kind === 'personal' ? L('პერსონალური ლინკი', 'Personal link') : L('საერთო ლინკი', 'Shared link'))}
                </span>
                {l.main && <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300">{L('მთავარი', 'Main')}</span>}
                {statusPill(l)}
                <span className="ml-auto text-xs text-slate-500">
                  {l.kind === 'personal'
                    ? l.claimedBy
                      ? L(`${l.quantity} ბილეთი · ${l.claimedBy.name} (${l.claimedBy.phone})`, `${l.quantity} tickets · ${l.claimedBy.name} (${l.claimedBy.phone})`)
                      : L(`${l.quantity} ბილეთი · ჯერ არ გამოუყენებიათ`, `${l.quantity} tickets · not used yet`)
                    : L(`${l.registrations} რეგისტრაცია`, `${l.registrations} registrations`)}
                </span>
              </div>
              <div className="mt-2 flex items-center gap-2 rounded-lg bg-slate-50 p-1 pl-2.5 dark:bg-slate-950">
                <code className="min-w-0 flex-1 truncate text-[11px] text-slate-600 dark:text-slate-300">{url(l.token)}</code>
                <button type="button" onClick={() => copy(l.token)} className="btn-secondary min-h-8 px-2.5 text-xs"><Copy className="h-3.5 w-3.5" />{L('კოპირება', 'Copy')}</button>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <a href={url(l.token)} target="_blank" rel="noreferrer" className="btn-secondary min-h-8 px-2.5 text-xs"><ExternalLink className="h-3.5 w-3.5" />{L('გახსნა', 'Open')}</a>
                <button type="button" onClick={() => share(l)} className="btn-secondary min-h-8 px-2.5 text-xs"><Share2 className="h-3.5 w-3.5" />{L('გაზიარება', 'Share')}</button>
                {l.claimedBy && (
                  <button type="button" onClick={() => onOpenRegistration(l.claimedBy!.registrationId)} className="btn-secondary min-h-8 px-2.5 text-xs">{L('ბილეთების ნახვა', 'View tickets')}</button>
                )}
                {canEdit && (
                  <>
                    {l.status === 'cancelled' ? (
                      <button type="button" disabled={Boolean(busy)} onClick={() => setActive(l, true)} className="btn-secondary min-h-8 px-2.5 text-xs text-emerald-700"><Play className="h-3.5 w-3.5" />{L('ჩართვა', 'Turn on')}</button>
                    ) : (
                      <button type="button" disabled={Boolean(busy)} onClick={() => setActive(l, false)} className="btn-secondary min-h-8 px-2.5 text-xs text-rose-700"><Ban className="h-3.5 w-3.5" />{L('გაუქმება', 'Cancel')}</button>
                    )}
                    <button type="button" disabled={Boolean(busy)} onClick={() => remove(l)} className="btn-secondary min-h-8 border-red-200 px-2.5 text-xs font-bold text-red-700 hover:bg-red-50 dark:border-red-900 dark:hover:bg-red-950/40"><Trash2 className="h-3.5 w-3.5" />{L('წაშლა ბილეთებით', 'Delete + tickets')}</button>
                  </>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
};
