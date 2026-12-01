import { WriteBatch, deleteDoc, where } from 'firebase/firestore';
import { buildRefinedDesignPresets } from '../presets';
import { SessionUser, requirePerm, requireUser } from '../session';
import { fullStats, invalidateStats, lightStats, listGates, listZones } from '../stats';
import { C, Row, auditOp, byEvent, commitInChunks, getRow, listRows, ref } from '../store';
import { ApiError, genId, nowIso } from '../util';

export function canSeeAllEvents(u: SessionUser) {
  return u.orgRoleCode === 'super_admin' || u.orgRoleCode === 'org_admin';
}

/** Throws unless the user may work on this event (admins: all; others: assigned via eventStaff). */
export async function assertEventAccess(u: SessionUser, eventId: string): Promise<Row> {
  const ev = await getRow(C.events, eventId);
  if (!ev || ev.organization_id !== u.organizationId) throw new ApiError(404, 'NOT_FOUND', 'ღონისძიება ვერ მოიძებნა');
  if (canSeeAllEvents(u)) return ev;
  const assignment = await getRow(C.eventStaff, `${eventId}_${u.id}`);
  if (!assignment || assignment.is_active !== true) throw new ApiError(403, 'FORBIDDEN', 'თქვენ არ გაქვთ წვდომა ამ ღონისძიებაზე');
  return ev;
}

export async function listEvents() {
  const u = await requireUser();
  let events = await listRows(C.events, where('organization_id', '==', u.organizationId));
  if (!canSeeAllEvents(u)) {
    const mine = await listRows(C.eventStaff, where('user_id', '==', u.id), where('is_active', '==', true));
    const allowed = new Set(mine.map((m) => m.event_id));
    events = events.filter((e) => allowed.has(e.id));
  }
  events.sort((a, b) => String(a.start_at).localeCompare(String(b.start_at)));
  const withStats = await Promise.all(
    events.map(async (e) => {
      const s = await lightStats(e.id).catch(() => null);
      return {
        ...e,
        stats: s
          ? {
              totalIssuedPasses: s.totalIssuedPasses,
              totalExpectedAttendees: s.totalExpectedAttendees,
              totalPeopleAdmitted: s.totalPeopleAdmitted,
              uniquePassesUsed: s.uniquePassesUsed,
            }
          : null,
      };
    })
  );
  return { events: withStats };
}

export function presetTemplateOps(params: {
  orgId: string;
  eventId: string;
  eventName: string;
  venueName: string;
  startAt: string;
  hasVip: boolean;
  createdBy: string;
  skipNames?: Set<string>;
}) {
  const ops: Array<(b: WriteBatch) => void> = [];
  const byKey: Record<string, string> = {};
  for (const preset of buildRefinedDesignPresets(params)) {
    if (params.skipNames?.has(preset.name)) continue;
    const id = genId('tpl');
    byKey[preset.key] = id;
    const data = {
      org_id: params.orgId,
      event_id: params.eventId,
      name: preset.name,
      orientation: preset.orientation,
      width: preset.width,
      height: preset.height,
      background_url: preset.backgroundUrl,
      background_color: preset.backgroundColor,
      created_by: params.createdBy,
      created_at: nowIso(),
      updated_at: nowIso(),
      elements: preset.elements.map((el, idx) => ({
        id: genId('el'),
        element_type: el.elementType,
        placeholder_key: el.placeholderKey,
        text_content: el.textContent,
        x: el.x,
        y: el.y,
        width: el.width,
        height: el.height,
        font_family: el.fontFamily,
        font_size: el.fontSize,
        font_weight: el.fontWeight,
        color: el.color,
        align: el.align,
        z_index: idx + 1,
      })),
    };
    ops.push((b) => b.set(ref(C.templates, id), data));
  }
  return { ops, byKey };
}

function categoryDoc(eventId: string, p: {
  name: string; color: string; description: string; total: number; price: number; maxAdm: number; reentry: boolean;
  gates: string[]; zones: string[]; templateId: string | null;
}) {
  return {
    event_id: eventId,
    name: p.name,
    color: p.color,
    description: p.description,
    total_quantity: p.total,
    issued_quantity: 0,
    price_gel: p.price,
    max_admissions_per_pass: p.maxAdm,
    allow_reentry: p.reentry ? 1 : 0,
    valid_from: null,
    valid_until: null,
    allowed_gate_ids_json: JSON.stringify(p.gates),
    allowed_zone_ids_json: JSON.stringify(p.zones),
    template_id: p.templateId,
    is_active: 1,
    created_at: nowIso(),
  };
}

