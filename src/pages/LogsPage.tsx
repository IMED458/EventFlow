import React, { useCallback, useEffect, useState } from 'react';
import { RotateCcw, ShieldAlert } from 'lucide-react';
import { useApp } from '../contexts/AppContext';

export const LogsPage: React.FC = () => {
  const { selectedEventId, apiFetch, can, t, lang, showToast, refreshEventContext } = useApp();
  const [tab, setTab] = useState<'admissions' | 'scans' | 'audit'>('admissions');
  const [admissions, setAdmissions] = useState<Array<Record<string, any>>>([]);
  const [scanAttempts, setScanAttempts] = useState<Array<Record<string, any>>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, any>>>([]);
  const [reverseTarget, setReverseTarget] = useState<Record<string, any> | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  const load = useCallback(async () => {
    if (!selectedEventId) return;
    const logsRes = await apiFetch<{ admissions: any[]; scanAttempts: any[] }>(
      `/events/${selectedEventId}/checkin/logs`
    );
    setAdmissions(logsRes.admissions);
    setScanAttempts(logsRes.scanAttempts);

    if (can('audit:view')) {
      const audRes = await apiFetch<{ auditLogs: any[] }>(`/events/${selectedEventId}/audit-logs`);
      setAuditLogs(audRes.auditLogs);
    }
  }, [selectedEventId, apiFetch, can]);

  useEffect(() => {
    load();
  }, [load]);

  const handleReverse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseTarget) return;
    try {
      await apiFetch(`/events/${selectedEventId}/checkin/reverse`, {
        method: 'POST',
        body: JSON.stringify({
          transactionId: reverseTarget.id,
          reason: reverseReason,
        }),
      });
      setReverseTarget(null);
      setReverseReason('');
      await Promise.all([load(), refreshEventContext()]);
      showToast(lang === 'ka' ? 'შესვლა გაუქმდა და აუდიტში დაფიქსირდა' : 'Admission reversed and logged', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Reversal failed', 'error');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 w-fit">
        <button
          type="button"
          onClick={() => setTab('admissions')}
          className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold ${
            tab === 'admissions' ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500'
          }`}
        >
          {lang === 'ka' ? 'შესვლის რეესტრი' : 'Admission Ledger'} ({admissions.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('scans')}
          className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold ${
            tab === 'scans' ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500'
          }`}
        >
          {lang === 'ka' ? 'უარყოფილი სკანები' : 'Rejected Scans'} ({scanAttempts.length})
        </button>
        {can('audit:view') && (
          <button
            type="button"
            onClick={() => setTab('audit')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold ${
              tab === 'audit' ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500'
            }`}
          >
            {lang === 'ka' ? 'აუდიტის ჟურნალი' : 'Audit Trail'} ({auditLogs.length})
          </button>
        )}
      </div>

      {tab === 'admissions' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">{lang === 'ka' ? 'დრო' : 'Time'}</th>
                  <th className="px-4 py-3">{lang === 'ka' ? 'სტუმარი / ბილეთი' : 'Guest / Ticket'}</th>
                  <th className="px-4 py-3">{lang === 'ka' ? 'მეთოდი' : 'Method'}</th>
                  <th className="px-4 py-3">{lang === 'ka' ? 'გეითი / ოპერატორი' : 'Gate / Operator'}</th>
                  <th className="px-4 py-3 text-right">{lang === 'ka' ? 'რაოდენობა' : 'Count'}</th>
                  <th className="px-4 py-3">{t.common.status}</th>
                  <th className="px-4 py-3 text-right">{t.common.actions}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {admissions.map((a) => (
                  <tr key={a.id}>
                    <td className="px-4 py-3 font-mono tabular-nums">{new Date(a.created_at).toLocaleString('en-GB')}</td>
                    <td className="px-4 py-3">
                      <div className="font-semibold">{a.guest_name || a.ticket_number}</div>
                      <div className="text-slate-400 font-mono">{a.ticket_number} · {a.category_name}</div>
                    </td>
                    <td className="px-4 py-3 uppercase font-mono">{a.method}</td>
                    <td className="px-4 py-3">
                      <div>{a.gate_name || '—'}</div>
                      <div className="text-slate-400">{a.operator_name}</div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold tabular-nums">
                      <span className={a.people_count < 0 ? 'text-red-600' : 'text-emerald-600'}>
                        {a.people_count > 0 ? `+${a.people_count}` : a.people_count}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono">
                      {a.action_type === 'reversal'
                        ? 'REVERSAL'
                        : a.status === 'reversed'
                          ? 'REVERSED'
                          : 'COMMITTED'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {can('checkin:reverse') && a.action_type === 'admit' && a.status === 'committed' && (
                        <button
                          type="button"
                          onClick={() => setReverseTarget(a)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/30"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>{lang === 'ka' ? 'გაუქმება' : 'Reverse'}</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'scans' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">{lang === 'ka' ? 'დრო' : 'Time'}</th>
                  <th className="px-4 py-3">{lang === 'ka' ? 'შედეგი' : 'Code'}</th>
                  <th className="px-4 py-3">{lang === 'ka' ? 'ბილეთი / ტოკენი' : 'Ticket / Prefix'}</th>
                  <th className="px-4 py-3">{lang === 'ka' ? 'გეითი' : 'Gate'}</th>
                  <th className="px-4 py-3">{lang === 'ka' ? 'შეტყობინება' : 'Message'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {scanAttempts.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-3 font-mono tabular-nums">{new Date(s.created_at).toLocaleString('en-GB')}</td>
                    <td className="px-4 py-3 font-mono font-semibold text-red-600 flex items-center gap-1.5">
                      <ShieldAlert className="w-3.5 h-3.5" />
                      <span>{s.result_code}</span>
                    </td>
                    <td className="px-4 py-3 font-mono">{s.ticket_number || s.raw_token_prefix || '—'}</td>
                    <td className="px-4 py-3">{s.gate_name || '—'}</td>
                    <td className="px-4 py-3">{s.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'audit' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">{lang === 'ka' ? 'დრო' : 'Time'}</th>
                  <th className="px-4 py-3">{lang === 'ka' ? 'მომხმარებელი' : 'Actor'}</th>
                  <th className="px-4 py-3">{lang === 'ka' ? 'ქმედება' : 'Action'}</th>
                  <th className="px-4 py-3">{lang === 'ka' ? 'ობიექტი' : 'Target'}</th>
                  <th className="px-4 py-3">{lang === 'ka' ? 'დეტალები' : 'Details'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {auditLogs.map((al) => (
                  <tr key={al.id}>
                    <td className="px-4 py-3 font-mono tabular-nums">{new Date(al.created_at).toLocaleString('en-GB')}</td>
                    <td className="px-4 py-3">{al.actor_name || al.actor_email || 'System'}</td>
                    <td className="px-4 py-3 font-mono font-semibold">{al.action}</td>
                    <td className="px-4 py-3 font-mono">{al.target_type}:{al.target_id.slice(0, 12)}</td>
                    <td className="px-4 py-3 font-mono text-[11px] text-slate-500 max-w-xs truncate">
                      {al.after_json || al.before_json || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Reversal Modal */}
      {reverseTarget && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form onSubmit={handleReverse} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h3 className="text-base font-bold">{lang === 'ka' ? 'შესვლის გაუქმება (Reversal)' : 'Reverse Admission'}</h3>
            <p className="text-xs text-slate-500">
              {reverseTarget.guest_name || reverseTarget.ticket_number} (+{reverseTarget.people_count})
            </p>
            <div>
              <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'გაუქმების მიზეზი *' : 'Reason *'}</label>
              <input
                required
                minLength={2}
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                placeholder={lang === 'ka' ? 'მაგ: ოპერატორის შეცდომით სკანირება' : 'e.g. Accidental scan'}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReverseTarget(null)} className="rounded-lg border px-4 py-2 text-xs">{t.common.cancel}</button>
              <button type="submit" className="rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white">
                {t.common.confirm}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
