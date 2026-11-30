import React, { useCallback, useEffect, useState } from 'react';
import { Crown, Link2, ListChecks, LoaderCircle, Mail, Plus, Sparkles, Ticket } from 'lucide-react';
import { useApp } from '../../contexts/AppContext';

export type WorkspaceTab = 'event-dashboard' | 'guests' | 'tickets' | 'invites' | 'design' | 'reports' | 'setup';

interface Category {
  id: string;
  name: string;
  color: string;
  total_quantity: number;
  active_issued: number;
  checked_in_people: number;
  is_active: number;
  unlimited?: boolean;
}

interface Summary {
  stats: { totalPeopleAdmitted: number; totalExpectedAttendees: number; totalCapacity: number; uniquePassesUsed: number; totalIssuedPasses: number } | null;
  invites: { enabled: boolean; totalLimit: number; allocated: number; used: number; registrations: number; available: number };
  guests: { total: number; checkedIn: number; vip: number };
}

type Kind = 'tickets' | 'invitations' | 'vip' | 'backstage';

function kindOf(name: string): Kind | 'public' | 'other' {
  const n = name.toLowerCase();
  if (n.includes('public invitation')) return 'public';
  if (n.includes('backstage') || n.includes('ბექსთეიჯ')) return 'backstage';
  if (n.includes('vip')) return 'vip';
  if (n.includes('invitation') || n.includes('მოსაწვ')) return 'invitations';
  if (n.includes('general') || n.includes('ticket') || n.includes('ბილეთ')) return 'tickets';
  return 'other';
}

