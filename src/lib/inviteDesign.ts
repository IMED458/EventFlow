import { InvitationPassPayload, InvitationTemplate } from './invitationRenderer';

/** Used only when the organizer has not picked a design for the public invitation link. */
export function fallbackInviteTemplate(): InvitationTemplate {
  const base = {
    font_family: 'Plus Jakarta Sans',
    font_weight: '700',
    color: '#F8FAFC',
    align: 'center' as const,
    text_content: '',
  };
  return {
    id: 'fallback',
    name: 'EventFlow Invitation',
    orientation: 'portrait',
    width: 900,
    height: 1200,
    background_url: '',
    background_color: '#111827',
    elements: [
      { ...base, id: 'f1', element_type: 'text', placeholder_key: '', text_content: 'INVITATION', x: 100, y: 110, width: 700, height: 40, font_size: 26, color: '#A5B4FC', z_index: 1 },
      { ...base, id: 'f2', element_type: 'placeholder', placeholder_key: '{{event_name}}', x: 60, y: 170, width: 780, height: 90, font_size: 58, z_index: 2 },
      { ...base, id: 'f3', element_type: 'placeholder', placeholder_key: '{{event_date}}', x: 100, y: 270, width: 700, height: 40, font_size: 26, font_weight: '500', color: '#CBD5E1', z_index: 3 },
      { ...base, id: 'f4', element_type: 'qr', placeholder_key: '', x: 225, y: 380, width: 450, height: 450, font_size: 0, z_index: 4 },
      { ...base, id: 'f5', element_type: 'placeholder', placeholder_key: '{{guest_name}}', x: 80, y: 900, width: 740, height: 60, font_size: 44, z_index: 5 },
      { ...base, id: 'f6', element_type: 'placeholder', placeholder_key: '{{ticket_number}}', x: 100, y: 990, width: 700, height: 40, font_size: 26, font_weight: '500', color: '#94A3B8', z_index: 6 },
    ],
  };
}

export function toPassPayload(
  p: { id: string; ticketNumber: string; qrDataUrl: string | null },
  ctx: { guestName: string; eventName: string; startAt: string; venueName: string; categoryName?: string }
): InvitationPassPayload {
  return {
    id: p.id,
    ticket_number: p.ticketNumber,
    guest_name: ctx.guestName,
    category_name: ctx.categoryName || 'Invitation',
    event_name: ctx.eventName,
    start_at: ctx.startAt,
    venue_name: ctx.venueName,
    allowed_admissions: 1,
    qrDataUrl: p.qrDataUrl || '',
  };
}

/**
 * Renders passes on their designs and downloads them as images:
 * one pass → a PNG file, several → a ZIP of PNGs (one file per ticket).
 * `zipName` names the ZIP (big downloads are saved as several parts).
 */
