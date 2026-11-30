import React, { useCallback, useEffect, useState } from 'react';
import { Download, Eye, FileText, FolderArchive, Sparkles, X } from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import {
  InvitationPassPayload,
  InvitationTemplate,
  downloadBulkInvitationsPdf,
  downloadBulkInvitationsZip,
  downloadSingleInvitationPdf,
  generateSingleInvitationPng,
} from '../lib/invitationRenderer';

export const InvitationGalleryPage: React.FC = () => {
  const { selectedEventId, apiFetch, can, t, lang, showToast } = useApp();

  const [templates, setTemplates] = useState<InvitationTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [passes, setPasses] = useState<Array<Record<string, any>>>([]);
  const [selectedPassIds, setSelectedPassIds] = useState<string[]>([]);
  const [busyMsg, setBusyMsg] = useState('');
  const [previewImg, setPreviewImg] = useState<{ title: string; dataUrl: string; payload: InvitationPassPayload } | null>(null);

  const load = useCallback(async () => {
    if (!selectedEventId) return;
    const [tplRes, passRes] = await Promise.all([
      apiFetch<{ templates: InvitationTemplate[] }>(`/events/${selectedEventId}/templates`),
      apiFetch<{ passes: Array<Record<string, any>> }>(`/events/${selectedEventId}/passes`),
    ]);
    setTemplates(tplRes.templates);
    setPasses(passRes.passes.filter((p) => p.status === 'active' && p.has_qr === 1));
    if (tplRes.templates.length > 0 && !selectedTemplateId) {
      setSelectedTemplateId(tplRes.templates[0].id);
    }
  }, [selectedEventId, apiFetch, selectedTemplateId]);

  useEffect(() => {
    load();
  }, [load]);

  const activeTemplate = templates.find((tpl) => tpl.id === selectedTemplateId) || templates[0];

  const fetchPayloads = async (passIds: string[]): Promise<InvitationPassPayload[]> => {
    const res = await apiFetch<{ items: Array<{ pass: any; qrDataUrl: string }> }>(
      `/events/${selectedEventId}/passes/bulk-qr`,
      {
        method: 'POST',
        body: JSON.stringify({ passIds }),
      }
    );
    return res.items.map((it) => ({
      id: it.pass.id,
      ticket_number: it.pass.ticket_number,
      guest_name: it.pass.guest_name,
      category_name: it.pass.category_name,
      event_name: it.pass.event_name,
      start_at: it.pass.start_at,
      venue_name: it.pass.venue_name,
      allowed_admissions: it.pass.allowed_admissions,
      qrDataUrl: it.qrDataUrl,
    }));
  };

  const handlePreviewSingle = async (passId: string) => {
    if (!activeTemplate) return;
    setBusyMsg(t.common.loading);
    try {
      const payloads = await fetchPayloads([passId]);
      if (payloads.length === 0) return;
      const pngUrl = await generateSingleInvitationPng(activeTemplate, payloads[0]);
      setPreviewImg({
        title: `${payloads[0].guest_name || payloads[0].ticket_number}`,
        dataUrl: pngUrl,
        payload: payloads[0],
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Preview failed', 'error');
    } finally {
      setBusyMsg('');
    }
  };

  const handleBulkExport = async (mode: 'zip' | 'pdf') => {
    if (!activeTemplate || selectedPassIds.length === 0) {
      showToast(lang === 'ka' ? 'აირჩიეთ მინიმუმ ერთი მოსაწვევი' : 'Select at least one pass', 'warning');
      return;
    }
    setBusyMsg(lang === 'ka' ? 'მოსაწვევების გენერაცია...' : 'Generating invitations...');
    try {
      const payloads = await fetchPayloads(selectedPassIds);
      if (mode === 'zip') {
        await downloadBulkInvitationsZip(activeTemplate, payloads, (done, total) => {
          setBusyMsg(`${done} / ${total}`);
        });
      } else {
        await downloadBulkInvitationsPdf(activeTemplate, payloads, (done, total) => {
          setBusyMsg(`${done} / ${total}`);
        });
      }
      await apiFetch(`/events/${selectedEventId}/invitation-artifacts`, {
        method: 'POST',
        body: JSON.stringify({
          passIds: selectedPassIds,
          templateId: activeTemplate.id,
          format: mode,
        }),
      });
      showToast(
        lang === 'ka' ? `გენერირებულია ${payloads.length} მოსაწვევი` : `Generated ${payloads.length} invitations`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Generation failed', 'error');
    } finally {
      setBusyMsg('');
    }
  };

  return (
    <div className="space-y-6">
      {/* Control Header */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">
              {lang === 'ka' ? 'არჩეული დიზაინი' : 'Active Design Template'}
            </label>
            <select
              value={selectedTemplateId}
              onChange={(e) => setSelectedTemplateId(e.target.value)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-medium"
            >
              {templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>{tpl.name}</option>
              ))}
            </select>
          </div>
          {busyMsg && <span className="text-xs font-mono text-indigo-600 dark:text-indigo-400">{busyMsg}</span>}
        </div>

        {can('pass:issue') && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={Boolean(busyMsg) || selectedPassIds.length === 0}
              onClick={() => handleBulkExport('zip')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
            >
              <FolderArchive className="w-4 h-4" />
              <span>
                {lang === 'ka' ? `გენერაცია ZIP (${selectedPassIds.length})` : `Download ZIP (${selectedPassIds.length})`}
              </span>
            </button>
            <button
              type="button"
              disabled={Boolean(busyMsg) || selectedPassIds.length === 0}
              onClick={() => handleBulkExport('pdf')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-50 px-4 py-2 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <FileText className="w-4 h-4" />
              <span>
                {lang === 'ka' ? `საბეჭდი PDF (${selectedPassIds.length})` : `Print PDF (${selectedPassIds.length})`}
              </span>
            </button>
          </div>
        )}
      </div>

      {/* Pass Selection Table for Personalized Generation */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Sparkles className="w-4 h-4 text-amber-500" />
            <span>{lang === 'ka' ? 'პერსონალიზებული მოსაწვევების სია' : 'Passes Ready for Invitation Generation'}</span>
          </div>
          <button
            type="button"
            onClick={() =>
              setSelectedPassIds(
                selectedPassIds.length === passes.length ? [] : passes.map((p) => p.id)
              )
            }
            className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
          >
            {selectedPassIds.length === passes.length
              ? lang === 'ka' ? 'მონიშვნის მოხსნა' : 'Clear All'
              : lang === 'ka' ? `ყველას მონიშვნა (${passes.length})` : `Select All (${passes.length})`}
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3 w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all passes"
                    checked={passes.length > 0 && selectedPassIds.length === passes.length}
                    onChange={(e) =>
                      setSelectedPassIds(e.target.checked ? passes.map((p) => p.id) : [])
                    }
                  />
                </th>
                <th className="px-4 py-3">{lang === 'ka' ? 'ბილეთის #' : 'Ticket #'}</th>
                <th className="px-4 py-3">{lang === 'ka' ? 'სტუმარი' : 'Guest'}</th>
                <th className="px-4 py-3">{lang === 'ka' ? 'კატეგორია' : 'Category'}</th>
                <th className="px-4 py-3 text-right">{lang === 'ka' ? 'დაშვება' : 'Allowance'}</th>
                <th className="px-4 py-3 text-right">{t.common.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {passes.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="px-4 py-3">
                    <input
                      type="checkbox"
                      aria-label={`Select ${p.ticket_number}`}
                      checked={selectedPassIds.includes(p.id)}
                      onChange={(e) =>
                        setSelectedPassIds((prev) =>
                          e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id)
                        )
                      }
                    />
                  </td>
                  <td className="px-4 py-3 font-mono font-semibold">{p.ticket_number}</td>
                  <td className="px-4 py-3 font-medium">{p.guest_name || 'უსახელო საშვი'}</td>
                  <td className="px-4 py-3">{p.category_name}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">{p.allowed_admissions}</td>
                  <td className="px-4 py-3 text-right">
                    {can('pass:issue') && (
                      <button
                        type="button"
                        onClick={() => handlePreviewSingle(p.id)}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>{lang === 'ka' ? 'პრევიუ / ჩამოტვირთვა' : 'Preview / Export'}</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Rendered Invitation Preview Modal */}
      {previewImg && activeTemplate && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 overflow-y-auto">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm">{previewImg.title}</h3>
              <button type="button" onClick={() => setPreviewImg(null)}><X className="w-4 h-4" /></button>
            </div>
            <img
              src={previewImg.dataUrl}
              alt="Personalized Invitation"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 shadow"
            />
            <div className="flex flex-wrap gap-2 justify-end">
              <a
                href={previewImg.dataUrl}
                download={`${previewImg.payload.ticket_number}.png`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white"
              >
                <Download className="w-3.5 h-3.5" />
                <span>PNG</span>
              </a>
              <button
                type="button"
                onClick={() => downloadSingleInvitationPdf(activeTemplate, previewImg.payload)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>PDF</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