export async function createEvent(body: Row) {
  const u = await requirePerm('event:create');
  if (!body.name || String(body.name).trim().length < 2) throw new ApiError(400, 'VALIDATION', 'მიუთითეთ ღონისძიების სახელი');
  if (!body.venueName) throw new ApiError(400, 'VALIDATION', 'მიუთითეთ ადგილი');
  if (!body.startAt || !body.endAt) throw new ApiError(400, 'VALIDATION', 'მიუთითეთ თარიღები');
  const totalCapacity = Math.max(1, Math.floor(Number(body.totalCapacity || 0)));
  const hasVip = body.hasVip !== false;
  const eventId = genId('ev');
  const ops: Array<(b: WriteBatch) => void> = [];

  const event = {
    organization_id: u.organizationId,
    manager_user_id: u.id,
    manager_name: u.fullName,
    name: String(body.name).trim(),
    description: String(body.description || ''),
    cover_image_url: String(body.coverImageUrl || 'assets/images/event_summer_festival_1794512419707.jpg'),
    venue_name: String(body.venueName),
    location: String(body.location || 'Tbilisi, Georgia'),
    start_at: String(body.startAt),
    end_at: String(body.endAt),
    timezone: String(body.timezone || 'Asia/Tbilisi'),
    status: String(body.status || 'published'),
    total_capacity: totalCapacity,
    estimated_attendees: Number(body.estimatedAttendees ?? Math.round(totalCapacity * 0.8)),
    auto_admit_on_scan: body.autoAdmitOnScan ? 1 : 0,
    has_vip: hasVip ? 1 : 0,
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  ops.push((b) => b.set(ref(C.events, eventId), event));

  // zones & gates
  const zGen = genId('zone');
  const gMain = genId('gate');
  ops.push((b) => b.set(ref(C.zones, zGen), { event_id: eventId, name: 'Main Arena (General)', code: 'GENERAL', description: 'მთავარი ზონა', capacity: totalCapacity, is_restricted: 0, created_at: nowIso() }));
  ops.push((b) => b.set(ref(C.gates, gMain), { event_id: eventId, name: 'Gate A — მთავარი შესასვლელი', code: 'GATE-A', gate_type: 'main', zone_id: zGen, is_active: 1, created_at: nowIso() }));
  let zVip: string | null = null;
  let gVip: string | null = null;
  if (hasVip) {
    zVip = genId('zone');
    const zBs = genId('zone');
    gVip = genId('gate');
    ops.push((b) => b.set(ref(C.zones, zVip!), { event_id: eventId, name: 'VIP Lounge', code: 'VIP', description: 'VIP ტერასა და ლაუნჯი', capacity: Math.max(20, Math.round(totalCapacity * 0.2)), is_restricted: 1, created_at: nowIso() }));
    ops.push((b) => b.set(ref(C.zones, zBs), { event_id: eventId, name: 'Backstage', code: 'BACKSTAGE', description: 'არტისტებისა და გუნდის ზონა', capacity: Math.max(15, Math.round(totalCapacity * 0.05)), is_restricted: 1, created_at: nowIso() }));
    ops.push((b) => b.set(ref(C.gates, gVip!), { event_id: eventId, name: 'VIP Entrance', code: 'GATE-VIP', gate_type: 'vip', zone_id: zVip, is_active: 1, created_at: nowIso() }));
  }

  const tpl = presetTemplateOps({ orgId: u.organizationId, eventId, eventName: event.name, venueName: event.venue_name, startAt: event.start_at, hasVip, createdBy: u.id });
  ops.push(...tpl.ops);

  const cap = Math.max(10, totalCapacity);
  const vipQty = hasVip ? Math.min(cap, Math.max(1, Number(body.vipQuantity ?? Math.max(10, Math.round(cap * 0.15))))) : 0;
  const genQty = Math.min(Math.max(1, cap - vipQty), Math.max(1, Number(body.generalQuantity ?? Math.round((cap - vipQty) * 0.75))));
  const regularQty = Math.max(1, Math.round((cap - vipQty) * 0.2));
  const catGeneral = genId('cat');
  const catRegular = genId('cat');
  ops.push((b) => b.set(ref(C.categories, catGeneral), categoryDoc(eventId, {
    name: 'General Admission', color: '#2563EB', description: 'სტანდარტული შესვლის ბილეთი', total: genQty, price: Number(body.generalPriceGel ?? 60),
    maxAdm: 1, reentry: false, gates: [gMain], zones: [zGen], templateId: tpl.byKey.aurora_ticket || null,
  })));
  ops.push((b) => b.set(ref(C.categories, catRegular), categoryDoc(eventId, {
    name: 'Regular Invitation', color: '#0D9488', description: 'სტანდარტული მოსაწვევი სტუმრებისთვის', total: regularQty, price: 0,
    maxAdm: 1, reentry: false, gates: [gMain], zones: [zGen], templateId: tpl.byKey.botanical_ivory || null,
  })));
  let catVip: string | null = null;
  if (hasVip && zVip && gVip) {
    catVip = genId('cat');
    ops.push((b) => b.set(ref(C.categories, catVip!), categoryDoc(eventId, {
      name: 'VIP Invitation', color: '#D97706', description: 'VIP ზონისა და პრიორიტეტული შესვლის ბილეთი', total: vipQty, price: Number(body.vipPriceGel ?? 180),
      maxAdm: 2, reentry: true, gates: [gMain, gVip], zones: [zGen, zVip], templateId: tpl.byKey.obsidian_gold || null,
    })));
  }
  ops.push((b) => b.set(ref(C.categories, genId('cat')), { ...categoryDoc(eventId, {
    name: 'Invites', color: '#0EA5E9', description: 'ინვაითები — რაოდენობის შეზღუდვის გარეშე', total: 1_000_000, price: 0,
    maxAdm: 1, reentry: false, gates: [gMain], zones: [zGen], templateId: tpl.byKey.botanical_ivory || null,
  }), unlimited: true }));
  ops.push((b) => b.set(ref(C.guestLists, genId('gl')), { event_id: eventId, name: 'Main Guest List', description: 'ამ ღონისძიების ძირითადი სია', default_category_id: catRegular, created_at: nowIso() }));
  if (catVip) {
    ops.push((b) => b.set(ref(C.guestLists, genId('gl')), { event_id: eventId, name: 'VIP Guest List', description: 'ამ ღონისძიების VIP სტუმრების სია', default_category_id: catVip, created_at: nowIso() }));
  }
  ops.push(auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'EVENT_CREATED', targetType: 'event', targetId: eventId, after: { name: event.name, totalCapacity, hasVip } }));
  await commitInChunks(ops);
  return { event: { id: eventId, ...event } };
}

