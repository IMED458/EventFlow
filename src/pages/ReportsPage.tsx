import React, { useCallback, useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import { Download, FileText, Printer } from 'lucide-react';
import { useApp } from '../contexts/AppContext';

export const ReportsPage: React.FC = () => {
  const { selectedEventId, selectedEvent, apiFetch, t, lang } = useApp();
  const [report, setReport] = useState<{
    stats: any;
    unusedInvitations: Array<Record<string, any>>;
    guestListAttendance: Array<Record<string, any>>;
  } | null>(null);

  const load = useCallback(async () => {
    if (!selectedEventId) return;
    const res = await apiFetch<any>(`/events/${selectedEventId}/reports`);
    setReport(res);
  }, [selectedEventId, apiFetch]);

  useEffect(() => {
    load();
  }, [load]);

  if (!report || !report.stats) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500">
        {t.common.loading}
      </div>
    );
  }

  const s = report.stats;

  const exportWorkbook = (format: 'xlsx' | 'csv') => {
    const wb = XLSX.utils.book_new();
    const catSheet = XLSX.utils.json_to_sheet(
      (s.byCategory || []).map((c: any) => ({
        Category: c.name,
        Allocated: c.totalQuantity,
        Issued: c.issuedCount,
        Remaining: c.remainingCount,
        Revoked: c.revokedCount,
        CheckedInPeople: c.checkedInPeople,
        UniquePassesUsed: c.uniqueUsedCount,
      }))
    );
    XLSX.utils.book_append_sheet(wb, catSheet, 'Categories');

    if (format === 'xlsx') {
      const listSheet = XLSX.utils.json_to_sheet(report.guestListAttendance);
      XLSX.utils.book_append_sheet(wb, listSheet, 'GuestLists');
      const unusedSheet = XLSX.utils.json_to_sheet(report.unusedInvitations);
      XLSX.utils.book_append_sheet(wb, unusedSheet, 'UnusedPasses');
    }

    XLSX.writeFile(wb, `${selectedEvent?.name || 'event'}_report.${format}`);
  };

  const exportPdfSummary = () => {
    const pdf = new jsPDF();
    pdf.setFontSize(16);
    pdf.text(`EventFlow Report: ${selectedEvent?.name || ''}`, 14, 20);
    pdf.setFontSize(10);
    pdf.text(`Venue: ${selectedEvent?.venue_name || ''} | Capacity: ${s.totalCapacity}`, 14, 28);
    pdf.text(`Issued Passes: ${s.totalIssuedPasses} | People Admitted: ${s.totalPeopleAdmitted} | Unique Passes Used: ${s.uniquePassesUsed}`, 14, 36);
    pdf.text(`QR Admissions: ${s.qrAdmissions} | Manual List Admissions: ${s.manualAdmissions}`, 14, 43);
    pdf.text(`Invalid Scans: ${s.invalidScanAttempts} | Denied: ${s.deniedEntries} | Revoked Attempts: ${s.revokedPassAttempts}`, 14, 50);

    let y = 62;
    pdf.setFontSize(12);
    pdf.text('Category Breakdown:', 14, y);
    y += 8;
    pdf.setFontSize(10);
    for (const c of s.byCategory || []) {
      pdf.text(`${c.name}: Issued ${c.issuedCount}/${c.totalQuantity} | Checked-in: ${c.checkedInPeople}`, 14, y);
      y += 7;
    }
    pdf.save(`${selectedEvent?.name || 'event'}_summary.pdf`);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <div>
          <h2 className="text-lg font-bold">{t.nav.reports}</h2>
          <p className="text-xs text-slate-500">{selectedEvent?.name}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => exportWorkbook('csv')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{t.common.exportCsv}</span>
          </button>
          <button
            type="button"
            onClick={() => exportWorkbook('xlsx')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{t.common.exportXlsx}</span>
          </button>
          <button
            type="button"
            onClick={exportPdfSummary}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>{t.common.exportPdf}</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>{lang === 'ka' ? 'ბეჭდვა' : 'Print'}</span>
          </button>
        </div>
      </div>

      {/* Summary Numbers */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <span className="text-xs text-slate-500 block">{lang === 'ka' ? 'შესული ადამიანები' : 'Admitted People'}</span>
          <span className="text-xl font-bold tabular-nums text-emerald-600">{s.totalPeopleAdmitted}</span>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <span className="text-xs text-slate-500 block">{lang === 'ka' ? 'გაცემული ბილეთი' : 'Issued Passes'}</span>
          <span className="text-xl font-bold tabular-nums">{s.totalIssuedPasses}</span>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <span className="text-xs text-slate-500 block">{lang === 'ka' ? 'გამოუყენებელი' : 'Unused Passes'}</span>
          <span className="text-xl font-bold tabular-nums">{report.unusedInvitations.length}</span>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <span className="text-xs text-slate-500 block">{lang === 'ka' ? 'გაუქმებული' : 'Revoked'}</span>
          <span className="text-xl font-bold tabular-nums text-red-600">{s.totalRevokedPasses}</span>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <span className="text-xs text-slate-500 block">{lang === 'ka' ? 'უარი შესვლაზე' : 'Denied / Invalid'}</span>
          <span className="text-xl font-bold tabular-nums text-amber-600">
            {s.invalidScanAttempts + s.deniedEntries + s.revokedPassAttempts}
          </span>
        </div>
      </div>

      {/* Guest List Attendance */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 font-semibold text-sm">
            {lang === 'ka' ? 'სტუმრების სიების დასწრება' : 'Guest-List Attendance'}
          </div>
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-2.5">{lang === 'ka' ? 'სია' : 'List'}</th>
                <th className="px-4 py-2.5 text-right">{lang === 'ka' ? 'სულ სტუმარი' : 'Total'}</th>
                <th className="px-4 py-2.5 text-right">{lang === 'ka' ? 'შესული' : 'Checked In'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {report.guestListAttendance.map((gl) => (
                <tr key={gl.id}>
                  <td className="px-4 py-2.5 font-medium">{gl.name}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{gl.total_guests}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-emerald-600">{gl.checked_in_guests}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Unused Invitations */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 font-semibold text-sm">
            {lang === 'ka' ? 'გამოუყენებელი მოსაწვევები' : 'Unused Invitations'} ({report.unusedInvitations.length})
          </div>
          <div className="max-h-72 overflow-y-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-2.5">#</th>
                  <th className="px-4 py-2.5">{lang === 'ka' ? 'სტუმარი' : 'Guest'}</th>
                  <th className="px-4 py-2.5">{lang === 'ka' ? 'კატეგორია' : 'Category'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {report.unusedInvitations.map((u) => (
                  <tr key={u.id}>
                    <td className="px-4 py-2 font-mono">{u.ticket_number}</td>
                    <td className="px-4 py-2">{u.guest_name || 'უსახელო'}</td>
                    <td className="px-4 py-2">{u.category_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
