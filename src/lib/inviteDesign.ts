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
