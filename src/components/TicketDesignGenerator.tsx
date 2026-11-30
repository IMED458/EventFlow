import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileText,
  FolderArchive,
  Sparkles,
  Ticket,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import {
  InvitationPassPayload,
  InvitationTemplate,
  downloadBulkInvitationsPdf,
  downloadBulkInvitationsZip,
  downloadSingleInvitationPdf,
  generateSingleInvitationPng,
} from '../lib/invitationRenderer';
import { TemplateLiveThumb } from './TemplateLiveThumb';

interface GeneratedBundleItem {
  payload: InvitationPassPayload;
  pngUrl: string;
}

export const TicketDesignGenerator: React.FC<{
  categories: Array<Record<string, any>>;
  templates: InvitationTemplate[];
  guestLists: Array<Record<string, any>>;
  preferredTemplateId?: string;
  onGenerated?: () => Promise<void> | void;
}> = ({ categories, templates, guestLists, preferredTemplateId, onGenerated }) => {
  const { selectedEventId, selectedEvent, apiFetch, can, t, lang, showToast, refreshEventContext } = useApp();

  const [categoryId, setCategoryId] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [recipientPhone, setRecipientPhone] = useState('');
  const [guestListId, setGuestListId] = useState('');
  const [quantity, setQuantity] = useState(2);
  const [issueMode, setIssueMode] = useState<'individual' | 'group'>('individual');
  const [issuing, setIssuing] = useState(false);
  const [exporting, setExporting] = useState('');
  const [copiedId, setCopiedId] = useState('');

  const [generatedPayloads, setGeneratedPayloads] = useState<InvitationPassPayload[]>([]);
  const [renderedCards, setRenderedCards] = useState<GeneratedBundleItem[]>([]);

  useEffect(() => {
    if (categories.length > 0 && !categories.some((c) => c.id === categoryId)) {
      setCategoryId(String(categories[0].id));
    }
  }, [categories, categoryId]);

  useEffect(() => {
    if (preferredTemplateId && templates.some((tpl) => tpl.id === preferredTemplateId)) {
      setTemplateId(preferredTemplateId);
      return;
    }
    if (templates.length > 0 && !templates.some((tpl) => tpl.id === templateId)) {
      const cat = categories.find((c) => c.id === categoryId);
      setTemplateId(String(cat?.template_id || templates[0].id));
    }
  }, [templates, templateId, categories, categoryId, preferredTemplateId]);

  const activeTemplate = templates.find((tpl) => tpl.id === templateId) || templates[0];

  // Live re-render whenever generatedPayloads or activeTemplate changes
  useEffect(() => {
    let active = true;
    if (!activeTemplate || generatedPayloads.length === 0) {
      setRenderedCards([]);
      return;
    }
    (async () => {
      const rendered: GeneratedBundleItem[] = [];
      for (const payload of generatedPayloads) {
        const pngUrl = await generateSingleInvitationPng(activeTemplate, payload);
        rendered.push({ payload, pngUrl });
      }
      if (active) setRenderedCards(rendered);
    })();
    return () => {
      active = false;
    };
  }, [generatedPayloads, activeTemplate]);

  const selectedCat = categories.find((c) => c.id === categoryId);
  const availableInCat = selectedCat
    ? Math.max(0, Number(selectedCat.total_quantity) - Number(selectedCat.active_issued))
    : 0;

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId || !categoryId || !can('pass:issue')) return;
    setIssuing(true);
    try {
      const res = await apiFetch<{
        issuedCount: number;
        items: Array<{ pass: Record<string, any>; qrDataUrl: string }>;
      }>(`/events/${selectedEventId}/passes/issue-bundle`, {
        method: 'POST',
        body: JSON.stringify({
          categoryId,
          recipientName: recipientName.trim() || undefined,
          recipientPhone: recipientPhone.trim() || undefined,
          guestListId: guestListId || null,
          quantity,
          issueMode,
          templateId: activeTemplate?.id || null,
        }),
      });

      const payloads: InvitationPassPayload[] = res.items.map((it) => ({
        id: String(it.pass.id),
        ticket_number: String(it.pass.ticket_number),
        guest_name: it.pass.guest_name ? String(it.pass.guest_name) : null,
        category_name: String(it.pass.category_name),
        event_name: String(it.pass.event_name),
        start_at: String(it.pass.start_at),
        venue_name: String(it.pass.venue_name),
        allowed_admissions: Number(it.pass.allowed_admissions || 1),
        qrDataUrl: it.qrDataUrl,
      }));
      setGeneratedPayloads(payloads);

      showToast(
        lang === 'ka'
          ? `მომზადდა ${payloads.length} დიზაინერული ბილეთი`
          : `Generated ${payloads.length} designed ticket(s)`,
        'success'
      );

      await Promise.all([refreshEventContext(), onGenerated?.()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Generation failed', 'error');
    } finally {
      setIssuing(false);
    }
  };

  const handleBulkDownload = async (mode: 'pdf' | 'zip') => {
    if (!activeTemplate || generatedPayloads.length === 0) return;
    setExporting(mode);
    try {
      if (mode === 'pdf') {
        await downloadBulkInvitationsPdf(activeTemplate, generatedPayloads);
      } else {
        await downloadBulkInvitationsZip(activeTemplate, generatedPayloads);
      }
      await apiFetch(`/events/${selectedEventId}/invitation-artifacts`, {
        method: 'POST',
        body: JSON.stringify({
          passIds: generatedPayloads.map((p) => p.id),
          templateId: activeTemplate.id,
          format: mode,
        }),
      });
      showToast(lang === 'ka' ? 'ფაილი ჩამოიტვირთა' : 'Download started', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Export failed', 'error');
    } finally {
      setExporting('');
    }
  };

  const handleCopyShareText = async (p: InvitationPassPayload) => {
    const dateStr = p.start_at
      ? new Date(p.start_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
      : '';
    const msg =
      lang === 'ka'
        ? `მოსაწვევი: ${p.event_name}\nსტუმარი: ${p.guest_name || 'სტუმარი'}\nკატეგორია: ${p.category_name} (${p.allowed_admissions} პერსონა)\nთარიღი / ადგილი: ${dateStr} · ${p.venue_name}\nბილეთის კოდი: ${p.ticket_number}`
        : `Pass: ${p.event_name}\nGuest: ${p.guest_name || 'Guest'}\nCategory: ${p.category_name} (${p.allowed_admissions} guest(s))\nWhen/Where: ${dateStr} · ${p.venue_name}\nTicket #: ${p.ticket_number}`;
    try {
      await navigator.clipboard.writeText(msg);
      setCopiedId(p.id);
      setTimeout(() => setCopiedId(''), 1800);
      showToast(lang === 'ka' ? 'ინფორმაცია დაკოპირდა გასაგზავნად' : 'Copied invite details', 'info');
    } catch {
      // ignore clipboard restriction
    }
  };

  if (!can('pass:issue')) return null;

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleGenerate}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-500" />
              <span>
                {lang === 'ka'
                  ? 'ბილეთებისა და მოსაწვევების დიზაინით გენერაცია'
                  : 'Generate Designed Tickets & Invitations'}
              </span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {lang === 'ka'
                ? 'მიუთითეთ სტუმარი და რაოდენობა, აირჩიეთ დიზაინი და მაშინვე გადმოწერეთ გასაგზავნი ბილეთები'
                : 'Specify recipient and quantity, pick a design, and instantly download ready-to-send passes'}
            </p>
          </div>
          {selectedCat && (
            <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
              {lang === 'ka' ? 'თავისუფალი ლიმიტი:' : 'Available:'}{' '}
              <strong className="text-indigo-600 dark:text-indigo-400">{availableInCat.toLocaleString()}</strong>
            </div>
          )}
        </div>

        {/* Inputs Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'კატეგორია' : 'Category'}</label>
            <select
              required
              value={categoryId}
              onChange={(e) => {
                const nextId = e.target.value;
                setCategoryId(nextId);
                const cat = categories.find((c) => c.id === nextId);
                if (cat?.template_id) setTemplateId(String(cat.template_id));
              }}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            >
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({Math.max(0, Number(c.total_quantity) - Number(c.active_issued))})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium mb-1 truncate">
              {lang === 'ka' ? 'სტუმრის სახელი (არასავალდებულო)' : 'Guest Name (Optional)'}
            </label>
            <input
              value={recipientName}
              onChange={(e) => setRecipientName(e.target.value)}
              placeholder={lang === 'ka' ? 'მაგ: გიორგი კალაძე' : 'e.g. Giorgi Kaladze'}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium mb-1 truncate">
              {lang === 'ka' ? 'ტელეფონი და სია' : 'Phone & Guest List'}
            </label>
            <div className="grid grid-cols-2 gap-2">
              <input
                value={recipientPhone}
                onChange={(e) => setRecipientPhone(e.target.value)}
                placeholder="+995..."
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
              />
              <select
                aria-label="Guest list"
                value={guestListId}
                onChange={(e) => setGuestListId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-2 text-xs"
              >
                <option value="">{lang === 'ka' ? 'ავტო სია' : 'Auto list'}</option>
                {guestLists.map((gl) => (
                  <option key={gl.id} value={gl.id}>
                    {gl.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium mb-1 truncate">
              {lang === 'ka' ? 'ბილეთების რაოდენობა' : 'Ticket Quantity'}
            </label>
            <div className="flex items-center gap-1.5">
              {[1, 2, 3, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setQuantity(n)}
                  className={`px-2.5 py-2 rounded-lg text-xs font-bold border tabular-nums ${
                    quantity === n
                      ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
                      : 'border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {n}
                </button>
              ))}
              <input
                type="number"
                min={1}
                max={100}
                required
                aria-label="Ticket quantity"
                value={quantity}
                onChange={(e) => setQuantity(Math.max(1, Math.min(100, Number(e.target.value) || 1)))}
                className="w-16 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-sm font-mono tabular-nums"
              />
            </div>
          </div>
        </div>

        {/* Individual vs Group Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500 font-medium">
              {lang === 'ka' ? 'გაცემის ფორმატი:' : 'Pass Mode:'}
            </span>
            <button
              type="button"
              onClick={() => setIssueMode('individual')}
              className={`px-3 py-1.5 rounded-lg border font-medium ${
                issueMode === 'individual'
                  ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
                  : 'border-slate-200 dark:border-slate-700'
              }`}
            >
              {lang === 'ka'
                ? `${quantity} ცალკეული QR ბილეთი`
                : `${quantity} Separate QR Tickets`}
            </button>
            <button
              type="button"
              onClick={() => setIssueMode('group')}
              className={`px-3 py-1.5 rounded-lg border font-medium ${
                issueMode === 'group'
                  ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
                  : 'border-slate-200 dark:border-slate-700'
              }`}
            >
              {lang === 'ka'
                ? `1 ჯგუფური საშვი (${quantity} პერსონაზე)`
                : `1 Group Pass (${quantity} guests)`}
            </button>
          </div>
        </div>

        {/* Visual Design Picker */}
        {templates.length > 0 && (
          <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                {lang === 'ka' ? 'აირჩიეთ ბილეთის / მოსაწვევის დიზაინი:' : 'Choose Ticket / Invitation Design:'}
              </span>
              <span className="text-[11px] text-slate-400">
                {activeTemplate?.name}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
              {templates.map((tpl) => {
                const selected = tpl.id === activeTemplate?.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => setTemplateId(tpl.id)}
                    className={`group text-left rounded-xl border p-2 transition-all ${
                      selected
                        ? 'border-indigo-600 ring-2 ring-indigo-600/25 bg-indigo-50/40 dark:bg-indigo-950/30'
                        : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="h-28 flex items-center justify-center overflow-hidden rounded-lg bg-slate-100 dark:bg-slate-950 p-1">
                      <TemplateLiveThumb
                        template={tpl}
                        pass={{
                          event_name: selectedEvent?.name,
                          venue_name: selectedEvent?.venue_name,
                          start_at: selectedEvent?.start_at,
                          guest_name: recipientName.trim() || 'სტუმარი',
                          category_name: selectedCat?.name || 'Pass',
                          allowed_admissions: issueMode === 'group' ? quantity : 1,
                        }}
                        className="max-h-24 w-auto shadow-sm"
                      />
                    </div>
                    <p className="mt-1.5 text-[11px] font-semibold truncate text-center">
                      {tpl.name}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex justify-end pt-2">
          <button
            type="submit"
            disabled={issuing || !categoryId}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 px-5 py-2.5 text-sm font-semibold text-white whitespace-nowrap"
          >
            <Ticket className="w-4 h-4" />
            <span>
              {issuing
                ? t.common.loading
                : lang === 'ka'
                  ? `ბილეთების და დიზაინის გენერაცია (${issueMode === 'group' ? 1 : quantity})`
                  : `Generate Designed Tickets (${issueMode === 'group' ? 1 : quantity})`}
            </span>
          </button>
        </div>
      </form>

      {/* Instant Rendered Output Ready to Download & Send */}
      {renderedCards.length > 0 && activeTemplate && (
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/30 dark:bg-emerald-950/10 p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-bold text-emerald-900 dark:text-emerald-200">
                {lang === 'ka'
                  ? `მზად არის გასაგზავნად — ${renderedCards.length} დიზაინერული ბილეთი`
                  : `Ready to Download & Send — ${renderedCards.length} Designed Passes`}
              </h4>
              <p className="text-xs text-slate-500">
                {lang === 'ka'
                  ? 'ზემოთ სხვა დიზაინის არჩევით ბილეთები ავტომატურად გადახატდება'
                  : 'Switching templates above updates these rendered tickets immediately'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={Boolean(exporting)}
                onClick={() => handleBulkDownload('pdf')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>{lang === 'ka' ? 'ყველას გადმოწერა (PDF)' : 'Download All (PDF)'}</span>
              </button>
              <button
                type="button"
                disabled={Boolean(exporting)}
                onClick={() => handleBulkDownload('zip')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <FolderArchive className="w-3.5 h-3.5" />
                <span>{lang === 'ka' ? 'ყველას გადმოწერა (ZIP PNG)' : 'Download All (ZIP)'}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {renderedCards.map(({ payload, pngUrl }) => (
              <div
                key={payload.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-3"
              >
                <img
                  src={pngUrl}
                  alt={payload.ticket_number}
                  className="w-full h-auto rounded-lg border border-slate-200 dark:border-slate-800 shadow-sm"
                />
                <div className="flex items-center justify-between text-xs px-1">
                  <span className="font-mono font-bold">{payload.ticket_number}</span>
                  <span className="text-slate-500 truncate max-w-[140px]">
                    {payload.guest_name || payload.category_name}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <a
                    href={pngUrl}
                    download={`${payload.ticket_number}.png`}
                    className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 dark:bg-indigo-600 text-white py-1.5 px-2 text-[11px] font-semibold whitespace-nowrap"
                  >
                    <Download className="w-3 h-3" />
                    <span>PNG</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => downloadSingleInvitationPdf(activeTemplate, payload)}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 py-1.5 px-2 text-[11px] font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    <FileText className="w-3 h-3" />
                    <span>PDF</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopyShareText(payload)}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 py-1.5 px-2 text-[11px] font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    {copiedId === payload.id ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                    <span>{lang === 'ka' ? 'ტექსტი' : 'Copy'}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