export async function downloadDesignedPasses(
  items: Array<{ pass: Record<string, any>; qrDataUrl: string }>,
  templates: InvitationTemplate[],
  fallbackTemplateId: string | null,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
  zipName?: string
) {
  const stopIfAborted = () => {
    if (signal?.aborted) throw new DOMException('Download stopped', 'AbortError');
  };
  stopIfAborted();
  const { renderInvitationToCanvas } = await import('./invitationRenderer');
  const pick = (id: string | null | undefined) =>
    templates.find((t) => t.id === id) || templates.find((t) => t.id === fallbackTemplateId) || fallbackInviteTemplate();
  const canvas = document.createElement('canvas');
  const toPayload = (it: { pass: Record<string, any>; qrDataUrl: string }) => ({
    id: it.pass.id,
    ticket_number: it.pass.ticket_number,
    guest_name: it.pass.guest_name || null,
    category_name: it.pass.category_name || '',
    event_name: it.pass.event_name || '',
    start_at: it.pass.start_at || '',
    venue_name: it.pass.venue_name || '',
    allowed_admissions: Number(it.pass.allowed_admissions || 1),
    qrDataUrl: it.qrDataUrl,
  });
  const save = (href: string, name: string) => {
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    a.click();
  };
  if (items.length === 1) {
    await renderInvitationToCanvas(canvas, pick(items[0].pass.template_id), toPayload(items[0]));
    save(canvas.toDataURL('image/png'), `${items[0].pass.ticket_number}.png`);
    onProgress?.(1, 1);
    return;
  }
  items = [...items].sort((a, b) => Number(a.pass.batch_index || 0) - Number(b.pass.batch_index || 0));
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();
  for (let i = 0; i < items.length; i++) {
    stopIfAborted();
    await renderInvitationToCanvas(canvas, pick(items[i].pass.template_id), toPayload(items[i]));
    const n = items[i].pass.batch_index ? `${String(items[i].pass.batch_index).padStart(4, '0')}_` : '';
    zip.file(`${n}${items[i].pass.ticket_number}.png`, canvas.toDataURL('image/png').split(',')[1], { base64: true });
    onProgress?.(i + 1, items.length);
  }
  stopIfAborted();
  const blob = await zip.generateAsync({ type: 'blob' });
  stopIfAborted();
  const url = URL.createObjectURL(blob);
  save(url, zipName || `tickets_${items.length}.zip`);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Renders one pass on its design and returns a PNG data URL (used for sharing). */
export async function renderPassPng(
  item: { pass: Record<string, any>; qrDataUrl: string },
  templates: InvitationTemplate[],
  fallbackTemplateId: string | null
): Promise<string> {
  const { renderInvitationToCanvas } = await import('./invitationRenderer');
  const tpl =
    templates.find((t) => t.id === item.pass.template_id) || templates.find((t) => t.id === fallbackTemplateId) || fallbackInviteTemplate();
  const canvas = document.createElement('canvas');
  await renderInvitationToCanvas(canvas, tpl, {
    id: item.pass.id,
    ticket_number: item.pass.ticket_number,
    guest_name: item.pass.guest_name || null,
    category_name: item.pass.category_name || '',
    event_name: item.pass.event_name || '',
    start_at: item.pass.start_at || '',
    venue_name: item.pass.venue_name || '',
    allowed_admissions: Number(item.pass.allowed_admissions || 1),
    qrDataUrl: item.qrDataUrl,
  });
  return canvas.toDataURL('image/png');
}

/** Renders passes on their designs as PNG files (for "save to gallery" / separate images). */
export async function renderPassFiles(
  items: Array<{ pass: Record<string, any>; qrDataUrl: string }>,
  templates: InvitationTemplate[],
  fallbackTemplateId: string | null,
  nameFor: (pass: Record<string, any>) => string,
  onEach?: (done: number) => void,
  signal?: AbortSignal
): Promise<File[]> {
  const { renderInvitationToCanvas } = await import('./invitationRenderer');
  const canvas = document.createElement('canvas');
  const files: File[] = [];
  for (let i = 0; i < items.length; i++) {
    if (signal?.aborted) throw new DOMException('Download stopped', 'AbortError');
    const it = items[i];
    const tpl = templates.find((t) => t.id === it.pass.template_id) || templates.find((t) => t.id === fallbackTemplateId) || fallbackInviteTemplate();
    await renderInvitationToCanvas(canvas, tpl, {
      id: it.pass.id,
      ticket_number: it.pass.ticket_number,
      guest_name: it.pass.guest_name || null,
      category_name: it.pass.category_name || '',
      event_name: it.pass.event_name || '',
      start_at: it.pass.start_at || '',
      venue_name: it.pass.venue_name || '',
      allowed_admissions: Number(it.pass.allowed_admissions || 1),
      qrDataUrl: it.qrDataUrl,
    });
    // toDataURL is synchronous and much faster than toBlob on many phones
    const bin = atob(canvas.toDataURL('image/png').split(',')[1]);
    const bytes = new Uint8Array(bin.length);
    for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
    files.push(new File([bytes], nameFor(it.pass), { type: 'image/png' }));
    if (i % 10 === 9) await new Promise((r) => setTimeout(r, 0)); // keep the page responsive
    onEach?.(i + 1);
  }
  return files;
}

/** iPhone / iPad: images reach Photos only through the share sheet ("Save Images"). */
export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
