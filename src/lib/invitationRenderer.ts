import { jsPDF } from 'jspdf';
import JSZip from 'jszip';

export interface TemplateElement {
  id: string;
  element_type: 'qr' | 'placeholder' | 'text';
  placeholder_key: string;
  text_content: string;
  x: number;
  y: number;
  width: number;
  height: number;
  font_family: string;
  font_size: number;
  font_weight: string;
  color: string;
  align: 'left' | 'center' | 'right';
  z_index: number;
}

export interface InvitationTemplate {
  id: string;
  name: string;
  orientation: 'portrait' | 'landscape';
  width: number;
  height: number;
  background_url: string;
  background_color: string;
  elements: TemplateElement[];
}

export interface InvitationPassPayload {
  id: string;
  ticket_number: string;
  guest_name: string | null;
  category_name: string;
  event_name: string;
  start_at: string;
  venue_name: string;
  allowed_admissions: number;
  qrDataUrl: string;
}

const imageCache = new Map<string, HTMLImageElement>();

function loadImage(src: string): Promise<HTMLImageElement> {
  const cached = imageCache.get(src);
  if (cached && cached.complete) {
    return Promise.resolve(cached);
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imageCache.set(src, img);
      resolve(img);
    };
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function resolvePlaceholderText(
  el: TemplateElement,
  pass: Partial<InvitationPassPayload>
): string {
  const dateLabel = pass.start_at
    ? `${new Date(pass.start_at).toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      })} · ${pass.venue_name || ''}`
    : el.text_content;

  if (el.element_type === 'text') return el.text_content;

  switch (el.placeholder_key) {
    case '{{guest_name}}':
      return pass.guest_name || 'სტუმარი / Guest';
    case '{{event_name}}':
      return pass.event_name || el.text_content || 'Event';
    case '{{event_date}}':
      return dateLabel;
    case '{{ticket_type}}':
      return pass.category_name || el.text_content || 'Pass';
    case '{{ticket_number}}':
      return pass.ticket_number || 'EF-000000';
    case '{{admission_count}}':
      return `დაშვება: ${pass.allowed_admissions ?? 1} პერსონა`;
    default:
      return el.text_content || el.placeholder_key;
  }
}

export async function renderInvitationToCanvas(
  canvas: HTMLCanvasElement,
  template: InvitationTemplate,
  pass: Partial<InvitationPassPayload>
): Promise<void> {
  const W = template.width || 900;
  const H = template.height || 1200;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const isTicketStub = W >= 1100 && H <= 750;
  const isLightBg =
    template.background_color === '#F8FAFC' ||
    template.background_color === '#FFFFFF' ||
    template.background_color === '#FAF8F5' ||
    template.background_color === '#FAF7F2';

  // 1. Background fill
  ctx.fillStyle = template.background_color || '#111827';
  ctx.fillRect(0, 0, W, H);

  // 2. Background artwork or refined procedural framing
  if (template.background_url) {
    try {
      const bgImg = await loadImage(template.background_url);
      // Crop outer margin slightly for artworks that have a subtle paper border
      let cropPct = 0;
      if (template.background_url.includes('design_festival_sunset')) cropPct = 0.08;
      else if (template.background_url.includes('design_ivory_botanical')) cropPct = 0.06;

      const sx = Math.round(bgImg.width * cropPct);
      const sy = Math.round(bgImg.height * cropPct);
      const sw = Math.round(bgImg.width * (1 - cropPct * 2));
      const sh = Math.round(bgImg.height * (1 - cropPct * 2));

      const scale = Math.max(W / sw, H / sh);
      const dw = sw * scale;
      const dh = sh * scale;
      ctx.drawImage(bgImg, sx, sy, sw, sh, (W - dw) / 2, (H - dh) / 2, dw, dh);

      // Subtle readability scrim on dark aurora ticket stub
      if (template.background_url.includes('design_festival_sunset')) {
        const grad = ctx.createLinearGradient(0, 0, W, H);
        grad.addColorStop(0, 'rgba(11, 15, 31, 0.52)');
        grad.addColorStop(1, 'rgba(11, 15, 31, 0.72)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, H);
      }
    } catch {
      // Fallback to solid background
    }
  } else if (!isTicketStub) {
    ctx.strokeStyle = isLightBg ? 'rgba(15, 23, 42, 0.14)' : 'rgba(245, 158, 11, 0.38)';
    ctx.lineWidth = 3;
    ctx.strokeRect(36, 36, W - 72, H - 72);
    ctx.lineWidth = 1;
    ctx.strokeRect(48, 48, W - 96, H - 96);
  }

  // 3. Architectural Ticket Stub Geometry (Perforation, Left Ribbon, Punch Cutouts)
  if (isTicketStub) {
    const stubX = Math.round(W * 0.68); // ~870px on 1280px width

    if (!template.background_url) {
      // Left accent bar & outer hairline border
      ctx.fillStyle = '#4F46E5';
      ctx.fillRect(0, 0, 20, H);
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.12)';
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, W - 2, H - 2);
    }

    // Subtle right stub tint
    ctx.fillStyle = isLightBg ? 'rgba(15, 23, 42, 0.035)' : 'rgba(255, 255, 255, 0.04)';
    ctx.fillRect(stubX, 0, W - stubX, H);

    // Dashed vertical tear line
    ctx.save();
    ctx.strokeStyle = isLightBg ? 'rgba(15, 23, 42, 0.22)' : 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 10]);
    ctx.beginPath();
    ctx.moveTo(stubX, 26);
    ctx.lineTo(stubX, H - 26);
    ctx.stroke();
    ctx.restore();

    // Semicircular punch notches at top & bottom of tear line
    ctx.save();
    ctx.fillStyle = isLightBg ? '#E2E8F0' : '#020617';
    ctx.beginPath();
    ctx.arc(stubX, 0, 22, 0, Math.PI);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(stubX, H, 22, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  } else if (
    template.background_url.includes('design_obsidian_gold') ||
    template.background_url.includes('design_emerald_atelier')
  ) {
    // Delicate metallic divider rules around guest focus area
    ctx.save();
    ctx.strokeStyle = template.background_url.includes('design_obsidian_gold')
      ? 'rgba(212, 175, 55, 0.36)'
      : 'rgba(231, 185, 148, 0.36)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(240, 368);
    ctx.lineTo(W - 240, 368);
    ctx.moveTo(240, 576);
    ctx.lineTo(W - 240, 576);
    ctx.stroke();
    ctx.restore();
  }

  // 4. Render elements sorted by z_index
  const sorted = [...template.elements].sort((a, b) => a.z_index - b.z_index);
  for (const el of sorted) {
    if (el.element_type === 'qr') {
      // Crisp rounded white quiet-zone plaque with subtle framing
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.25)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 6;
      ctx.fillStyle = '#FFFFFF';
      drawRoundedRectPath(ctx, el.x, el.y, el.width, el.height, 18);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.strokeStyle = isLightBg ? 'rgba(15, 23, 42, 0.14)' : 'rgba(245, 208, 138, 0.45)';
      ctx.lineWidth = 2;
      drawRoundedRectPath(ctx, el.x, el.y, el.width, el.height, 18);
      ctx.stroke();
      ctx.restore();

      if (pass.qrDataUrl) {
        try {
          const qrImg = await loadImage(pass.qrDataUrl);
          const pad = Math.round(Math.min(el.width, el.height) * 0.06);
          ctx.drawImage(qrImg, el.x + pad, el.y + pad, el.width - pad * 2, el.height - pad * 2);
        } catch {
          // ignore
        }
      } else {
        ctx.strokeStyle = '#94A3B8';
        ctx.strokeRect(el.x + 12, el.y + 12, el.width - 24, el.height - 24);
        ctx.fillStyle = '#475569';
        ctx.font = '600 18px Plus Jakarta Sans, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('QR CODE', el.x + el.width / 2, el.y + el.height / 2);
      }
      continue;
    }

    const txt = resolvePlaceholderText(el, pass);
    ctx.fillStyle = el.color || '#FFFFFF';
    ctx.font = `${el.font_weight || '600'} ${el.font_size || 28}px "${el.font_family || 'Plus Jakarta Sans'}", "Noto Sans Georgian", sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = el.align || 'center';

    const drawX =
      el.align === 'left' ? el.x : el.align === 'right' ? el.x + el.width : el.x + el.width / 2;
    const drawY = el.y + el.height / 2;

    ctx.fillText(txt, drawX, drawY, el.width);
  }
}

export async function generateSingleInvitationPng(
  template: InvitationTemplate,
  pass: Partial<InvitationPassPayload>
): Promise<string> {
  const canvas = document.createElement('canvas');
  await renderInvitationToCanvas(canvas, template, pass);
  return canvas.toDataURL('image/png');
}

export async function downloadSingleInvitationPdf(
  template: InvitationTemplate,
  pass: InvitationPassPayload
) {
  const pngUrl = await generateSingleInvitationPng(template, pass);
  const pdf = new jsPDF({
    orientation: template.orientation === 'landscape' ? 'landscape' : 'portrait',
    unit: 'px',
    format: [template.width, template.height],
  });
  pdf.addImage(pngUrl, 'PNG', 0, 0, template.width, template.height);
  pdf.save(`${pass.ticket_number || 'invitation'}.pdf`);
}

export async function downloadBulkInvitationsZip(
  template: InvitationTemplate,
  passes: InvitationPassPayload[],
  onProgress?: (done: number, total: number) => void
) {
  const zip = new JSZip();
  const canvas = document.createElement('canvas');

  for (let i = 0; i < passes.length; i++) {
    const p = passes[i];
    await renderInvitationToCanvas(canvas, template, p);
    const dataUrl = canvas.toDataURL('image/png');
    const base64 = dataUrl.split(',')[1];
    const safeName = (p.guest_name || p.ticket_number).replace(/[^a-zA-Z0-9\u10A0-\u10FF_-]+/g, '_');
    zip.file(`${p.ticket_number}_${safeName}.png`, base64, { base64: true });
    onProgress?.(i + 1, passes.length);
  }

  const blob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `invitations_${passes.length}.zip`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function downloadBulkInvitationsPdf(
  template: InvitationTemplate,
  passes: InvitationPassPayload[],
  onProgress?: (done: number, total: number) => void
) {
  const pdf = new jsPDF({
    orientation: template.orientation === 'landscape' ? 'landscape' : 'portrait',
    unit: 'px',
    format: [template.width, template.height],
  });
  const canvas = document.createElement('canvas');

  for (let i = 0; i < passes.length; i++) {
    const p = passes[i];
    await renderInvitationToCanvas(canvas, template, p);
    const pngUrl = canvas.toDataURL('image/png');
    if (i > 0) {
      pdf.addPage(
        [template.width, template.height],
        template.orientation === 'landscape' ? 'landscape' : 'portrait'
      );
    }
    pdf.addImage(pngUrl, 'PNG', 0, 0, template.width, template.height);
    onProgress?.(i + 1, passes.length);
  }
  pdf.save(`invitations_print_${passes.length}.pdf`);
}
