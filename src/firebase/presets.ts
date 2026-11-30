// Ready-made invitation/ticket designs created for every new event.
// Background images live in public/assets/images and are referenced relatively,
// so they work on GitHub Pages under any base path.

export interface DesignPresetSpec {
  key: string;
  name: string;
  orientation: 'portrait' | 'landscape';
  width: number;
  height: number;
  backgroundUrl: string;
  backgroundColor: string;
  elements: Array<{
    elementType: 'qr' | 'placeholder' | 'text';
    placeholderKey: string;
    textContent: string;
    x: number;
    y: number;
    width: number;
    height: number;
    fontFamily: string;
    fontSize: number;
    fontWeight: string;
    color: string;
    align: 'left' | 'center' | 'right';
  }>;
}

export function buildRefinedDesignPresets(params: {
  eventName: string;
  venueName: string;
  startAt: string;
  hasVip?: boolean;
}): DesignPresetSpec[] {
  const dateShort = params.startAt
    ? new Date(params.startAt).toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      })
    : '2027';
  const dateVenue = `${dateShort} · ${params.venueName || 'Main Arena'}`;

  return [
    {
      key: 'obsidian_gold',
      name: params.hasVip ? 'Obsidian Gold VIP' : 'Obsidian Gold Edition',
      orientation: 'portrait',
      width: 900,
      height: 1200,
      backgroundUrl: 'assets/images/design_obsidian_gold_1794513993310.jpg',
      backgroundColor: '#0D111A',
      elements: [
        { elementType: 'text', placeholderKey: '', textContent: 'OFFICIAL PASS', x: 180, y: 204, width: 540, height: 28, fontFamily: 'Plus Jakarta Sans', fontSize: 15, fontWeight: '700', color: '#D4AF37', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{event_name}}', textContent: params.eventName, x: 150, y: 244, width: 600, height: 62, fontFamily: 'Plus Jakarta Sans', fontSize: 34, fontWeight: '800', color: '#F5D08A', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{ticket_type}}', textContent: params.hasVip ? 'VIP Invitation' : 'Official Pass', x: 180, y: 314, width: 540, height: 38, fontFamily: 'Plus Jakarta Sans', fontSize: 21, fontWeight: '600', color: '#E2E8F0', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{guest_name}}', textContent: 'სტუმარი', x: 140, y: 396, width: 620, height: 64, fontFamily: 'Noto Sans Georgian', fontSize: 38, fontWeight: '700', color: '#FFFFFF', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{event_date}}', textContent: dateVenue, x: 150, y: 472, width: 600, height: 36, fontFamily: 'Plus Jakarta Sans', fontSize: 19, fontWeight: '500', color: '#CBD5E1', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{admission_count}}', textContent: 'დაშვება: 1 პერსონა', x: 200, y: 520, width: 500, height: 34, fontFamily: 'Noto Sans Georgian', fontSize: 19, fontWeight: '600', color: '#FCD34D', align: 'center' },
        { elementType: 'qr', placeholderKey: '{{qr_code}}', textContent: '', x: 315, y: 608, width: 270, height: 270, fontFamily: 'Plus Jakarta Sans', fontSize: 16, fontWeight: '400', color: '#000000', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{ticket_number}}', textContent: 'EF-0001', x: 250, y: 916, width: 400, height: 36, fontFamily: 'JetBrains Mono', fontSize: 19, fontWeight: '600', color: '#D4AF37', align: 'center' },
      ],
    },
    {
      key: 'aurora_ticket',
      name: 'Aurora Festival Ticket',
      orientation: 'landscape',
      width: 1280,
      height: 640,
      backgroundUrl: 'assets/images/design_festival_sunset_1794513994117.jpg',
      backgroundColor: '#0B0F1F',
      elements: [
        { elementType: 'placeholder', placeholderKey: '{{ticket_type}}', textContent: 'General Admission', x: 80, y: 76, width: 720, height: 40, fontFamily: 'Plus Jakarta Sans', fontSize: 20, fontWeight: '700', color: '#38BDF8', align: 'left' },
        { elementType: 'placeholder', placeholderKey: '{{event_name}}', textContent: params.eventName, x: 80, y: 132, width: 740, height: 76, fontFamily: 'Plus Jakarta Sans', fontSize: 44, fontWeight: '800', color: '#FFFFFF', align: 'left' },
        { elementType: 'placeholder', placeholderKey: '{{guest_name}}', textContent: 'სტუმარი', x: 80, y: 268, width: 740, height: 66, fontFamily: 'Noto Sans Georgian', fontSize: 38, fontWeight: '700', color: '#FDE68A', align: 'left' },
        { elementType: 'placeholder', placeholderKey: '{{event_date}}', textContent: dateVenue, x: 80, y: 368, width: 740, height: 42, fontFamily: 'Plus Jakarta Sans', fontSize: 22, fontWeight: '500', color: '#E2E8F0', align: 'left' },
        { elementType: 'placeholder', placeholderKey: '{{admission_count}}', textContent: 'დაშვება: 1 პერსონა', x: 80, y: 446, width: 480, height: 40, fontFamily: 'Noto Sans Georgian', fontSize: 20, fontWeight: '600', color: '#A5B4FC', align: 'left' },
        { elementType: 'qr', placeholderKey: '{{qr_code}}', textContent: '', x: 940, y: 118, width: 280, height: 280, fontFamily: 'Plus Jakarta Sans', fontSize: 16, fontWeight: '400', color: '#000000', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{ticket_number}}', textContent: 'EF-0001', x: 920, y: 440, width: 320, height: 40, fontFamily: 'JetBrains Mono', fontSize: 21, fontWeight: '700', color: '#FFFFFF', align: 'center' },
        { elementType: 'text', placeholderKey: '', textContent: 'ADMIT · SCAN AT GATE', x: 920, y: 500, width: 320, height: 30, fontFamily: 'Plus Jakarta Sans', fontSize: 13, fontWeight: '600', color: '#94A3B8', align: 'center' },
      ],
    },
    {
      key: 'emerald_atelier',
      name: params.hasVip ? 'Emerald Atelier VIP' : 'Emerald Atelier Edition',
      orientation: 'portrait',
      width: 900,
      height: 1200,
      backgroundUrl: 'assets/images/design_emerald_atelier_1794513994510.jpg',
      backgroundColor: '#071F1A',
      elements: [
        { elementType: 'placeholder', placeholderKey: '{{event_name}}', textContent: params.eventName, x: 150, y: 244, width: 600, height: 62, fontFamily: 'Plus Jakarta Sans', fontSize: 34, fontWeight: '800', color: '#F3D1B0', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{ticket_type}}', textContent: params.hasVip ? 'VIP Lounge' : 'Invitation', x: 180, y: 314, width: 540, height: 38, fontFamily: 'Plus Jakarta Sans', fontSize: 21, fontWeight: '600', color: '#A7F3D0', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{guest_name}}', textContent: 'სტუმარი', x: 140, y: 396, width: 620, height: 64, fontFamily: 'Noto Sans Georgian', fontSize: 38, fontWeight: '700', color: '#FFFFFF', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{event_date}}', textContent: dateVenue, x: 150, y: 472, width: 600, height: 36, fontFamily: 'Plus Jakarta Sans', fontSize: 19, fontWeight: '500', color: '#CBD5E1', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{admission_count}}', textContent: 'დაშვება: 1 პერსონა', x: 200, y: 520, width: 500, height: 34, fontFamily: 'Noto Sans Georgian', fontSize: 19, fontWeight: '600', color: '#F3D1B0', align: 'center' },
        { elementType: 'qr', placeholderKey: '{{qr_code}}', textContent: '', x: 315, y: 608, width: 270, height: 270, fontFamily: 'Plus Jakarta Sans', fontSize: 16, fontWeight: '400', color: '#000000', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{ticket_number}}', textContent: 'EF-0001', x: 250, y: 916, width: 400, height: 36, fontFamily: 'JetBrains Mono', fontSize: 19, fontWeight: '600', color: '#F3D1B0', align: 'center' },
      ],
    },
    {
      key: 'botanical_ivory',
      name: 'Alabaster Botanical Editorial',
      orientation: 'portrait',
      width: 900,
      height: 1200,
      backgroundUrl: 'assets/images/design_ivory_botanical_1794513994015.jpg',
      backgroundColor: '#FAF7F2',
      elements: [
        { elementType: 'text', placeholderKey: '', textContent: 'მოსაწვევი · INVITATION', x: 180, y: 196, width: 540, height: 30, fontFamily: 'Noto Sans Georgian', fontSize: 15, fontWeight: '700', color: '#8C6D3F', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{event_name}}', textContent: params.eventName, x: 150, y: 238, width: 600, height: 62, fontFamily: 'Plus Jakarta Sans', fontSize: 34, fontWeight: '800', color: '#1B3B2B', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{ticket_type}}', textContent: 'Regular Invitation', x: 180, y: 308, width: 540, height: 36, fontFamily: 'Plus Jakarta Sans', fontSize: 20, fontWeight: '600', color: '#475569', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{guest_name}}', textContent: 'სტუმარი', x: 140, y: 392, width: 620, height: 64, fontFamily: 'Noto Sans Georgian', fontSize: 38, fontWeight: '700', color: '#0F172A', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{event_date}}', textContent: dateVenue, x: 150, y: 468, width: 600, height: 36, fontFamily: 'Plus Jakarta Sans', fontSize: 19, fontWeight: '500', color: '#475569', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{admission_count}}', textContent: 'დაშვება: 1 პერსონა', x: 200, y: 518, width: 500, height: 34, fontFamily: 'Noto Sans Georgian', fontSize: 18, fontWeight: '600', color: '#1B3B2B', align: 'center' },
        { elementType: 'qr', placeholderKey: '{{qr_code}}', textContent: '', x: 320, y: 596, width: 260, height: 260, fontFamily: 'Plus Jakarta Sans', fontSize: 16, fontWeight: '400', color: '#000000', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{ticket_number}}', textContent: 'EF-0001', x: 250, y: 890, width: 400, height: 34, fontFamily: 'JetBrains Mono', fontSize: 18, fontWeight: '600', color: '#64748B', align: 'center' },
      ],
    },
    {
      key: 'tbilisi_ticket',
      name: 'Tbilisi Architectural Ticket',
      orientation: 'landscape',
      width: 1280,
      height: 640,
      backgroundUrl: '',
      backgroundColor: '#FAF8F5',
      elements: [
        { elementType: 'text', placeholderKey: '', textContent: 'EVENTFLOW · OFFICIAL ENTRY PASS', x: 86, y: 74, width: 700, height: 32, fontFamily: 'Plus Jakarta Sans', fontSize: 15, fontWeight: '700', color: '#4F46E5', align: 'left' },
        { elementType: 'placeholder', placeholderKey: '{{event_name}}', textContent: params.eventName, x: 86, y: 124, width: 730, height: 76, fontFamily: 'Plus Jakarta Sans', fontSize: 42, fontWeight: '800', color: '#0F172A', align: 'left' },
        { elementType: 'placeholder', placeholderKey: '{{ticket_type}}', textContent: 'General Admission', x: 86, y: 214, width: 640, height: 40, fontFamily: 'Plus Jakarta Sans', fontSize: 22, fontWeight: '700', color: '#4F46E5', align: 'left' },
        { elementType: 'placeholder', placeholderKey: '{{guest_name}}', textContent: 'სტუმარი', x: 86, y: 298, width: 730, height: 64, fontFamily: 'Noto Sans Georgian', fontSize: 36, fontWeight: '700', color: '#0F172A', align: 'left' },
        { elementType: 'placeholder', placeholderKey: '{{event_date}}', textContent: dateVenue, x: 86, y: 396, width: 730, height: 40, fontFamily: 'Plus Jakarta Sans', fontSize: 20, fontWeight: '500', color: '#475569', align: 'left' },
        { elementType: 'placeholder', placeholderKey: '{{admission_count}}', textContent: 'დაშვება: 1 პერსონა', x: 86, y: 462, width: 460, height: 38, fontFamily: 'Noto Sans Georgian', fontSize: 19, fontWeight: '600', color: '#0F172A', align: 'left' },
        { elementType: 'qr', placeholderKey: '{{qr_code}}', textContent: '', x: 940, y: 118, width: 280, height: 280, fontFamily: 'Plus Jakarta Sans', fontSize: 16, fontWeight: '400', color: '#000000', align: 'center' },
        { elementType: 'placeholder', placeholderKey: '{{ticket_number}}', textContent: 'EF-0001', x: 920, y: 440, width: 320, height: 38, fontFamily: 'JetBrains Mono', fontSize: 20, fontWeight: '700', color: '#0F172A', align: 'center' },
        { elementType: 'text', placeholderKey: '', textContent: 'VALID FOR ENTRY', x: 920, y: 498, width: 320, height: 28, fontFamily: 'Plus Jakarta Sans', fontSize: 13, fontWeight: '600', color: '#64748B', align: 'center' },
      ],
    },
  ];
}

