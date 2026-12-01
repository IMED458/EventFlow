import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Ban, CheckCircle2, Download, ImageDown, QrCode, RefreshCw, Share2, Sparkles, Ticket, Trash2, UserPlus, X } from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { InvitationTemplate } from '../lib/invitationRenderer';
import { TicketDesignGenerator } from '../components/TicketDesignGenerator';
import { PassDesignPreviewModal } from '../components/PassDesignPreviewModal';
import { downloadDesignedPasses, isIOS, renderPassFiles } from '../lib/inviteDesign';
import { ShareTicketModal, buildTicketFile, canShareFiles } from '../components/ShareTicketModal';
import { num } from '../lib/num';

export const TicketGenerationPage: React.FC = () => {
  const { selectedEventId, apiFetch, can, t, lang, showToast, confirmAction, refreshEventContext } = useApp();

  const [categories, setCategories] = useState<Array<Record<string, any>>>([]);
  const [templates, setTemplates] = useState<InvitationTemplate[]>([]);
  const [guestLists, setGuestLists] = useState<Array<Record<string, any>>>([]);
  const [passes, setPasses] = useState<Array<Record<string, any>>>([]);
  const [guests, setGuests] = useState<Array<Record<string, any>>>([]);
  const [issuing, setIssuing] = useState(false);
  const [lastBatch, setLastBatch] = useState<{ ids: string[]; label: string; batchId: string; name: string } | null>(null);
  const [batchFilter, setBatchFilter] = useState('');
  const [batches, setBatches] = useState<Array<{ id: string; name: string; count: number; created_at: string }>>([]);
  const [passTotal, setPassTotal] = useState(0);
  // lists come a page at a time: every ticket shown costs a Firestore read
  const [listLimit, setListLimit] = useState(100);
  // '' all · 'unsent' not downloaded and not shared yet · 'downloaded' · 'shared'
  const [sent, setSent] = useState<'' | 'unsent' | 'downloaded' | 'shared'>('');
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [sharePass, setSharePass] = useState<Record<string, any> | null>(null);
  const [downloading, setDownloading] = useState<{ done: number; total: number } | null>(null);
  const downloadAbort = useRef<AbortController | null>(null);
  const stopDownload = () => {
    downloadAbort.current?.abort();
    if (galleryRef.current) finishGallery('stop');
  };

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
    const [catRes, tplRes, glRes, passRes] = await Promise.all([
      apiFetch<{ categories: Array<Record<string, any>> }>(`/events/${selectedEventId}/categories`),
      apiFetch<{ templates: InvitationTemplate[] }>(`/events/${selectedEventId}/templates`),
      apiFetch<{ guestLists: Array<Record<string, any>> }>(`/events/${selectedEventId}/guest-lists`),
      apiFetch<{ passes: Array<Record<string, any>>; total: number; hasMore?: boolean }>(
        (batchFilter ? `/events/${selectedEventId}/passes?batchId=${encodeURIComponent(batchFilter)}&limit=300` : `/events/${selectedEventId}/passes?limit=${listLimit}`) +
          (sent ? `&filter=${sent}` : '')
      ),
    ]);
    setCategories(catRes.categories);
    setTemplates(tplRes.templates);
    setGuestLists(glRes.guestLists);
    setPasses(passRes.passes);
    setPassTotal(Number(passRes.total ?? passRes.passes.length));
    setHasMore(batchFilter ? Boolean(passRes.hasMore) : Number(passRes.total) > passRes.passes.length);
    const seen = Array.from(new Set(passRes.passes.map((p) => p.batch_id).filter(Boolean))).slice(0, 30).join(',');
    apiFetch<{ batches: Array<{ id: string; name: string; count: number; created_at: string }> }>(`/events/${selectedEventId}/batches?ids=${encodeURIComponent(seen)}`)
      .then((r) => setBatches(r.batches))
      .catch(() => setBatches([]));

    setBatchForm((prev) => ({
      ...prev,
      categoryId: prev.categoryId || String(catRes.categories.find((c) => c.unlimited)?.id || '__invites__'),
      templateId: prev.templateId || String(tplRes.templates[0]?.id || ''),
    }));
  }, [selectedEventId, apiFetch, batchFilter, listLimit, sent]);

  useEffect(() => {
    load();
  }, [load]);

  const loadMore = async () => {
    if (!batchFilter) return setListLimit((n) => n + 200);
    const last = Number(passes[passes.length - 1]?.batch_index || 0);
    setLoadingMore(true);
    try {
      const res = await apiFetch<{ passes: Array<Record<string, any>>; hasMore: boolean }>(
        `/events/${selectedEventId}/passes?batchId=${encodeURIComponent(batchFilter)}&limit=300&after=${last}${sent ? `&filter=${sent}` : ''}`
      );
      setPasses((prev) => [...prev, ...res.passes]);
      setHasMore(res.hasMore);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    } finally {
      setLoadingMore(false);
    }
  };

  // guests are only needed to assign a ticket to someone: read them then, not on every visit
  const loadGuests = async () => {
    if (guests.length > 0) return guests;
    const res = await apiFetch<{ guests: Array<Record<string, any>> }>(`/events/${selectedEventId}/guests?pageSize=200`);
    setGuests(res.guests);
    return res.guests;
  };

  const handleGenerateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId) return;
    setIssuing(true);
    try {
      const res = await apiFetch<{ issuedCount: number; batchId: string; batchName: string; passes: Array<{ id: string }> }>(`/events/${selectedEventId}/passes/batch`, {
        method: 'POST',
        body: JSON.stringify({
          ...batchForm,
          templateId: batchForm.templateId || null,
          batchName: batchForm.batchName || undefined,
        }),
      });
      showToast(
        lang === 'ka' ? `გენერირებულია ${res.issuedCount} ბილეთი QR კოდით` : `Issued ${res.issuedCount} passes with QR codes`,
        'success'
      );
      setLastBatch({ ids: res.passes.map((x) => x.id), label: `${res.issuedCount}`, batchId: res.batchId, name: res.batchName });
      setBatchFilter(res.batchId);
      await Promise.all([load(), refreshEventContext()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Batch generation failed', 'error');
    } finally {
      setIssuing(false);
    }
  };

  /** Records "downloaded"/"shared" on the tickets and updates the list right away. */
  const markPasses = async (ids: string[], action: 'download' | 'share', via?: string, batchIds: string[] = []) => {
    const now = new Date().toISOString();
    const set = new Set(ids);
    const wholeBatches = new Set(batchIds);
    setPasses((prev) =>
      prev.map((p) =>
        !set.has(p.id) && !wholeBatches.has(p.batch_id)
          ? p
          : action === 'share'
            ? { ...p, shared_at: now, shared_via: via || p.shared_via, share_count: Number(p.share_count || 0) + 1 }
            : { ...p, downloaded_at: now, download_count: Number(p.download_count || 0) + 1 }
      )
    );
    const passBatch = new Map(passes.map((p) => [p.id, p.batch_id]));
    const wholeBatchIds = (id: string) => wholeBatches.has(passBatch.get(id));
    try {
      await apiFetch(`/events/${selectedEventId}/passes/mark`, { method: 'POST', body: JSON.stringify({ passIds: ids.filter((id) => !wholeBatchIds(id)), batchIds, action, via }) });
    } catch {
      // the badge is informative only; never block the download itself
    }
  };

  /**
   * Share button: on iPhone / Android open the phone's own share sheet straight
   * away with the ticket image attached (real WhatsApp, Instagram, contacts…).
   * If the phone refuses (or on a computer) fall back to the share window.
   */
  const [sharingId, setSharingId] = useState('');
  const shareTicket = async (p: Record<string, any>) => {
    if (!canShareFiles()) return setSharePass(p);
    setSharingId(p.id);
    try {
      const { file } = await buildTicketFile(apiFetch, selectedEventId, p, templates, batchForm.templateId || null);
      await navigator.share({ files: [file], title: p.event_name || 'EventFlow', text: lang === 'ka' ? `თქვენი ბილეთი: ${p.ticket_number}` : `Your ticket: ${p.ticket_number}` });
      await markPasses([p.id], 'share');
    } catch (err) {
      const name = (err as Error)?.name;
      if (name !== 'AbortError') setSharePass(p); // e.g. the browser wanted a fresh tap → one more tap in the window
    } finally {
      setSharingId('');
    }
  };

  /** Renders passes on their design and saves them: 1 → PNG, many → ZIP of PNGs. */
  /**
   * Big downloads are saved as several ZIP files of PART tickets each: a phone
   * cannot hold thousands of ticket images in memory at once. Every ticket of
   * the selection is downloaded; parts are numbered (e.g. _0001-0250.zip).
   */
  const PART = 250;
  const downloadPasses = async (ids: string[], wholeBatchId = '', numbers?: number[], label = 'tickets', format: 'zip' | 'png' = 'zip') => {
    if (format === 'png' && ids.length > 1) return downloadPngs(ids, wholeBatchId, numbers);
    if (!selectedEventId || ids.length === 0 || downloading) return;
    setDownloading({ done: 0, total: ids.length });
    const controller = new AbortController();
    downloadAbort.current = controller;
    const pad = (n: number) => String(n).padStart(4, '0');
    const safeLabel = label.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40) || 'tickets';
    const done: string[] = [];
    try {
      for (let i = 0; i < ids.length; i += PART) {
        if (controller.signal.aborted) throw new DOMException('Download stopped', 'AbortError');
        const slice = ids.slice(i, i + PART);
        const part = await apiFetch<{ items: Array<{ pass: Record<string, any>; qrDataUrl: string }> }>(`/events/${selectedEventId}/passes/bulk-qr`, {
          method: 'POST',
          body: JSON.stringify({ passIds: slice }),
        });
        const first = numbers ? numbers[i] : i + 1;
        const last = numbers ? numbers[Math.min(ids.length, i + PART) - 1] : Math.min(ids.length, i + PART);
        await downloadDesignedPasses(
          part.items,
          templates,
          batchForm.templateId || null,
          (n) => setDownloading({ done: i + n, total: ids.length }),
          controller.signal,
          ids.length > PART ? `${safeLabel}_${pad(first)}-${pad(last)}.zip` : `${safeLabel}_${part.items.length}.zip`
        );
        done.push(...part.items.map((it) => String(it.pass.id)));
        // give the browser a moment to start saving before the next file
        if (i + PART < ids.length) await new Promise((r) => setTimeout(r, 1200));
      }
      if (ids.length > PART) showToast(lang === 'ka' ? `გადმოწერილია ${done.length} ბილეთი, ${Math.ceil(ids.length / PART)} ZIP ფაილად` : `Downloaded ${done.length} tickets in ${Math.ceil(ids.length / PART)} ZIP files`, 'success');
      if (wholeBatchId) await markPasses([], 'download', undefined, [wholeBatchId]);
      else await markPasses(done, 'download');
      if (sent) await load();
    } catch (err) {
      if (done.length) void markPasses(done, 'download');
      if (controller.signal.aborted) showToast(lang === 'ka' ? `გადმოწერა შეჩერდა (${done.length} ბილეთი უკვე შენახულია)` : `Download stopped (${done.length} tickets already saved)`, 'info');
      else showToast(err instanceof Error ? err.message : 'Download failed', 'error');
    } finally {
      downloadAbort.current = null;
      setDownloading(null);
    }
  };

  /**
   * PNG mode. iPhone: the images go to Photos through the share sheet
   * ("Save Images"); iOS needs a tap for every group, so they come GROUP at a
   * time. Other phones / computers: each PNG is downloaded (Android shows them
   * in the gallery's Download album).
   */
  const GROUP = 50;
  const [galleryAsk, setGalleryAsk] = useState<{ from: number; to: number; total: number; count: number; failed?: boolean } | null>(null);
  const galleryRef = useRef<{ files: File[]; resolve: (r: 'saved' | 'skip' | 'stop') => void } | null>(null);
  const waitForGalleryTap = (files: File[], from: number, to: number, total: number) =>
    new Promise<'saved' | 'skip' | 'stop'>((resolve) => {
      galleryRef.current = { files, resolve };
      setGalleryAsk({ from, to, total, count: files.length });
    });
  const finishGallery = (r: 'saved' | 'skip' | 'stop') => {
    const g = galleryRef.current;
    galleryRef.current = null;
    setGalleryAsk(null);
    g?.resolve(r);
  };
  const saveGroupToPhotos = async () => {
    const g = galleryRef.current;
    if (!g) return;
    try {
      await navigator.share({ files: g.files });
      finishGallery('saved');
    } catch (err) {
      // cancelled or refused: keep the window open so the group can be tried again
      if ((err as Error)?.name !== 'AbortError') setGalleryAsk((a) => (a ? { ...a, failed: true } : a));
    }
  };

  const downloadPngs = async (ids: string[], wholeBatchId = '', numbers?: number[]) => {
    if (!selectedEventId || ids.length === 0 || downloading) return;
    const viaShare = isIOS() && typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File([''], 't.png', { type: 'image/png' })] });
    setDownloading({ done: 0, total: ids.length });
    const controller = new AbortController();
    downloadAbort.current = controller;
    const pad = (n: number) => String(n).padStart(4, '0');
    const saved: string[] = [];
    const marks: Promise<unknown>[] = [];
    let skipped = 0;
    try {
      for (let i = 0; i < ids.length; i += GROUP) {
        if (controller.signal.aborted) throw new DOMException('Download stopped', 'AbortError');
        const slice = ids.slice(i, i + GROUP);
        const part = await apiFetch<{ items: Array<{ pass: Record<string, any>; qrDataUrl: string }> }>(`/events/${selectedEventId}/passes/bulk-qr`, {
          method: 'POST',
          body: JSON.stringify({ passIds: slice }),
        });
        const files = await renderPassFiles(
          part.items,
          templates,
          batchForm.templateId || null,
          (p) => `${p.batch_index ? `${pad(Number(p.batch_index))}_` : ''}${p.ticket_number}.png`,
          (n) => setDownloading({ done: i + n, total: ids.length }),
          controller.signal
        );
        const groupIds = part.items.map((it) => String(it.pass.id));
        if (viaShare) {
          const from = numbers ? numbers[i] : i + 1;
          const to = numbers ? numbers[Math.min(ids.length, i + GROUP) - 1] : Math.min(ids.length, i + GROUP);
          const r = await waitForGalleryTap(files, from, to, ids.length);
          if (r === 'stop') {
            controller.abort();
            throw new DOMException('Download stopped', 'AbortError');
          }
          if (r === 'skip') {
            skipped += files.length;
            continue;
          }
        } else {
          for (const f of files) {
            const url = URL.createObjectURL(f);
            const a = document.createElement('a');
            a.href = url;
            a.download = f.name;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 10_000);
            await new Promise((r) => setTimeout(r, 250));
          }
        }
        saved.push(...groupIds);
        marks.push(markPasses(groupIds, 'download'));
      }
      await Promise.all(marks);
      showToast(
        lang === 'ka'
          ? `${viaShare ? 'ფოტოებში შენახულია' : 'გადმოწერილია'} ${saved.length} ბილეთი${skipped ? ` (${skipped} გამოტოვებული)` : ''}`
          : `${viaShare ? 'Saved to Photos' : 'Downloaded'}: ${saved.length} tickets${skipped ? ` (${skipped} skipped)` : ''}`,
        'success'
      );
      if (wholeBatchId && !skipped) await markPasses([], 'download', undefined, [wholeBatchId]);
      if (sent) await load();
    } catch (err) {
      await Promise.all(marks);
      if (controller.signal.aborted) showToast(lang === 'ka' ? `შეჩერდა (${saved.length} ბილეთი უკვე შენახულია)` : `Stopped (${saved.length} tickets already saved)`, 'info');
      else showToast(err instanceof Error ? err.message : 'Download failed', 'error');
      if (sent) void load();
    } finally {
      if (galleryRef.current) finishGallery('stop');
      downloadAbort.current = null;
      setDownloading(null);
    }
  };

  // Every multi-ticket download first asks: one ZIP file, or separate PNG images (gallery)?
  const [formatAsk, setFormatAsk] = useState<{ count: number; go: (f: 'zip' | 'png') => void } | null>(null);
  const askFormat = (count: number, go: (f: 'zip' | 'png') => void) => setFormatAsk({ count, go });

  const deleteAll = () =>
    confirmAction({
      title: lang === 'ka' ? 'ყველა ბილეთის წაშლა' : 'Delete all tickets',
      message:
        lang === 'ka'
          ? 'წაიშლება ამ ღონისძიების ყველა ბილეთი და ინვაითი, მათი შესვლის ჩანაწერები და ლინკით რეგისტრაციები. წაშლილი QR კოდები აღარ იმუშავებს. ეს ქმედება შეუქცევადია.'
          : 'All tickets and invitations of this event, their entry records and link registrations will be deleted. Their QR codes stop working. This cannot be undone.',
      confirmLabel: lang === 'ka' ? 'ყველას წაშლა' : 'Delete all',
      destructive: true,
      onConfirm: async () => {
        const res = await apiFetch<{ deleted: number }>(`/events/${selectedEventId}/passes/delete-all`, { method: 'POST', body: JSON.stringify({}) });
        setLastBatch(null);
        showToast(lang === 'ka' ? `წაიშალა ${res.deleted} ბილეთი` : `${res.deleted} tickets deleted`, 'success');
        await Promise.all([load(), refreshEventContext()]);
      },
    });

  const downloadAllActive = async (format: 'zip' | 'png' = 'zip') => {
    const res = await apiFetch<{ ids: string[] }>(`/events/${selectedEventId}/passes?ids=active${sent ? `&filter=${sent}` : ''}`);
    if (!res.ids.length) return showToast(lang === 'ka' ? 'ასეთი ბილეთი აღარ დარჩა' : 'No such tickets left', 'info');
    await downloadPasses(res.ids, '', undefined, sent === 'unsent' ? 'not_sent' : 'all_tickets', format);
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

  // the list already holds exactly one batch (all of it) or the newest tickets of the event
  const visiblePasses = passes;
  const numberOf = (p: Record<string, any>, i: number) => (batchFilter && p.batch_index ? Number(p.batch_index) : i + 1);
  /** A batch, all of it or only numbers from..to (both included). */
  const downloadBatch = async (batchId: string, from?: number, to?: number, format: 'zip' | 'png' = 'zip') => {
    const res = await apiFetch<{ ids: string[]; numbers: number[] }>(`/events/${selectedEventId}/passes?ids=active&batchId=${encodeURIComponent(batchId)}${sent ? `&filter=${sent}` : ''}`);
    const name = batches.find((b) => b.id === batchId)?.name || lastBatch?.name || 'batch';
    const lo = from && from > 0 ? from : 1;
    const hi = to && to > 0 ? to : Number.MAX_SAFE_INTEGER;
    const keep = res.ids.map((id, i) => ({ id, n: res.numbers[i] })).filter((x) => x.n >= lo && x.n <= hi);
    if (!keep.length) return showToast(lang === 'ka' ? 'ამ დიაპაზონში ბილეთი არ არის' : 'No tickets in this range', 'error');
    const whole = !sent && keep.length === res.ids.length;
    await downloadPasses(keep.map((x) => x.id), whole ? batchId : '', keep.map((x) => x.n), name, format);
  };
  const [range, setRange] = useState({ from: '', to: '' });

  const selectedCat = categories.find((c) => c.id === batchForm.categoryId);
  const unlimitedSelected = batchForm.categoryId === '__invites__' || Boolean(selectedCat?.unlimited);
  const availableInCat = selectedCat ? Math.max(0, Number(selectedCat.total_quantity) - Number(selectedCat.active_issued)) : 0;

  return (
    <div className="space-y-6">
      {downloading && (
        <div className="fixed inset-x-3 bottom-3 z-50 mx-auto flex max-w-md items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3 shadow-xl dark:border-slate-700 dark:bg-slate-900" style={{ marginBottom: 'env(safe-area-inset-bottom)' }}>
          <div className="min-w-0 flex-1">
            <div className="flex justify-between text-xs font-semibold">
              <span>{lang === 'ka' ? 'ბილეთები იტვირთება…' : 'Downloading tickets…'}</span>
              <span>{Math.round((downloading.done / downloading.total) * 100)}%</span>
            </div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
              <div className="h-full rounded-full bg-teal-500 transition-all" style={{ width: `${(downloading.done / downloading.total) * 100}%` }} />
            </div>
          </div>
          <button type="button" onClick={stopDownload} className="btn-secondary min-h-10 shrink-0 px-3 text-xs text-red-600">
            <X className="h-4 w-4" />
            {lang === 'ka' ? 'შეჩერება' : 'Stop'}
          </button>
        </div>
      )}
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
            {unlimitedSelected ? (
              <div className="text-xs font-semibold text-sky-600 dark:text-sky-400">{lang === 'ka' ? 'Invites — ლიმიტის გარეშე' : 'Invites — no limit'}</div>
            ) : selectedCat && (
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
                {!categories.some((c) => c.unlimited) && <option value="__invites__">Invites ({lang === 'ka' ? 'ლიმიტის გარეშე' : 'no limit'})</option>}
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.unlimited ? `${c.name} (${lang === 'ka' ? 'ლიმიტის გარეშე' : 'no limit'})` : c.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'რაოდენობა' : 'Quantity'}</label>
              <input
                type="number"
                min={1}
                max={5000}
                required
                value={batchForm.quantity}
                onChange={(e) => setBatchForm({ ...batchForm, quantity: num(e.target.value) })}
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
                onChange={(e) => setBatchForm({ ...batchForm, allowedAdmissionsPerPass: num(e.target.value) })}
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
          {lastBatch && (
            <div className="flex flex-col gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/30 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-sm font-semibold text-emerald-800 dark:text-emerald-300">
                {lang === 'ka' ? `„${lastBatch.name}“ — შეიქმნა ${lastBatch.label} ბილეთი, თითოეულს თავისი QR კოდი აქვს. ცხრილში მწვანედ ჩანს.` : `“${lastBatch.name}” — ${lastBatch.label} tickets created, each with its own QR. Highlighted in green below.`}
              </span>
              <button type="button" disabled={Boolean(downloading)} onClick={() => askFormat(lastBatch.ids.length, (f) => downloadBatch(lastBatch.batchId, undefined, undefined, f))} className="btn-primary min-h-10">
                <ImageDown className="h-4 w-4" />
                {downloading ? `${Math.round((downloading.done / downloading.total) * 100)}%` : lang === 'ka' ? 'ყველას გადმოწერა' : 'Download all'}
              </button>
            </div>
          )}
        </form>
      )}

      {/* Issued Passes Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">
            {lang === 'ka' ? 'გაცემული ბილეთები და QR საშვები' : 'Issued Passes & QR Credentials'} ({passTotal})
          </h3>
          {(passes.length > 0 || sent) && (
          <div className="flex flex-wrap gap-2">
          {batches.length > 0 && (
            <select
              value={batchFilter}
              onChange={(e) => { setBatchFilter(e.target.value); setListLimit(100); setRange({ from: '', to: '' }); }}
              aria-label={lang === 'ka' ? 'პარტია' : 'Batch'}
              className="min-h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="">{lang === 'ka' ? 'ყველა ბილეთი' : 'All tickets'} ({batchFilter ? '…' : passTotal})</option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>{b.id === lastBatch?.batchId ? '🆕 ' : ''}{b.name} ({b.count})</option>
              ))}
            </select>
          )}
          <select
            value={sent}
            onChange={(e) => { setSent(e.target.value as typeof sent); setListLimit(100); setRange({ from: '', to: '' }); }}
            aria-label={lang === 'ka' ? 'გაგზავნის სტატუსი' : 'Sent status'}
            className={`min-h-9 rounded-xl border px-3 text-xs font-semibold dark:bg-slate-900 ${sent ? 'border-teal-400 bg-teal-50 text-teal-800 dark:border-teal-700 dark:text-teal-300' : 'border-slate-200 bg-white dark:border-slate-700'}`}
          >
            <option value="">{lang === 'ka' ? 'ყველა სტატუსი' : 'Any status'}</option>
            <option value="unsent">{lang === 'ka' ? 'გადმოუწერელი და გაუზიარებელი' : 'Not downloaded or shared'}</option>
            <option value="downloaded">{lang === 'ka' ? 'გადმოწერილი' : 'Downloaded'}</option>
            <option value="shared">{lang === 'ka' ? 'გაზიარებული' : 'Shared'}</option>
          </select>
          {batchFilter && can('pass:issue') && (
            <>
              <button type="button" disabled={Boolean(downloading)} onClick={() => askFormat(passTotal, (f) => downloadBatch(batchFilter, undefined, undefined, f))} className="btn-primary min-h-9 px-3 text-xs">
                <ImageDown className="h-3.5 w-3.5" />
                {downloading ? `${Math.round((downloading.done / downloading.total) * 100)}%` : sent === 'unsent' ? (lang === 'ka' ? `გადმოუწერელი და გაუზიარებელი — გადმოწერა (${passTotal})` : `Download not sent yet (${passTotal})`) : lang === 'ka' ? `პარტიის ყველა ბილეთის გადმოწერა (${passTotal})` : `Download whole batch (${passTotal})`}
              </button>
              <div className="flex items-center gap-1 rounded-xl border border-slate-200 px-2 dark:border-slate-700">
                <span className="text-xs font-semibold text-slate-500">№</span>
                <input
                  type="number" inputMode="numeric" min={1} max={passTotal || undefined}
                  value={range.from} placeholder="1"
                  onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))}
                  aria-label={lang === 'ka' ? 'დან' : 'From'}
                  className="h-9 w-16 bg-transparent text-center text-sm outline-none"
                />
                <span className="text-xs text-slate-400">–</span>
                <input
                  type="number" inputMode="numeric" min={1} max={passTotal || undefined}
                  value={range.to} placeholder={String(passTotal || '')}
                  onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))}
                  aria-label={lang === 'ka' ? 'მდე' : 'To'}
                  className="h-9 w-16 bg-transparent text-center text-sm outline-none"
                />
                <button
                  type="button"
                  disabled={Boolean(downloading)}
                  onClick={() => {
                    const lo = Number(range.from) || 1;
                    const hi = Number(range.to) || passTotal;
                    askFormat(Math.max(0, hi - lo + 1), (f) => downloadBatch(batchFilter, lo, hi, f));
                  }}
                  className="btn-secondary min-h-8 px-2 text-xs"
                >
                  <Download className="h-3.5 w-3.5" />
                  {lang === 'ka' ? 'გადმოწერა' : 'Download'}
                </button>
              </div>
            </>
          )}
          {can('pass:revoke') && (
            <button type="button" onClick={deleteAll} className="btn-secondary min-h-9 px-3 text-xs text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40">
              <Trash2 className="h-3.5 w-3.5" />
              {lang === 'ka' ? 'ყველა ბილეთის წაშლა' : 'Delete all tickets'}
            </button>
          )}
          {can('pass:issue') && (
            <button type="button" disabled={Boolean(downloading)} onClick={() => askFormat(0, (f) => downloadAllActive(f))} className="btn-secondary min-h-9 px-3 text-xs">
              <Download className="h-3.5 w-3.5" />
              {downloading ? `${Math.round((downloading.done / downloading.total) * 100)}%` : sent === 'unsent' ? (lang === 'ka' ? 'ყველა გადმოუწერელის გადმოწერა' : 'Download all not sent') : lang === 'ka' ? 'ყველა აქტიურის გადმოწერა' : 'Download all active'}
            </button>
          )}
          </div>
          )}
        </div>
        {visiblePasses.length > 0 && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-slate-100 px-5 py-2 text-[11px] font-semibold text-slate-500 dark:border-slate-800">
            <span className="text-violet-700 dark:text-violet-300">⬇ {visiblePasses.filter((p) => p.downloaded_at).length}/{visiblePasses.length} {lang === 'ka' ? 'გადმოწერილი' : 'downloaded'}</span>
            <span className="text-sky-700 dark:text-sky-300">↗ {visiblePasses.filter((p) => p.shared_at).length}/{visiblePasses.length} {lang === 'ka' ? 'გაზიარებული' : 'shared'}</span>
            <span>{visiblePasses.filter((p) => !p.downloaded_at && !p.shared_at).length} {lang === 'ka' ? 'ჯერ არ გაგზავნილა' : 'not sent yet'}</span>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-3 py-3 text-right">№</th>
                <th className="px-4 py-3">{lang === 'ka' ? 'ბილეთის #' : 'Ticket #'}</th>
                <th className="px-4 py-3">{lang === 'ka' ? 'კატეგორია' : 'Category'}</th>
                <th className="px-4 py-3">{lang === 'ka' ? 'სტუმარი' : 'Guest'}</th>
                <th className="px-4 py-3">{t.common.status}</th>
                <th className="px-4 py-3 text-right">{lang === 'ka' ? 'შესვლა' : 'Admissions'}</th>
                <th className="px-4 py-3 text-right">{t.common.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {visiblePasses.map((p, i) => {
                const isNew = Boolean(lastBatch && p.batch_id === lastBatch.batchId);
                return (
                <tr key={p.id} className={isNew ? 'bg-emerald-50/80 dark:bg-emerald-950/25' : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40'}>
                  <td className="px-3 py-3 text-right font-mono text-sm font-bold tabular-nums text-slate-500">{numberOf(p, i)}</td>
                  <td className={`px-4 py-3 ${isNew ? 'border-l-4 border-emerald-500' : ''}`}>
                    <span className="font-mono font-semibold">{p.ticket_number}</span>
                    {isNew && <span className="ml-2 rounded-full bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white">{lang === 'ka' ? 'ახალი' : 'NEW'}</span>}
                    {p.batch_name && <span className="mt-0.5 block text-[10px] text-slate-400">{p.batch_name}</span>}
                  </td>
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
                    <div className="mb-1 flex flex-wrap gap-1">
                      {p.downloaded_at && (
                        <span title={new Date(p.downloaded_at).toLocaleString()} className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-bold text-violet-700 dark:bg-violet-950/50 dark:text-violet-300">
                          <Download className="h-3 w-3" />{lang === 'ka' ? 'გადმოწერილი' : 'Downloaded'}{Number(p.download_count) > 1 ? ` ×${p.download_count}` : ''}
                        </span>
                      )}
                      {p.shared_at && (
                        <span title={new Date(p.shared_at).toLocaleString()} className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-700 dark:bg-sky-950/50 dark:text-sky-300">
                          <Share2 className="h-3 w-3" />{lang === 'ka' ? 'გაზიარებული' : 'Shared'}{p.shared_via ? ` · ${p.shared_via}` : ''}
                        </span>
                      )}
                    </div>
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
                            title={lang === 'ka' ? 'დიზაინით PNG გადმოწერა' : 'Download designed PNG'}
                            aria-label={`Download PNG ${p.ticket_number}`}
                            disabled={Boolean(downloading)}
                            onClick={() => downloadPasses([p.id])}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold"
                          >
                            <ImageDown className="w-3 h-3" />
                            <span>PNG</span>
                          </button>
                          <button
                            type="button"
                            title={lang === 'ka' ? 'გაზიარება' : 'Share'}
                            aria-label={`Share ${p.ticket_number}`}
                            disabled={sharingId === p.id}
                            onClick={() => shareTicket(p)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-sky-200 dark:border-sky-900 bg-sky-50/70 dark:bg-sky-950/30 text-sky-700 dark:text-sky-300 text-[11px] font-semibold"
                          >
                            <Share2 className="w-3 h-3" />
                            <span>{sharingId === p.id ? '…' : lang === 'ka' ? 'გაზიარება' : 'Share'}</span>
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
                            void loadGuests().then((list) => setAssignGuestId((cur) => cur || list[0]?.id || ''));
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
                );
              })}
            </tbody>
          </table>
        </div>
        {hasMore && (
          <div className="flex flex-col items-center gap-1 border-t border-slate-100 p-4 dark:border-slate-800">
            <button type="button" disabled={loadingMore} onClick={loadMore} className="btn-secondary">
              {loadingMore ? t.common.loading : lang === 'ka' ? 'მეტის ჩვენება' : 'Show more'}
            </button>
            <span className="text-[11px] text-slate-500">
              {visiblePasses.length} / {passTotal}
            </span>
          </div>
        )}
      </div>

      {formatAsk && (
        <div className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/50 p-3 sm:items-center" onClick={() => setFormatAsk(null)}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-base font-bold">{lang === 'ka' ? 'როგორ გადმოვწერო?' : 'How to download?'}</h3>
            {formatAsk.count > 0 && <p className="mt-1 text-xs text-slate-500">{lang === 'ka' ? `${formatAsk.count} ბილეთი` : `${formatAsk.count} tickets`}</p>}
            <div className="mt-4 grid gap-2">
              <button type="button" className="btn-primary min-h-12 justify-start" onClick={() => { const go = formatAsk.go; setFormatAsk(null); go('zip'); }}>
                <Download className="h-4 w-4" />
                <span className="text-left">
                  <span className="block font-bold">ZIP</span>
                  <span className="block text-[11px] font-normal opacity-80">{lang === 'ka' ? 'ყველა ერთ ფაილში (დიდი პარტია — 250-იან ნაწილებად)' : 'All in one file (big batches in parts of 250)'}</span>
                </span>
              </button>
              <button type="button" className="btn-secondary min-h-12 justify-start" onClick={() => { const go = formatAsk.go; setFormatAsk(null); go('png'); }}>
                <ImageDown className="h-4 w-4" />
                <span className="text-left">
                  <span className="block font-bold">PNG — {lang === 'ka' ? 'გალერეაში' : 'to gallery'}</span>
                  <span className="block text-[11px] font-normal opacity-80">
                    {isIOS()
                      ? lang === 'ka' ? `ცალ-ცალკე სურათებად „ფოტოებში“ — ${GROUP}-${GROUP} ერთ შეხებაზე` : `Separate images into Photos — ${GROUP} per tap`
                      : lang === 'ka' ? 'ცალ-ცალკე სურათებად (ტელეფონზე გალერეაში ჩანს)' : 'Separate images (appear in the phone gallery)'}
                  </span>
                </span>
              </button>
              <button type="button" className="min-h-10 text-sm font-semibold text-slate-500" onClick={() => setFormatAsk(null)}>
                {lang === 'ka' ? 'გაუქმება' : 'Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}

      {galleryAsk && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-950/50 p-3 sm:items-center">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl dark:bg-slate-900">
            <h3 className="text-base font-bold">{lang === 'ka' ? 'შენახვა „ფოტოებში“' : 'Save to Photos'}</h3>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              {lang === 'ka'
                ? `№ ${galleryAsk.from}–${galleryAsk.to} (${galleryAsk.count} სურათი, სულ ${galleryAsk.total}-დან). დააჭირეთ ღილაკს და გახსნილ ფანჯარაში აირჩიეთ „Save Images“ / „სურათების შენახვა“.`
                : `№ ${galleryAsk.from}–${galleryAsk.to} (${galleryAsk.count} images of ${galleryAsk.total}). Tap the button, then choose “Save Images”.`}
            </p>
            {galleryAsk.failed && (
              <p className="mt-2 text-xs font-semibold text-red-600">{lang === 'ka' ? 'ვერ გაიხსნა — სცადეთ კიდევ ერთხელ' : 'Could not open — try again'}</p>
            )}
            <div className="mt-4 grid gap-2">
              <button type="button" className="btn-primary min-h-12" onClick={saveGroupToPhotos}>
                <ImageDown className="h-4 w-4" />
                {lang === 'ka' ? `შენახვა (${galleryAsk.count} სურათი)` : `Save (${galleryAsk.count} images)`}
              </button>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" className="btn-secondary min-h-10 text-xs" onClick={() => finishGallery('skip')}>
                  {lang === 'ka' ? 'გამოტოვება' : 'Skip'}
                </button>
                <button type="button" className="btn-secondary min-h-10 text-xs text-red-600" onClick={() => finishGallery('stop')}>
                  {lang === 'ka' ? 'შეჩერება' : 'Stop'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ShareTicketModal
        pass={sharePass}
        templates={templates}
        fallbackTemplateId={batchForm.templateId || null}
        onClose={() => setSharePass(null)}
        onDone={(action, via) => sharePass && markPasses([sharePass.id], action, via)}
      />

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
