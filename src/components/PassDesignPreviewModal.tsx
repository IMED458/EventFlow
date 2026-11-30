import React, { useEffect, useState } from 'react';
import { Download, FileText, X } from 'lucide-react';
import {
  InvitationPassPayload,
  InvitationTemplate,
  downloadSingleInvitationPdf,
  generateSingleInvitationPng,
} from '../lib/invitationRenderer';
import { useApp } from '../contexts/AppContext';

export const PassDesignPreviewModal: React.FC<{
  pass: Record<string, any> | null;
  templates: InvitationTemplate[];
  onClose: () => void;
}> = ({ pass, templates, onClose }) => {
  const { selectedEvent, selectedEventId, apiFetch, lang, t, showToast } = useApp();
  const [templateId, setTemplateId] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [renderedPng, setRenderedPng] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!pass || !selectedEventId) return;
    const preferred =
      templates.find((tpl) => tpl.id === pass.template_id)?.id || templates[0]?.id || '';
    setTemplateId(preferred);
    setQrDataUrl('');
    setRenderedPng('');
    setLoading(true);
    apiFetch<{ qrDataUrl: string }>(`/events/${selectedEventId}/passes/${pass.id}/qr`)
      .then((res) => setQrDataUrl(res.qrDataUrl))
      .catch((err) => {
        showToast(err instanceof Error ? err.message : 'Failed to load QR', 'error');
      })
      .finally(() => setLoading(false));
  }, [pass, selectedEventId, templates, apiFetch, showToast]);

  const activeTemplate = templates.find((tpl) => tpl.id === templateId) || templates[0];

  const payload: InvitationPassPayload | null = pass
    ? {
        id: String(pass.id),
        ticket_number: String(pass.ticket_number),
        guest_name: pass.guest_name ? String(pass.guest_name) : null,
        category_name: String(pass.category_name || ''),
        event_name: String(pass.event_name || selectedEvent?.name || ''),
        start_at: String(pass.start_at || selectedEvent?.start_at || ''),
        venue_name: String(pass.venue_name || selectedEvent?.venue_name || ''),
        allowed_admissions: Number(pass.allowed_admissions || 1),
        qrDataUrl,
      }
    : null;

  useEffect(() => {
    let active = true;
    if (!activeTemplate || !payload || !qrDataUrl) return;
    generateSingleInvitationPng(activeTemplate, payload).then((url) => {
      if (active) setRenderedPng(url);
    });
    return () => {
      active = false;
    };
  }, [activeTemplate, payload?.id, qrDataUrl]);

  if (!pass) return null;

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4">
      <div className="w-full max-w-2xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold">
              {pass.guest_name || pass.ticket_number}
            </h3>
            <p className="text-xs text-slate-500 font-mono">
              {pass.ticket_number} · {pass.category_name}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {templates.length > 0 && (
          <div className="flex items-center gap-3">
            <label className="text-xs font-medium text-slate-500 whitespace-nowrap">
              {lang === 'ka' ? 'დიზაინი:' : 'Design:'}
            </label>
            <select
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
              className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm"
            >
              {templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="rounded-xl bg-slate-100 dark:bg-slate-950 p-4 flex items-center justify-center min-h-[240px]">
          {loading || !renderedPng ? (
            <span className="text-xs text-slate-500">{t.common.loading}</span>
          ) : (
            <img
              src={renderedPng}
              alt={pass.ticket_number}
              className="max-h-[55vh] w-auto rounded-lg shadow-lg border border-slate-200 dark:border-slate-800"
            />
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          {renderedPng && (
            <a
              href={renderedPng}
              download={`${pass.ticket_number}.png`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{lang === 'ka' ? 'დიზაინის გადმოწერა (PNG)' : 'Download PNG'}</span>
            </a>
          )}
          {activeTemplate && payload && qrDataUrl && (
            <button
              type="button"
              onClick={() => downloadSingleInvitationPdf(activeTemplate, payload)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{lang === 'ka' ? 'გადმოწერა (PDF)' : 'Download PDF'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-medium"
          >
            {t.common.close}
          </button>
        </div>
      </div>
    </div>
  );
};