/** "How many of each" — the first thing an organizer sees inside an event. Every number is editable in place. */
export const EventOverviewPanel: React.FC<{ onOpenTab: (t: WorkspaceTab) => void }> = ({ onOpenTab }) => {
  const { selectedEventId, apiFetch, can, lang, showToast, zones, gates } = useApp();
  const L = (ka: string, en: string) => (lang === 'ka' ? ka : en);
  const [cats, setCats] = useState<Category[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState<Kind | null>(null);

  const load = useCallback(async () => {
    if (!selectedEventId) return;
    try {
      const [c, s] = await Promise.all([
        apiFetch<{ categories: Category[] }>(`/events/${selectedEventId}/categories`),
        apiFetch<Summary>(`/events/${selectedEventId}/summary`),
      ]);
      setCats(c.categories);
      setSummary(s);
    } catch {
      // permissions may hide some data
    } finally {
      setLoading(false);
    }
  }, [selectedEventId, apiFetch]);

  useEffect(() => {
    setLoading(true);
    load();
  }, [load]);

  const saveQty = async (cat: Category, value: number) => {
    if (!Number.isFinite(value) || value < 1 || value === Number(cat.total_quantity)) return;
    try {
      await apiFetch(`/events/${selectedEventId}/categories/${cat.id}`, { method: 'PATCH', body: JSON.stringify({ totalQuantity: value }) });
      showToast(L('რაოდენობა განახლდა', 'Quantity updated'), 'success');
      load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Error', 'error');
    }
  };

  const createCategory = async (kind: Kind) => {
    setCreating(kind);
    const zoneCode = kind === 'vip' ? 'VIP' : kind === 'backstage' ? 'BACKSTAGE' : 'GENERAL';
    const main = zones.find((z) => String(z.code) === 'GENERAL') || zones.find((z) => Number(z.is_restricted) === 0);
    const special = zones.find((z) => String(z.code) === zoneCode);
    const zoneIds = [main?.id, kind === 'vip' || kind === 'backstage' ? special?.id : null].filter(Boolean) as string[];
    const preset = {
      tickets: { name: 'General Admission', color: '#2563EB' },
      invitations: { name: 'Regular Invitation', color: '#0D9488' },
      vip: { name: 'VIP Invitation', color: '#D97706' },
      backstage: { name: 'Backstage', color: '#DB2777' },
    }[kind];
    try {
      await apiFetch(`/events/${selectedEventId}/categories`, {
        method: 'POST',
        body: JSON.stringify({
          ...preset,
          totalQuantity: kind === 'backstage' ? 30 : kind === 'vip' ? 50 : 100,
          allowedZoneIds: zoneIds,
          allowedGateIds: gates.map((g) => String(g.id)),
        }),
      });
      showToast(L('დაემატა', 'Added'), 'success');
      load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Error', 'error');
    } finally {
      setCreating(null);
    }
  };

  if (loading && !summary) {
    return <div className="surface-card grid min-h-40 place-items-center"><LoaderCircle className="h-5 w-5 animate-spin text-slate-400" /></div>;
  }

  const byKind = (k: Kind) => cats.filter((c) => kindOf(c.name) === k);
  const others = cats.filter((c) => kindOf(c.name) === 'other');
  const canManage = can('category:manage');

  const cards: Array<{ kind: Kind; label: string; icon: React.ReactNode; tab: WorkspaceTab; tint: string }> = [
    { kind: 'tickets', label: L('ბილეთები', 'Tickets'), icon: <Ticket className="h-4 w-4" />, tab: 'tickets', tint: 'text-blue-600 bg-blue-50 dark:bg-blue-950/40' },
    { kind: 'invitations', label: L('ინვაითები', 'Invitations'), icon: <Mail className="h-4 w-4" />, tab: 'tickets', tint: 'text-teal-600 bg-teal-50 dark:bg-teal-950/40' },
    { kind: 'vip', label: 'VIP', icon: <Crown className="h-4 w-4" />, tab: 'tickets', tint: 'text-amber-600 bg-amber-50 dark:bg-amber-950/40' },
    { kind: 'backstage', label: L('ბექსთეიჯი', 'Backstage'), icon: <Sparkles className="h-4 w-4" />, tab: 'tickets', tint: 'text-pink-600 bg-pink-50 dark:bg-pink-950/40' },
  ];

  const admitted = summary?.stats?.totalPeopleAdmitted ?? 0;
  const expected = summary?.stats?.totalExpectedAttendees ?? 0;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((card) => {
          const list = byKind(card.kind);
          if (list.length === 0) {
            return (
              <div key={card.kind} className="surface-card flex items-center justify-between gap-3 border-dashed p-4">
                <div className="flex items-center gap-3">
                  <span className={`grid h-9 w-9 place-items-center rounded-xl ${card.tint}`}>{card.icon}</span>
                  <div>
                    <p className="text-sm font-bold">{card.label}</p>
                    <p className="text-xs text-slate-500">{L('ჯერ არ არის', 'Not set up')}</p>
                  </div>
                </div>
                {canManage && (
                  <button type="button" disabled={creating === card.kind} onClick={() => createCategory(card.kind)} className="btn-secondary min-h-9 px-3 text-xs">
                    {creating === card.kind ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                    {L('დამატება', 'Add')}
                  </button>
                )}
              </div>
            );
          }
          return list.map((cat) => (
            <CategoryCard key={cat.id} cat={cat} label={list.length > 1 ? cat.name : card.label} icon={card.icon} tint={card.tint}
              canManage={canManage} onSave={saveQty} onOpen={() => onOpenTab(card.tab)} L={L} />
          ));
        })}

        {/* Guest list */}
        <button type="button" onClick={() => onOpenTab('guests')} className="surface-card p-4 text-left transition hover:border-indigo-300">
          <div className="flex items-center gap-3">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40"><ListChecks className="h-4 w-4" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold">{L('სიაში', 'Guest list')}</p>
              <p className="text-xs text-slate-500">{L('სახელით შესვლა', 'Name-based entry')}</p>
            </div>
            <p className="text-2xl font-bold tabular-nums">{summary?.guests.total ?? 0}</p>
          </div>
          <p className="mt-3 text-xs text-slate-500">{summary?.guests.checkedIn ?? 0} {L('შემოვიდა', 'checked in')} · {summary?.guests.vip ?? 0} VIP</p>
        </button>

        {/* Public link */}
        <button type="button" onClick={() => onOpenTab('invites')} className="surface-card p-4 text-left transition hover:border-indigo-300">
          <div className="flex items-center gap-3">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-violet-50 text-violet-600 dark:bg-violet-950/40"><Link2 className="h-4 w-4" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold">{L('ლინკით ინვაითი', 'Invite link')}</p>
              <p className="text-xs text-slate-500">{summary?.invites.enabled ? L('ჩართულია', 'Enabled') : L('გამორთულია — ჩართვა', 'Off — tap to enable')}</p>
            </div>
            <p className="text-2xl font-bold tabular-nums">{summary?.invites.allocated ?? 0}<span className="text-sm text-slate-400">/{summary?.invites.totalLimit ?? 0}</span></p>
          </div>
          <p className="mt-3 text-xs text-slate-500">{summary?.invites.registrations ?? 0} {L('რეგისტრაცია', 'registrations')} · {summary?.invites.used ?? 0} {L('დასკანერდა', 'scanned')}</p>
        </button>

        {others.map((cat) => (
          <CategoryCard key={cat.id} cat={cat} label={cat.name} icon={<Ticket className="h-4 w-4" />} tint="text-slate-600 bg-slate-100 dark:bg-slate-800"
            canManage={canManage} onSave={saveQty} onOpen={() => onOpenTab('tickets')} L={L} />
        ))}
      </div>

      <div className="surface-card flex flex-wrap items-center gap-4 p-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between text-sm">
            <span className="font-bold">{L('შემოსული ადამიანები', 'People inside')}</span>
            <span className="tabular-nums text-slate-500"><b className="text-lg text-slate-900 dark:text-white">{admitted}</b> / {expected}</span>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${expected ? Math.min(100, (admitted / expected) * 100) : 0}%` }} />
          </div>
        </div>
        <button type="button" onClick={() => onOpenTab('reports')} className="btn-secondary min-h-9 px-3 text-xs">{L('სრული რეპორტი', 'Full report')}</button>
      </div>
    </div>
  );
};

const CategoryCard: React.FC<{
  cat: Category;
  label: string;
  icon: React.ReactNode;
  tint: string;
  canManage: boolean;
  onSave: (c: Category, v: number) => void;
  onOpen: () => void;
  L: (ka: string, en: string) => string;
}> = ({ cat, label, icon, tint, canManage, onSave, onOpen, L }) => {
  const [value, setValue] = useState(String(cat.total_quantity));
  useEffect(() => setValue(String(cat.total_quantity)), [cat.total_quantity]);
  const issued = Number(cat.active_issued || 0);
  const total = Number(cat.total_quantity || 0);
  return (
    <div className="surface-card p-4">
      <div className="flex items-center gap-3">
        <span className={`grid h-9 w-9 place-items-center rounded-xl ${tint}`}>{icon}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold">{label}</p>
          <p className="text-xs text-slate-500">{issued} {L('გაცემული', 'issued')} · {Number(cat.checked_in_people || 0)} {L('შემოვიდა', 'in')}</p>
        </div>
        {cat.unlimited ? (
          <p className="text-2xl font-bold" title="Unlimited">∞</p>
        ) : canManage ? (
          <input
            type="number"
            min={1}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onBlur={() => onSave(cat, Number(value))}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            aria-label={L('რამდენი', 'How many')}
            title={L('რამდენი — შეცვალეთ და Enter', 'How many — edit and press Enter')}
            className="w-20 rounded-lg border border-transparent bg-transparent px-1 text-right text-2xl font-bold tabular-nums outline-none hover:border-slate-200 focus:border-indigo-400 dark:hover:border-slate-700"
          />
        ) : (
          <p className="text-2xl font-bold tabular-nums">{total}</p>
        )}
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
        <div className="h-full rounded-full" style={{ width: `${cat.unlimited ? 0 : total ? Math.min(100, (issued / total) * 100) : 0}%`, background: cat.color }} />
      </div>
      <div className="mt-2.5 flex items-center justify-between text-xs">
        <span className="text-slate-500">{cat.unlimited ? L('ლიმიტის გარეშე', 'No limit') : `${Math.max(0, total - issued)} ${L('თავისუფალი', 'left')}`}</span>
        <button type="button" onClick={onOpen} className="font-semibold text-indigo-600 hover:underline dark:text-indigo-400">{L('გენერაცია →', 'Generate →')}</button>
      </div>
    </div>
  );
};
