import React, { useEffect, useState } from 'react';
import { Download, LoaderCircle, Printer } from 'lucide-react';
import * as XLSX from 'xlsx';
import { useApp } from '../../contexts/AppContext';

interface SummaryResponse {
  stats: {
    totalCapacity: number;
    totalIssuedPasses: number;
    totalRevokedPasses: number;
    totalExpectedAttendees: number;
    uniquePassesUsed: number;
    totalPeopleAdmitted: number;
    qrAdmissions: number;
    manualAdmissions: number;
    invalidScanAttempts: number;
    deniedEntries: number;
    byCategory: Array<{ id: string; name: string; color: string; totalQuantity: number; issuedCount: number; revokedCount: number; uniqueUsedCount: number; checkedInPeople: number; expectedPeople: number }>;
    byGate: Array<{ gate_name: string; people_admitted: number; scan_count: number }>;
  } | null;
  invites: { enabled: boolean; totalLimit: number; registrations: number; verifiedRegistrations: number; issued: number; used: number; active: number; revoked: number; available: number };
  guests: { total: number; checkedIn: number; vip: number };
  deniedScans: Record<string, number>;
  lastEntries: Array<{ created_at: string; people_count: number; guest_name: string | null; category_name: string; ticket_number: string }>;
}

/** Final event report: who came in, what was scanned, what was left unused. */
export const EventReportPanel: React.FC = () => {
  const { selectedEventId, selectedEvent, apiFetch, lang, liveStats } = useApp();
  const L = (ka: string, en: string) => (lang === 'ka' ? ka : en);
  const [data, setData] = useState<SummaryResponse | null>(null);

  useEffect(() => {
    if (!selectedEventId) return;
    apiFetch<SummaryResponse>(`/events/${selectedEventId}/summary`).then(setData).catch(() => setData(null));
  }, [selectedEventId, apiFetch, liveStats]);

  if (!data || !data.stats) {
    return <div className="surface-card grid min-h-40 place-items-center"><LoaderCircle className="h-5 w-5 animate-spin text-slate-400" /></div>;
  }
  const st = data.stats;
  const denied = Object.entries(data.deniedScans).reduce((s, [, v]) => s + v, 0);
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');

  const exportXlsx = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
      { Metric: 'People admitted', Value: st.totalPeopleAdmitted },
      { Metric: 'Expected', Value: st.totalExpectedAttendees },
      { Metric: 'Passes issued (valid)', Value: st.totalIssuedPasses },
      { Metric: 'Passes scanned', Value: st.uniquePassesUsed },
      { Metric: 'Passes revoked', Value: st.totalRevokedPasses },
      { Metric: 'QR admissions', Value: st.qrAdmissions },
      { Metric: 'Manual (list) admissions', Value: st.manualAdmissions },
      { Metric: 'Guest list total', Value: data.guests.total },
      { Metric: 'Guest list checked in', Value: data.guests.checkedIn },
      { Metric: 'Link registrations', Value: data.invites.registrations },
      { Metric: 'Link invitations issued', Value: data.invites.issued },
      { Metric: 'Link invitations scanned', Value: data.invites.used },
      { Metric: 'Denied scans', Value: denied },
    ]), 'Summary');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(st.byCategory.map((c) => ({
      Category: c.name, Limit: c.totalQuantity, Issued: c.issuedCount, Scanned: c.uniqueUsedCount, PeopleIn: c.checkedInPeople, Revoked: c.revokedCount,
    }))), 'By category');
    XLSX.writeFile(wb, `report_${(selectedEvent?.name || 'event').replace(/\s+/g, '_')}.xlsx`);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold">{L('სრული რეპორტი', 'Full report')}</h3>
          <p className="text-xs text-slate-500">{selectedEvent?.name}</p>
        </div>
        <div className="no-print flex gap-2">
          <button type="button" onClick={exportXlsx} className="btn-secondary min-h-9 px-3 text-xs"><Download className="h-3.5 w-3.5" />Excel</button>
          <button type="button" onClick={() => window.print()} className="btn-secondary min-h-9 px-3 text-xs"><Printer className="h-3.5 w-3.5" />{L('ბეჭდვა / PDF', 'Print / PDF')}</button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Big label={L('შემოვიდა ადამიანი', 'People admitted')} value={st.totalPeopleAdmitted} sub={`${pct(st.totalPeopleAdmitted, st.totalExpectedAttendees)} ${L('მოსალოდნელიდან', 'of expected')} (${st.totalExpectedAttendees})`} tone="emerald" />
        <Big label={L('დასკანერდა ბილეთი/ინვაითი', 'Passes scanned')} value={st.uniquePassesUsed} sub={`${st.totalIssuedPasses} ${L('გაცემულიდან', 'issued')}`} tone="indigo" />
        <Big label={L('სიით შესული', 'Admitted from list')} value={data.guests.checkedIn} sub={`${data.guests.total} ${L('სიაში', 'on the list')}`} tone="sky" />
        <Big label={L('უარყოფილი სკანირება', 'Denied scans')} value={denied} sub={`${data.deniedScans.ALREADY_USED || 0} ${L('განმეორებითი', 'repeat')} · ${data.deniedScans.REVOKED || 0} ${L('გაუქმებული', 'revoked')}`} tone="rose" />
      </div>

      <section className="surface-card overflow-hidden">
        <h4 className="border-b border-slate-100 px-4 py-3 text-sm font-bold dark:border-slate-800">{L('ტიპების მიხედვით', 'By type')}</h4>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wider text-slate-500 dark:bg-slate-950/50">
              <tr>
                <th className="px-4 py-2.5">{L('ტიპი', 'Type')}</th>
                <th className="px-4 py-2.5 text-right">{L('ლიმიტი', 'Limit')}</th>
                <th className="px-4 py-2.5 text-right">{L('გაცემული', 'Issued')}</th>
                <th className="px-4 py-2.5 text-right">{L('დასკანერდა', 'Scanned')}</th>
                <th className="px-4 py-2.5 text-right">{L('შემოვიდა', 'People in')}</th>
                <th className="px-4 py-2.5 text-right">{L('არ მოსულა', 'No-show')}</th>
                <th className="px-4 py-2.5 text-right">{L('გაუქმდა', 'Revoked')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {st.byCategory.map((c) => (
                <tr key={c.id}>
                  <td className="px-4 py-2.5 font-semibold"><span className="mr-2 inline-block h-2 w-2 rounded-full" style={{ background: c.color }} />{c.name}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-slate-500">{c.totalQuantity}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{c.issuedCount}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums font-semibold">{c.uniqueUsedCount}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{c.checkedInPeople}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-slate-500">{Math.max(0, c.issuedCount - c.uniqueUsedCount)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-slate-500">{c.revokedCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="surface-card p-4">
          <h4 className="text-sm font-bold">{L('ლინკით ინვაითები', 'Link invitations')}</h4>
          {data.invites.enabled || data.invites.registrations > 0 ? (
            <dl className="mt-3 grid grid-cols-2 gap-y-2 text-sm">
              <dt className="text-slate-500">{L('რეგისტრაცია', 'Registrations')}</dt><dd className="text-right tabular-nums font-semibold">{data.invites.registrations}</dd>
              <dt className="text-slate-500">{L('გაცემული ინვაითი', 'Issued')}</dt><dd className="text-right tabular-nums font-semibold">{data.invites.issued} / {data.invites.totalLimit}</dd>
              <dt className="text-slate-500">{L('დასკანერდა', 'Scanned')}</dt><dd className="text-right tabular-nums font-semibold">{data.invites.used}</dd>
              <dt className="text-slate-500">{L('არ მოსულა', 'Not used')}</dt><dd className="text-right tabular-nums font-semibold">{data.invites.active}</dd>
              <dt className="text-slate-500">{L('გაუქმდა', 'Revoked')}</dt><dd className="text-right tabular-nums font-semibold">{data.invites.revoked}</dd>
            </dl>
          ) : (
            <p className="mt-3 text-xs text-slate-500">{L('საჯარო ლინკი არ გამოყენებულა.', 'The public link was not used.')}</p>
          )}
        </section>
        <section className="surface-card p-4">
          <h4 className="text-sm font-bold">{L('შესასვლელების მიხედვით', 'By gate')}</h4>
          <ul className="mt-3 space-y-2 text-sm">
            {st.byGate.length === 0 && <li className="text-xs text-slate-500">—</li>}
            {st.byGate.map((g) => (
              <li key={g.gate_name} className="flex justify-between"><span className="text-slate-600 dark:text-slate-300">{g.gate_name}</span><span className="tabular-nums font-semibold">{g.people_admitted}</span></li>
            ))}
          </ul>
        </section>
      </div>

      <section className="surface-card overflow-hidden">
        <h4 className="border-b border-slate-100 px-4 py-3 text-sm font-bold dark:border-slate-800">{L('ბოლო შესვლები', 'Latest entries')}</h4>
        <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
          {data.lastEntries.length === 0 && <li className="p-6 text-center text-xs text-slate-500">{L('ჯერ არავინ შემოსულა', 'No entries yet')}</li>}
          {data.lastEntries.map((e, i) => (
            <li key={i} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="min-w-0 truncate"><b>{e.guest_name || e.ticket_number}</b> <span className="text-xs text-slate-500">· {e.category_name}</span></span>
              <span className="shrink-0 text-xs tabular-nums text-slate-500">+{e.people_count} · {e.created_at.slice(11, 16)}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
};

const Big: React.FC<{ label: string; value: number; sub: string; tone: 'emerald' | 'indigo' | 'sky' | 'rose' }> = ({ label, value, sub, tone }) => {
  const color = { emerald: 'text-emerald-600', indigo: 'text-indigo-600', sky: 'text-sky-600', rose: 'text-rose-600' }[tone];
  return (
    <div className="surface-card p-4">
      <p className="text-xs font-semibold text-slate-500">{label}</p>
      <p className={`mt-1 text-3xl font-bold tabular-nums ${color}`}>{value}</p>
      <p className="mt-1 text-[11px] text-slate-500">{sub}</p>
    </div>
  );
};