export async function getEvent(eventId: string) {
  const u = await requirePerm('event:view');
  const event = await assertEventAccess(u, eventId);
  const [gates, zones, stats] = await Promise.all([listGates(eventId), listZones(eventId), lightStats(eventId)]);
  return { event, gates, zones, stats };
}

export async function getEventStats(eventId: string) {
  const u = await requirePerm('event:view');
  await assertEventAccess(u, eventId);
  return { stats: await fullStats(eventId) };
}

export async function patchEvent(eventId: string, body: Row) {
  const u = await requirePerm('event:edit');
  const ev = await assertEventAccess(u, eventId);
  const map: Row = {
    name: body.name,
    description: body.description,
    venue_name: body.venueName,
    location: body.location,
    start_at: body.startAt,
    end_at: body.endAt,
    status: body.status,
    total_capacity: body.totalCapacity,
    estimated_attendees: body.estimatedAttendees,
    auto_admit_on_scan: body.autoAdmitOnScan === undefined ? undefined : body.autoAdmitOnScan ? 1 : 0,
    has_vip: body.hasVip === undefined ? undefined : body.hasVip ? 1 : 0,
    cover_image_url: body.coverImageUrl,
  };
  if (typeof body.coverImageUrl === 'string' && body.coverImageUrl.length > 900_000) {
    throw new ApiError(413, 'TOO_LARGE', 'ქავერის სურათი ძალიან დიდია');
  }
  const update: Row = { updated_at: nowIso() };
  for (const [k, v] of Object.entries(map)) if (v !== undefined) update[k] = v;
  const ops: Array<(b: WriteBatch) => void> = [(b) => b.update(ref(C.events, eventId), update)];

  if (body.hasVip === true) ops.push(...(await ensureVipOps(eventId, ev, u)));
  // keep the public invitation page in sync
  const inv = await getRow(C.invites, eventId);
  if (inv) {
    const merged = { ...ev, ...update };
    ops.push((b) => b.update(ref(C.invites, eventId), { event: publicEventInfo(merged) }));
  }
  await commitInChunks(ops);
  invalidateStats(eventId);
  return { event: { ...ev, ...update } };
}

export function publicEventInfo(ev: Row) {
  return {
    name: String(ev.name || ''),
    description: String(ev.description || ''),
    cover_image_url: String(ev.cover_image_url || ''),
    venue_name: String(ev.venue_name || ''),
    location: String(ev.location || ''),
    start_at: String(ev.start_at || ''),
    end_at: String(ev.end_at || ''),
  };
}

