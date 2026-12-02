import React, { useRef, useState } from 'react';
import { ImageDown } from 'lucide-react';
import { InvitationTemplate } from './invitationRenderer';
import { downloadDesignedPasses, isIOS, renderPassFiles } from './inviteDesign';

export type TicketItem = { pass: Record<string, any>; qrDataUrl: string };
type TapResult = 'saved' | 'skip' | 'stop';

const ZIP_PART = 250;
const PHOTO_GROUP = 50;
const pad = (n: number) => String(n).padStart(4, '0');

/** iPhone: images reach Photos only through the share sheet, one tap per group. */
export function useGalleryTap(lang: 'ka' | 'en') {
  const L = (ka: string, en: string) => (lang === 'ka' ? ka : en);
  const [ask, setAsk] = useState<{ from: number; to: number; total: number; count: number; failed?: boolean } | null>(null);
  const ref = useRef<{ files: File[]; resolve: (r: TapResult) => void } | null>(null);

  const finish = (r: TapResult) => {
    const g = ref.current;
    ref.current = null;
    setAsk(null);
    g?.resolve(r);
  };
  const request = (files: File[], from: number, to: number, total: number) =>
    new Promise<TapResult>((resolve) => {
      ref.current = { files, resolve };
      setAsk({ from, to, total, count: files.length });
    });
  const save = async () => {
    const g = ref.current;
    if (!g) return;
    try {
      await navigator.share({ files: g.files });
      finish('saved');
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') setAsk((a) => (a ? { ...a, failed: true } : a));
    }
  };

  const modal = ask ? (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 p-3 sm:items-center">
      <div className="w-full max-w-sm rounded-2xl bg-white p-5 text-stone-900 shadow-2xl dark:bg-slate-900 dark:text-white">
        <h3 className="text-base font-bold">{L('შენახვა „ფოტოებში“', 'Save to Photos')}</h3>
        <p className="mt-1 text-sm opacity-80">
          {L(`№ ${ask.from}–${ask.to} (${ask.count} სურათი, სულ ${ask.total}-დან). დააჭირეთ ღილაკს და აირჩიეთ „Save Images“ / „სურათების შენახვა“.`,
            `№ ${ask.from}–${ask.to} (${ask.count} images of ${ask.total}). Tap the button, then choose “Save Images”.`)}
        </p>
        {ask.failed && <p className="mt-2 text-xs font-semibold text-red-600">{L('ვერ გაიხსნა — სცადეთ კიდევ ერთხელ', 'Could not open — try again')}</p>}
        <div className="mt-4 grid gap-2">
          <button type="button" onClick={save} className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-stone-900 text-sm font-bold text-white">
            <ImageDown className="h-4 w-4" />
            {L(`შენახვა (${ask.count} სურათი)`, `Save (${ask.count} images)`)}
          </button>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => finish('skip')} className="min-h-10 rounded-xl border border-stone-200 text-xs font-semibold">{L('გამოტოვება', 'Skip')}</button>
            <button type="button" onClick={() => finish('stop')} className="min-h-10 rounded-xl border border-stone-200 text-xs font-semibold text-red-600">{L('შეჩერება', 'Stop')}</button>
          </div>
        </div>
      </div>
    </div>
  ) : null;

  return { request, modal, cancel: () => ref.current && finish('stop') };
}

/**
 * Saves tickets as ZIP (parts of 250) or as PNG images (iPhone → Photos via the
 * share sheet; elsewhere → downloads). Returns how many were saved.
 */
export async function saveTickets(
  items: TicketItem[],
  opts: {
    format: 'zip' | 'png';
    templates: InvitationTemplate[];
    fallbackTemplateId: string | null;
    label: string;
    onProgress?: (done: number, total: number) => void;
    signal?: AbortSignal;
    askTap: (files: File[], from: number, to: number, total: number) => Promise<TapResult>;
  }
): Promise<number> {
  const total = items.length;
  const num = (it: TicketItem, i: number) => Number(it.pass.batch_index || i + 1);
  const label = opts.label.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40) || 'tickets';
  let saved = 0;
  if (opts.format === 'zip') {
    for (let i = 0; i < total; i += ZIP_PART) {
      const part = items.slice(i, i + ZIP_PART);
      await downloadDesignedPasses(part, opts.templates, opts.fallbackTemplateId, (n) => opts.onProgress?.(i + n, total), opts.signal,
        total > ZIP_PART ? `${label}_${pad(num(part[0], i))}-${pad(num(part[part.length - 1], i + part.length - 1))}.zip` : `${label}_${total}.zip`);
      saved += part.length;
      if (i + ZIP_PART < total) await new Promise((r) => setTimeout(r, 1200));
    }
    return saved;
  }
  const viaShare = isIOS() && typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File([''], 't.png', { type: 'image/png' })] });
  for (let i = 0; i < total; i += PHOTO_GROUP) {
    const part = items.slice(i, i + PHOTO_GROUP);
    const files = await renderPassFiles(part, opts.templates, opts.fallbackTemplateId,
      (p) => `${p.batch_index ? `${pad(Number(p.batch_index))}_` : ''}${p.ticket_number}.png`, (n) => opts.onProgress?.(i + n, total), opts.signal);
    if (viaShare) {
      const r = await opts.askTap(files, num(part[0], i), num(part[part.length - 1], i + part.length - 1), total);
      if (r === 'stop') throw new DOMException('Download stopped', 'AbortError');
      if (r === 'skip') continue;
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
    saved += part.length;
  }
  return saved;
}
