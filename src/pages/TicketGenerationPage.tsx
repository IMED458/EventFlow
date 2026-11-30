import React, { useCallback, useEffect, useState } from 'react';
import { Ban, CheckCircle2, QrCode, RefreshCw, Sparkles, Ticket, UserPlus, X } from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { InvitationTemplate } from '../lib/invitationRenderer';
import { TicketDesignGenerator } from '../components/TicketDesignGenerator';
import { PassDesignPreviewModal } from '../components/PassDesignPreviewModal';

export const TicketGenerationPage: React.FC = () => {
  const { selectedEventId, apiFetch, can, t, lang, showToast, confirmAction, refreshEventContext } = useApp();

  const [categories, setCategories] = useState<Array<Record<string, any>>>([]);
  const [templates, setTemplates] = useState<InvitationTemplate[]>([]);
  const [guestLists, setGuestLists] = useState<Array<Record<string, any>>>([]);
  const [passes, setPasses] = useState<Array<Record<string, any>>>([]);
  const [guests, setGuests] = useState<Array<Record<string, any>>>([]);
  const [issuing, setIssuing] = useState(false);

  const [batchForm, setBatchForm] = useState({
    categoryId: '',
    quantity: 10,
    allowedAdmissionsPerPass: 1,
    passType: 'unnamed_ticket' as 'unnamed_ticket' | 'named_invitation' | 'group_invitation' | 'staff_pass',
    templateId: '',
    batchName: '',
  });

  const [qrModal, setQrModal] = useState<{ ticketNumber: string; qrToken: string; qrDataUrl: string; guestName?: string } | null>(null);
  const [designModalPass, setDesignModalPass] = useState<Record<string, any> | null>(null);
  const [assignModal, setAssignModal] = useState<{ passId: string; ticketNumber: string } | null>(null);
  const [assignGuestId, setAssignGuestId] = useState('');

  const load = useCallback(async () => {
    if (!selectedEventId) return;
    const [catRes, tplRes, glRes, passRes, guestRes] = await Promise.all([
      apiFetch<{ categories: Array<Record<string, any>> }>(`/events/${selectedEventId}/categories`),
      apiFetch<{ templates: InvitationTemplate[] }>(`/events/${selectedEventId}/templates`),
      apiFetch<{ guestLists: Array<Record<string, any>> }>(`/events/${selectedEventId}/guest-lists`),
      apiFetch<{ passes: Array<Record<string, any>> }>(`/events/${selectedEventId}/passes`),
      apiFetch<{ guests: Array<Record<string, any>> }>(`/events/${selectedEventId}/guests?pageSize=200`),
    ]);
    setCategories(catRes.categories);
    setTemplates(tplRes.templates);
    setGuestLists(glRes.guestLists);
    setPasses(passRes.passes);
    setGuests(guestRes.guests);

    setBatchForm((prev) => ({
      ...prev,
      categoryId: prev.categoryId || String(catRes.categories[0]?.id || ''),
      templateId: prev.templateId || String(tplRes.templates[0]?.id || ''),
    }));
  }, [selectedEventId, apiFetch]);

  useEffect(() => {
    load();
  }, [load]);

  const handleGenerateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId) return;
    setIssuing(true);
    try {
      const res = await apiFetch<{ issuedCount: number }>(`/events/${selectedEventId}/passes/batch`, {
        method: 'POST',
        body: JSON.stringify({
          ...batchForm,
          templateId: batchForm.templateId || null,
          batchName: batchForm.batchName || `Batch ${new Date().toLocaleDateString('en-GB')}`,
        }),
      });
      showToast(
        lang === 'ka' ? `გენერირებულია ${res.issuedCount} ბილეთი QR კოდით` : `Issued ${res.issuedCount} passes with QR codes`,
        'success'
      );
      await Promise.all([load(), refreshEventContext()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Batch generation failed', 'error');
    } finally {
      setIssuing(false);
    }
  };

  const handlePreviewQr = async (p: Record<string, any>) => {
    try {
      const res = await apiFetch<{ qrToken: string; qrDataUrl: string }>(`/events/${selectedEventId}/passes/${p.id}/qr`);
      setQrModal({
        ticketNumber: p.ticket_number,
        qrToken: res.qrToken,
        qrDataUrl: res.qrDataUrl,
        guestName: p.guest_name,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'QR unavailable', 'error');
    }
  };

  const handleRevoke = (p: Record<string, any>) => {
    confirmAction({
      title: lang === 'ka' ? 'ბილეთის გაუქმება' : 'Revoke Pass',
      message: `${p.ticket_number} (${p.guest_name || (lang === 'ka' ? 'უსახელო' : 'Unnamed')})`,
      destructive: true,
      onConfirm: async () => {
        await apiFetch(`/events/${selectedEventId}/passes/${p.id}/revoke`, {
          method: 'POST',
          body: JSON.stringify({ reason: 'Revoked by administrator' }),
        });
        showToast(lang === 'ka' ? 'ბილეთი გაუქმდა' : 'Pass revoked', 'success');
        await Promise.all([load(), refreshEventContext()]);
      },
    });
  };

  const handleReissue = async (p: Record<string, any>) => {
    try {
      await apiFetch(`/events/${selectedEventId}/passes/${p.id}/reissue`, { method: 'POST' });
      showToast(lang === 'ka' ? 'ახალი QR კოდი გენერირებულია' : 'New QR reissued', 'success');
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    }
  };

  const handleAssignGuest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignModal || !assignGuestId) return;
    try {
      await apiFetch(`/events/${selectedEventId}/passes/${assignModal.passId}/assign-guest`, {
        method: 'POST',
        body: JSON.stringify({ guestId: assignGuestId }),
      });
      setAssignModal(null);
      showToast(lang === 'ka' ? 'ბილეთი მიენიჭა სტუმარს' : 'Guest assigned to pass', 'success');
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    }
  };

  const selectedCat = categories.find((c) => c.id === batchForm.categoryId);
  const availableInCat = selectedCat ? Math.max(0, Number(selectedCat.total_quantity) - Number(selectedCat.active_issued)) : 0;

  return (
    <div className="space-y-6">
      {/* Recipient & N-Ticket Designed Generator */}
      <TicketDesignGenerator
        categories={categories}
        templates={templates}
        guestLists={guestLists}
        onGenerated={load}
      />

      {/* Bulk Unnamed Batch Issuance Card */}
      {can('pass:issue') && (
        <form onSubmit={handleGenerateBatch} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold">{lang === 'ka' ? 'უსახელო პარტიის მასობრივი გენერაცია' : 'Bulk Unnamed Ticket Batch'}</h2>
              <p className="text-xs text-slate-500">
                {lang === 'ka'
                  ? 'ტრანზაქციულად ამოწმებს ინვენტარს და ქმნის უნიკალურ დაშიფრულ QR კოდებს'
                  : 'Atomically validates category inventory and issues unique signed QR credentials'}
              </p>
            </div>
            {selectedCat && (
              <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                {lang === 'ka' ? 'ხელმისაწვდომი ლიმიტი:' : 'Available:'}{' '}
                <strong className="text-indigo-600 dark:text-indigo-400">{availableInCat.toLocaleString()}</strong>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
            <div>
              <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'კატეგორია' : 'Category'}</label>
              <select
                required
                value={batchForm.categoryId}
                onChange={(e) => {
                  const cat = categories.find((c) => c.id === e.target.value);
                  setBatchForm({
                    ...batchForm,
                    categoryId: e.target.value,
                    allowedAdmissionsPerPass: cat ? Number(cat.max_admissions_per_pass) : 1,
                    templateId: cat?.template_id || batchForm.templateId,
                  });
                }}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'რაოდენობა' : 'Quantity'}</label>
              <input
                type="number"
                min={1}
                max={2000}
                required
                value={batchForm.quantity}
                onChange={(e) => setBatchForm({ ...batchForm, quantity: Number(e.target.value) })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'დაშვება 1 ბილეთზე' : 'People per Pass'}</label>
              <input
                type="number"
                min={1}
                max={50}
                required
                value={batchForm.allowedAdmissionsPerPass}
                onChange={(e) => setBatchForm({ ...batchForm, allowedAdmissionsPerPass: Number(e.target.value) })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'დიზაინის შაბლონი' : 'Invitation Design'}</label>
              <select
                value={batchForm.templateId}
                onChange={(e) => setBatchForm({ ...batchForm, templateId: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="">—</option>
                {templates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>{tpl.name}</option>
                ))}
              </select>
            </div>

            <div className="flex items-end">
              <button
                type="submit"
                disabled={issuing}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 dark:bg-indigo-600 hover:opacity-90 disabled:opacity-60 px-4 py-2 text-sm font-semibold text-white whitespace-nowrap"
              >
                <Ticket className="w-4 h-4" />
                <span>{issuing ? t.common.loading : lang === 'ka' ? 'პარტიის შექმნა' : 'Generate Batch'}</span>
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Issued Passes Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-semibold">
            {lang === 'ka' ? 'გაცემული ბილეთები და QR საშვები' : 'Issued Passes & QR Credentials'} ({passes.length})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3">{lang === 'ka' ? 'ბილეთის #' : 'Ticket #'}</th>
                <th className="px-4 py-3">{lang === 'ka' ? 'კატეგორია' : 'Category'}</th>
                <th className="px-4 py-3">{lang === 'ka' ? 'სტუმარი' : 'Guest'}</th>
                <th className="px-4 py-3">{t.common.status}</th>
                <th className="px-4 py-3 text-right">{lang === 'ka' ? 'შესვლა' : 'Admissions'}</th>
                <th className="px-4 py-3 text-right">{t.common.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {passes.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="px-4 py-3 font-mono font-semibold">{p.ticket_number}</td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: p.category_color }} />
                      <span>{p.category_name}</span>
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    {p.guest_name ? (
                      <span className="font-medium">{p.guest_name}</span>
                    ) : (
                      <span className="text-slate-400">{lang === 'ka' ? 'უსახელო ბილეთი' : 'Unnamed pass'}</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {p.status === 'active' ? (
                      <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{t.common.active}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-medium">
                        <Ban className="w-3.5 h-3.5" />
                        <span>{t.common.revoked}</span>
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {p.used_admissions} / {p.allowed_admissions}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {p.has_qr === 1 && can('pass:issue') && (
                        <>
                          <button
                            type="button"
                            title={lang === 'ka' ? 'დიზაინით ნახვა / გადმოწერა' : 'Preview Designed Pass'}
                            aria-label={`Preview design ${p.ticket_number}`}
                            onClick={() => setDesignModalPass(p)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-indigo-200 dark:border-indigo-900 bg-indigo-50/70 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300 text-[11px] font-semibold"
                          >
                            <Sparkles className="w-3 h-3" />
                            <span>{lang === 'ka' ? 'დიზაინი' : 'Design'}</span>
                          </button>
                          <button
                            type="button"
                            title="QR"
                            aria-label={`View QR ${p.ticket_number}`}
                            onClick={() => handlePreviewQr(p)}
                            className="p-1.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <QrCode className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                      {!p.guest_id && can('pass:issue') && (
                        <button
                          type="button"
                          title={lang === 'ka' ? 'სტუმრის მიბმა' : 'Assign Guest'}
                          aria-label={`Assign guest to ${p.ticket_number}`}
                          onClick={() => {
                            setAssignModal({ passId: p.id, ticketNumber: p.ticket_number });
                            setAssignGuestId(guests[0]?.id || '');
                          }}
                          className="p-1.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {p.status === 'active' && can('pass:revoke') && (
                        <button
                          type="button"
                          title={lang === 'ka' ? 'გაუქმება' : 'Revoke'}
                          aria-label={`Revoke ${p.ticket_number}`}
                          onClick={() => handleRevoke(p)}
                          className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                        >
                          <Ban className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {can('pass:issue') && (
                        <button
                          type="button"
                          title={lang === 'ka' ? 'QR განახლება' : 'Reissue QR'}
                          aria-label={`Reissue ${p.ticket_number}`}
                          onClick={() => handleReissue(p)}
                          className="p-1.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Designed Pass Preview Modal */}
      <PassDesignPreviewModal pass={designModalPass} templates={templates} onClose={() => setDesignModalPass(null)} />

      {/* QR Token Preview Modal */}
      {qrModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-sm rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm">{qrModal.guestName || qrModal.ticketNumber}</h3>
              <button type="button" onClick={() => setQrModal(null)}><X className="w-4 h-4" /></button>
            </div>
            <img src={qrModal.qrDataUrl} alt="Pass QR" className="w-56 h-56 mx-auto bg-white p-2 rounded-lg border" />
            <div className="text-[11px] font-mono bg-slate-100 dark:bg-slate-950 p-2 rounded break-all select-all">
              {qrModal.qrToken}
            </div>
            <div className="flex justify-center gap-2">
              <a href={qrModal.qrDataUrl} download={`${qrModal.ticketNumber}.png`} className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white">
                {t.common.download} PNG
              </a>
              <button type="button" onClick={() => setQrModal(null)} className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs">
                {t.common.close}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Assign Unnamed Pass to Guest Modal */}
      {assignModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form onSubmit={handleAssignGuest} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h3 className="text-base font-bold">
              {lang === 'ka' ? 'სტუმრის მიბმა ბილეთზე' : 'Assign Guest to Pass'} · {assignModal.ticketNumber}
            </h3>
            <select
              required
              value={assignGuestId}
              onChange={(e) => setAssignGuestId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            >
              {guests.map((g) => (
                <option key={g.id} value={g.id}>{g.full_name} {g.company ? `(${g.company})` : ''}</option>
              ))}
            </select>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAssignModal(null)} className="rounded-lg border px-4 py-2 text-xs">
                {t.common.cancel}
              </button>
              <button type="submit" className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white">
                {t.common.save}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
