import { DatabaseSync } from 'node:sqlite';
import { generateId } from '../crypto';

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
      backgroundUrl: '/src/assets/images/design_obsidian_gold_1794513993310.jpg',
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
      backgroundUrl: '/src/assets/images/design_festival_sunset_1794513994117.jpg',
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
      backgroundUrl: '/src/assets/images/design_emerald_atelier_1794513994510.jpg',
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
      backgroundUrl: '/src/assets/images/design_ivory_botanical_1794513994015.jpg',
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

export function insertPresetTemplatesForEvent(
  db: DatabaseSync,
  params: {
    organizationId: string;
    eventId: string;
    eventName: string;
    venueName: string;
    startAt: string;
    hasVip?: boolean;
    createdBy: string;
  }
): Record<string, string> {
  const presets = buildRefinedDesignPresets(params);
  const existingNames = new Set(
    (
      db
        .prepare('SELECT name FROM invitation_templates WHERE event_id = ?')
        .all(params.eventId) as Array<{ name: string }>
    ).map((r) => r.name)
  );

  const insertTpl = db.prepare(`
    INSERT INTO invitation_templates (
      id, organization_id, event_id, name, orientation, width, height, background_url, background_color, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertEl = db.prepare(`
    INSERT INTO template_elements (
      id, template_id, element_type, placeholder_key, text_content,
      x, y, width, height, font_family, font_size, font_weight, color, align, z_index
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const byKey: Record<string, string> = {};
  for (const preset of presets) {
    if (existingNames.has(preset.name)) continue;
    const tplId = generateId('tpl');
    insertTpl.run(
      tplId,
      params.organizationId,
      params.eventId,
      preset.name,
      preset.orientation,
      preset.width,
      preset.height,
      preset.backgroundUrl,
      preset.backgroundColor,
      params.createdBy
    );
    preset.elements.forEach((el, idx) => {
      insertEl.run(
        generateId('el'),
        tplId,
        el.elementType,
        el.placeholderKey,
        el.textContent,
        el.x,
        el.y,
        el.width,
        el.height,
        el.fontFamily,
        el.fontSize,
        el.fontWeight,
        el.color,
        el.align,
        idx + 1
      );
    });
    byKey[preset.key] = tplId;
  }
  return byKey;
}

export function bootstrapEventResources(
  db: DatabaseSync,
  params: {
    organizationId: string;
    eventId: string;
    eventName: string;
    venueName: string;
    startAt: string;
    totalCapacity: number;
    hasVip: boolean;
    generalQuantity?: number;
    vipQuantity?: number;
    generalPriceGel?: number;
    vipPriceGel?: number;
    createdBy: string;
  }
) {
  const zGen = generateId('zone');
  db.prepare(
    `INSERT INTO access_zones (id, event_id, name, code, description, capacity, is_restricted) VALUES (?, ?, 'Main Arena (General)', 'GENERAL', 'მთავარი ზონა', ?, 0)`
  ).run(zGen, params.eventId, params.totalCapacity);

  const gMain = generateId('gate');
  db.prepare(
    `INSERT INTO entry_gates (id, event_id, name, code, gate_type, zone_id) VALUES (?, ?, 'Gate A — მთავარი შესასვლელი', 'GATE-A', 'main', ?)`
  ).run(gMain, params.eventId, zGen);

  let zVip: string | null = null;
  let zBs: string | null = null;
  let gVip: string | null = null;

  if (params.hasVip) {
    zVip = generateId('zone');
    zBs = generateId('zone');
    const vipCap = Math.max(20, Math.round(params.totalCapacity * 0.2));
    db.prepare(
      `INSERT INTO access_zones (id, event_id, name, code, description, capacity, is_restricted) VALUES (?, ?, 'VIP Lounge', 'VIP', 'VIP ტერასა და ლაუნჯი', ?, 1)`
    ).run(zVip, params.eventId, vipCap);
    db.prepare(
      `INSERT INTO access_zones (id, event_id, name, code, description, capacity, is_restricted) VALUES (?, ?, 'Backstage', 'BACKSTAGE', 'არტისტებისა და გუნდის ზონა', ?, 1)`
    ).run(zBs, params.eventId, Math.max(15, Math.round(params.totalCapacity * 0.05)));

    gVip = generateId('gate');
    db.prepare(
      `INSERT INTO entry_gates (id, event_id, name, code, gate_type, zone_id) VALUES (?, ?, 'VIP Entrance', 'GATE-VIP', 'vip', ?)`
    ).run(gVip, params.eventId, zVip);
  }

  // Create 5 refined designs right away for this event
  const tplIds = insertPresetTemplatesForEvent(db, {
    organizationId: params.organizationId,
    eventId: params.eventId,
    eventName: params.eventName,
    venueName: params.venueName,
    startAt: params.startAt,
    hasVip: params.hasVip,
    createdBy: params.createdBy,
  });

  const ticketTplId = tplIds.aurora_ticket || tplIds.tbilisi_ticket || null;
  const editorialTplId = tplIds.botanical_ivory || tplIds.tbilisi_ticket || null;
  const vipTplId = tplIds.obsidian_gold || tplIds.emerald_atelier || null;

  const cap = Math.max(10, params.totalCapacity);
  const requestedVipQty = params.hasVip
    ? Math.min(cap, Math.max(1, params.vipQuantity ?? Math.max(10, Math.round(cap * 0.15))))
    : 0;
  const requestedGenQty = Math.min(
    Math.max(1, cap - requestedVipQty),
    Math.max(1, params.generalQuantity ?? Math.max(1, Math.round((cap - requestedVipQty) * 0.75)))
  );
  const regularQty = Math.max(1, Math.round((cap - requestedVipQty) * 0.2));

  const catGeneral = generateId('cat');
  const catRegular = generateId('cat');
  const insertCat = db.prepare(`
    INSERT INTO ticket_categories (
      id, event_id, name, color, description, total_quantity, issued_quantity,
      price_gel, max_admissions_per_pass, allow_reentry, allowed_gate_ids_json,
      allowed_zone_ids_json, template_id, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 1)
  `);

  insertCat.run(
    catGeneral,
    params.eventId,
    'General Admission',
    '#2563EB',
    'სტანდარტული შესვლის ბილეთი',
    requestedGenQty,
    params.generalPriceGel ?? 60,
    1,
    0,
    JSON.stringify([gMain]),
    JSON.stringify([zGen]),
    ticketTplId
  );

  insertCat.run(
    catRegular,
    params.eventId,
    'Regular Invitation',
    '#0D9488',
    'სტანდარტული მოსაწვევი სტუმრებისთვის',
    regularQty,
    0,
    1,
    0,
    JSON.stringify([gMain]),
    JSON.stringify([zGen]),
    editorialTplId
  );

  let catVip: string | null = null;
  if (params.hasVip && zVip && gVip) {
    catVip = generateId('cat');
    insertCat.run(
      catVip,
      params.eventId,
      'VIP Invitation',
      '#D97706',
      'VIP ზონისა და პრიორიტეტული შესვლის ბილეთი',
      requestedVipQty,
      params.vipPriceGel ?? 180,
      2,
      1,
      JSON.stringify([gMain, gVip]),
      JSON.stringify([zGen, zVip]),
      vipTplId
    );
  }

  // Create Event Guest Lists
  db.prepare(
    `INSERT INTO guest_lists (id, event_id, name, description, default_category_id) VALUES (?, ?, 'Main Guest List', 'ამ ღონისძიების ძირითადი სია', ?)`
  ).run(generateId('gl'), params.eventId, catRegular);

  if (params.hasVip && catVip) {
    db.prepare(
      `INSERT INTO guest_lists (id, event_id, name, description, default_category_id) VALUES (?, ?, 'VIP Guest List', 'ამ ღონისძიების VIP სტუმრების სია', ?)`
    ).run(generateId('gl'), params.eventId, catVip);
  }
}

export function ensureVipResourcesForEvent(
  db: DatabaseSync,
  eventId: string,
  userId: string
) {
  const existingVipZone = db
    .prepare(`SELECT id FROM access_zones WHERE event_id = ? AND (code = 'VIP' OR is_restricted = 1) LIMIT 1`)
    .get(eventId) as { id: string } | undefined;

  let vipZoneId = existingVipZone?.id;
  if (!vipZoneId) {
    vipZoneId = generateId('zone');
    db.prepare(
      `INSERT INTO access_zones (id, event_id, name, code, description, capacity, is_restricted) VALUES (?, ?, 'VIP Lounge', 'VIP', 'VIP ტერასა და ლაუნჯი', 150, 1)`
    ).run(vipZoneId, eventId);
  }

  const existingVipGate = db
    .prepare(`SELECT id FROM entry_gates WHERE event_id = ? AND gate_type = 'vip' LIMIT 1`)
    .get(eventId) as { id: string } | undefined;
  let vipGateId = existingVipGate?.id;
  if (!vipGateId) {
    vipGateId = generateId('gate');
    db.prepare(
      `INSERT INTO entry_gates (id, event_id, name, code, gate_type, zone_id) VALUES (?, ?, 'VIP Entrance', 'GATE-VIP', 'vip', ?)`
    ).run(vipGateId, eventId, vipZoneId);
  }

  const mainZone = db
    .prepare(`SELECT id FROM access_zones WHERE event_id = ? AND is_restricted = 0 LIMIT 1`)
    .get(eventId) as { id: string } | undefined;
  const mainGate = db
    .prepare(`SELECT id FROM entry_gates WHERE event_id = ? AND gate_type = 'main' LIMIT 1`)
    .get(eventId) as { id: string } | undefined;

  const existingVipCat = db
    .prepare(`SELECT id FROM ticket_categories WHERE event_id = ? AND LOWER(name) LIKE '%vip%' LIMIT 1`)
    .get(eventId) as { id: string } | undefined;

  let vipCatId = existingVipCat?.id;
  if (!vipCatId) {
    const ev = db.prepare('SELECT total_capacity FROM events WHERE id = ?').get(eventId) as { total_capacity: number } | undefined;
    const vipTpl = db
      .prepare(`SELECT id FROM invitation_templates WHERE event_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(eventId) as { id: string } | undefined;
    vipCatId = generateId('cat');
    const zoneIds = [mainZone?.id, vipZoneId].filter(Boolean);
    const gateIds = [mainGate?.id, vipGateId].filter(Boolean);
    db.prepare(`
      INSERT INTO ticket_categories (
        id, event_id, name, color, description, total_quantity, issued_quantity,
        price_gel, max_admissions_per_pass, allow_reentry, allowed_gate_ids_json,
        allowed_zone_ids_json, template_id, is_active
      ) VALUES (?, ?, 'VIP Invitation', '#D97706', 'VIP ზონის და პრიორიტეტული შესვლის ბილეთი', ?, 0, 180, 2, 1, ?, ?, ?, 1)
    `).run(
      vipCatId,
      eventId,
      Math.max(20, Math.round((ev?.total_capacity || 500) * 0.15)),
      JSON.stringify(gateIds),
      JSON.stringify(zoneIds),
      vipTpl?.id ?? null
    );
  }

  const existingVipList = db
    .prepare(`SELECT id FROM guest_lists WHERE event_id = ? AND LOWER(name) LIKE '%vip%' LIMIT 1`)
    .get(eventId) as { id: string } | undefined;

  if (!existingVipList) {
    db.prepare(
      `INSERT INTO guest_lists (id, event_id, name, description, default_category_id) VALUES (?, ?, 'VIP Guest List', 'VIP სტუმრების სია', ?)`
    ).run(generateId('gl'), eventId, vipCatId);
  }

  // Ensure templates exist too
  const eventRow = db.prepare('SELECT organization_id, name, venue_name, start_at FROM events WHERE id = ?').get(eventId) as
    | { organization_id: string; name: string; venue_name: string; start_at: string }
    | undefined;
  if (eventRow) {
    insertPresetTemplatesForEvent(db, {
      organizationId: eventRow.organization_id,
      eventId,
      eventName: eventRow.name,
      venueName: eventRow.venue_name,
      startAt: eventRow.start_at,
      hasVip: true,
      createdBy: userId,
    });
  }
}