async function ensureVipOps(eventId: string, ev: Row, u: SessionUser) {
  const ops: Array<(b: WriteBatch) => void> = [];
  const [zones, gates, cats, lists, templates] = await Promise.all([
    byEvent(C.zones, eventId), byEvent(C.gates, eventId), byEvent(C.categories, eventId), byEvent(C.guestLists, eventId), byEvent(C.templates, eventId),
  ]);
  let vipZone = zones.find((z) => z.code === 'VIP' || Number(z.is_restricted) === 1)?.id;
  if (!vipZone) {
    vipZone = genId('zone');
    const id = vipZone;
    ops.push((b) => b.set(ref(C.zones, id), { event_id: eventId, name: 'VIP Lounge', code: 'VIP', description: 'VIP ტერასა და ლაუნჯი', capacity: 150, is_restricted: 1, created_at: nowIso() }));
  }
  let vipGate = gates.find((g) => g.gate_type === 'vip')?.id;
  if (!vipGate) {
    vipGate = genId('gate');
    const id = vipGate;
    ops.push((b) => b.set(ref(C.gates, id), { event_id: eventId, name: 'VIP Entrance', code: 'GATE-VIP', gate_type: 'vip', zone_id: vipZone, is_active: 1, created_at: nowIso() }));
  }
  const mainZone = zones.find((z) => Number(z.is_restricted) === 0)?.id;
  const mainGate = gates.find((g) => g.gate_type === 'main')?.id;
  let vipCat = cats.find((c) => String(c.name).toLowerCase().includes('vip'))?.id;
  if (!vipCat) {
    vipCat = genId('cat');
    const id = vipCat;
    ops.push((b) => b.set(ref(C.categories, id), categoryDoc(eventId, {
      name: 'VIP Invitation', color: '#D97706', description: 'VIP ზონის და პრიორიტეტული შესვლის ბილეთი',
      total: Math.max(20, Math.round(Number(ev.total_capacity || 500) * 0.15)), price: 180, maxAdm: 2, reentry: true,
      gates: [mainGate, vipGate].filter(Boolean) as string[], zones: [mainZone, vipZone].filter(Boolean) as string[], templateId: templates[0]?.id ?? null,
    })));
  }
  if (!lists.some((l) => String(l.name).toLowerCase().includes('vip'))) {
    ops.push((b) => b.set(ref(C.guestLists, genId('gl')), { event_id: eventId, name: 'VIP Guest List', description: 'VIP სტუმრების სია', default_category_id: vipCat, created_at: nowIso() }));
  }
  ops.push(...presetTemplateOps({
    orgId: u.organizationId, eventId, eventName: ev.name, venueName: ev.venue_name, startAt: ev.start_at, hasVip: true, createdBy: u.id,
    skipNames: new Set(templates.map((t) => String(t.name))),
  }).ops);
  return ops;
}

/** Deletes the event and everything that belongs to it. */
export async function deleteEvent(eventId: string) {
  const u = await requirePerm('event:delete');
  await assertEventAccess(u, eventId);
  const collections = [C.passes, C.guests, C.guestLists, C.categories, C.templates, C.zones, C.gates, C.eventStaff, C.admissions, C.scanAttempts, C.zoneLogs, C.registrations, C.artifacts, C.batches];
  const ops: Array<(b: WriteBatch) => void> = [];
  for (const col of collections) {
    const rows = await byEvent(col, eventId);
    rows.forEach((r) => ops.push((b) => b.delete(ref(col, r.id))));
  }
  const inv = await getRow(C.invites, eventId);
  if (inv?.token) ops.push((b) => b.delete(ref(C.inviteLinks, String(inv.token))));
  if (inv) ops.push((b) => b.delete(ref(C.invites, eventId)));
  ops.push(auditOp({ orgId: u.organizationId, actorId: u.id, action: 'EVENT_DELETED', targetType: 'event', targetId: eventId }));
  await commitInChunks(ops);
  await deleteDoc(ref(C.events, eventId));
  invalidateStats(eventId);
  return { ok: true };
}

export async function createZone(eventId: string, body: Row) {
  const u = await requirePerm('access:manage');
  await assertEventAccess(u, eventId);
  if (!body.name || !body.code) throw new ApiError(400, 'VALIDATION', 'არასწორი ზონის მონაცემები');
  const id = genId('zone');
  const zone = {
    event_id: eventId, name: String(body.name), code: String(body.code).toUpperCase(), description: String(body.description || ''),
    capacity: Number(body.capacity || 0), is_restricted: body.isRestricted ? 1 : 0, created_at: nowIso(),
  };
  await commitInChunks([(b) => b.set(ref(C.zones, id), zone)]);
  return { zone: { id, ...zone } };
}

export async function createGate(eventId: string, body: Row) {
  const u = await requirePerm('access:manage');
  await assertEventAccess(u, eventId);
  if (!body.name || !body.code) throw new ApiError(400, 'VALIDATION', 'არასწორი გეითის მონაცემები');
  const id = genId('gate');
  const gate = {
    event_id: eventId, name: String(body.name), code: String(body.code).toUpperCase(), gate_type: String(body.gateType || 'main'),
    zone_id: body.zoneId ?? null, is_active: 1, created_at: nowIso(),
  };
  await commitInChunks([(b) => b.set(ref(C.gates, id), gate)]);
  return { gate: { id, ...gate } };
}
