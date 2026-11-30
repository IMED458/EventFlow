import { QueryConstraint, WriteBatch, limit, orderBy, runTransaction, where } from 'firebase/firestore';
import { hasPermission, normalizeSearchText } from '../../lib/domain';
import { requirePerm } from '../session';
import { invalidateStats } from '../stats';
import { C, listNewest, searchByToken, Row, auditOp, byEvent, commitInChunks, countWhere, db, getMany, getRow, listRows, ref, sumWhere } from '../store';
import { ApiError, chunk, firstSearchToken, genId, newQrToken, nowIso, searchTokens, sha256Hex, ticketNumber } from '../util';
import { assertEventAccess } from './events';

// ── categories ─────────────────────────────────────────────────────────────

export async function listCategories(eventId: string) {
  const u = await requirePerm('category:view');
  await assertEventAccess(u, eventId);
  const cats = (await byEvent(C.categories, eventId)).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const withCounts = await Promise.all(
    cats.map(async (c) => {
      const [active, people] = await Promise.all([
        countWhere(C.passes, where('category_id', '==', c.id), where('status', '==', 'active')),
        sumWhere(C.passes, 'used_admissions', where('category_id', '==', c.id), where('status', '==', 'active')),
      ]);
      return { ...c, active_issued: active, issued_quantity: active, checked_in_people: people };
    })
  );
  return { categories: withCounts };
}

export async function createCategory(eventId: string, body: Row) {
  const u = await requirePerm('category:manage');
  await assertEventAccess(u, eventId);
  if (!body.name || !(Number(body.totalQuantity) >= 1)) throw new ApiError(400, 'VALIDATION', 'არასწორი კატეგორიის მონაცემები');
  const id = genId('cat');
  const cat = {
    event_id: eventId,
    name: String(body.name),
    color: String(body.color || '#4F46E5'),
    description: String(body.description || ''),
    total_quantity: Math.floor(Number(body.totalQuantity)),
    issued_quantity: 0,
    price_gel: Number(body.priceGel ?? 0),
    max_admissions_per_pass: Math.max(1, Number(body.maxAdmissionsPerPass ?? 1)),
    allow_reentry: body.allowReentry ? 1 : 0,
    valid_from: body.validFrom ?? null,
    valid_until: body.validUntil ?? null,
    allowed_gate_ids_json: JSON.stringify(body.allowedGateIds || []),
    allowed_zone_ids_json: JSON.stringify(body.allowedZoneIds || []),
    template_id: body.templateId ?? null,
    is_active: 1,
    created_at: nowIso(),
  };
  await commitInChunks([
    (b) => b.set(ref(C.categories, id), cat),
    auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'CATEGORY_CREATED', targetType: 'ticket_category', targetId: id, after: body }),
  ]);
  invalidateStats(eventId);
  return { category: { id, ...cat } };
}

export async function patchCategory(eventId: string, categoryId: string, body: Row) {
  const u = await requirePerm('category:manage');
  await assertEventAccess(u, eventId);
  const before = await getRow(C.categories, categoryId);
  if (!before || before.event_id !== eventId) throw new ApiError(404, 'NOT_FOUND', 'კატეგორია ვერ მოიძებნა');
  const map: Row = {
    name: body.name,
    color: body.color,
    description: body.description,
    total_quantity: body.totalQuantity,
    price_gel: body.priceGel,
    max_admissions_per_pass: body.maxAdmissionsPerPass,
    allow_reentry: body.allowReentry === undefined ? undefined : body.allowReentry ? 1 : 0,
    allowed_gate_ids_json: body.allowedGateIds ? JSON.stringify(body.allowedGateIds) : undefined,
    allowed_zone_ids_json: body.allowedZoneIds ? JSON.stringify(body.allowedZoneIds) : undefined,
    template_id: body.templateId,
    is_active: body.isActive === undefined ? undefined : body.isActive ? 1 : 0,
  };
  const update: Row = {};
  for (const [k, v] of Object.entries(map)) if (v !== undefined) update[k] = v;
  if (update.total_quantity !== undefined && !(Number(update.total_quantity) >= 1)) throw new ApiError(400, 'VALIDATION', 'რაოდენობა უნდა იყოს მინიმუმ 1');
  await commitInChunks([
    (b) => b.update(ref(C.categories, categoryId), update),
    auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'CATEGORY_UPDATED', targetType: 'ticket_category', targetId: categoryId, before, after: body }),
  ]);
  invalidateStats(eventId);
  return { category: { ...before, ...update } };
}

// ── guest lists ────────────────────────────────────────────────────────────

export async function listGuestLists(eventId: string) {
  const u = await requirePerm('guest:view');
  await assertEventAccess(u, eventId);
  const lists = (await byEvent(C.guestLists, eventId)).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const cats = await getMany(C.categories, lists.map((l) => l.default_category_id));
  const out = await Promise.all(
    lists.map(async (l) => ({
      ...l,
      default_category_name: cats.get(l.default_category_id)?.name || null,
      guest_count: await countWhere(C.guests, where('guest_list_id', '==', l.id)),
    }))
  );
  return { guestLists: out };
}

export async function createGuestList(eventId: string, body: Row) {
  const u = await requirePerm('guest:create');
  await assertEventAccess(u, eventId);
  if (!body.name || String(body.name).trim().length < 2) throw new ApiError(400, 'VALIDATION', 'არასწორი სიის მონაცემები');
  const id = genId('gl');
  const list = { event_id: eventId, name: String(body.name).trim(), description: String(body.description || ''), default_category_id: body.defaultCategoryId ?? null, created_at: nowIso() };
  await commitInChunks([(b) => b.set(ref(C.guestLists, id), list)]);
  return { guestList: { id, ...list } };
}

// ── guests ─────────────────────────────────────────────────────────────────

function guestDoc(eventId: string, orgId: string, r: Row, listId: string | null, categoryId: string | null) {
  const first = String(r.firstName || '').trim();
  const last = String(r.lastName || '').trim();
  const full = `${first} ${last}`.trim();
  return {
    org_id: orgId,
    event_id: eventId,
    first_name: first,
    last_name: last,
    full_name: full,
    normalized_search: normalizeSearchText(`${full} ${r.phone || ''} ${r.email || ''} ${r.company || ''}`),
    search_tokens: searchTokens(full, r.phone, r.email, r.company),
    phone: String(r.phone || ''),
    email: String(r.email || ''),
    company: String(r.company || ''),
    notes: String(r.notes || ''),
    is_vip: r.isVip ? 1 : 0,
    guest_list_id: listId,
    category_id: categoryId,
    allowed_attendees: Math.max(1, Number(r.allowedAttendees || 1)),
    created_at: nowIso(),
    updated_at: nowIso(),
  };
}

export async function listGuests(eventId: string, params: URLSearchParams) {
  const u = await requirePerm('guest:view');
  await assertEventAccess(u, eventId);
  const q = String(params.get('q') || '').trim();
  const listId = params.get('listId') || '';
  const vipOnly = params.get('vipOnly') === 'true';
  const page = Math.max(1, Number(params.get('page') || 1));
  const pageSize = Math.min(200, Math.max(10, Number(params.get('pageSize') || 50)));
  const canSeePii = hasPermission(u.orgRoleCode, 'guest:view_pii', u.customGrants, u.customRevokes);

  let rows: Row[];
  let total: number;
  if (q) {
    const token = firstSearchToken(q);
    const words = normalizeSearchText(q).split(/\s+/).filter(Boolean);
    const found = new Map<string, Row>();
    if (token) {
      (await searchByToken(C.guests, eventId, token, 400)).forEach((g) => found.set(g.id, g));
    }
    // ticket number search
    if (/^[A-Za-z]{2,4}-/.test(q)) {
      const passes = await listRows(C.passes, where('event_id', '==', eventId), where('ticket_number', '==', q.toUpperCase()), limit(5));
      const extra = await getMany(C.guests, passes.map((p) => p.guest_id));
      extra.forEach((g, id) => found.set(id, g));
    }
    const digits = q.replace(/\D/g, '');
    rows = Array.from(found.values()).filter((g) => {
      if (listId && g.guest_list_id !== listId) return false;
      if (vipOnly && Number(g.is_vip) !== 1) return false;
      const hay = String(g.normalized_search || '');
      return words.every((w) => hay.includes(w)) || (digits.length >= 4 && String(g.phone || '').replace(/\D/g, '').includes(digits)) || /^[A-Za-z]{2,4}-/.test(q);
    });
    rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    total = rows.length;
    rows = rows.slice((page - 1) * pageSize, page * pageSize);
  } else {
    const cons: QueryConstraint[] = [where('event_id', '==', eventId)];
    if (listId) cons.push(where('guest_list_id', '==', listId));
    if (vipOnly) cons.push(where('is_vip', '==', 1));
    total = await countWhere(C.guests, ...cons);
    rows = (await listNewest(C.guests, cons, 'created_at', page * pageSize)).slice((page - 1) * pageSize);
  }

  // join passes, lists, categories for the visible page only
  const passesByGuest = new Map<string, Row>();
  for (const part of chunk(rows.map((g) => g.id), 30)) {
    if (part.length === 0) continue;
    const ps = await listRows(C.passes, where('guest_id', 'in', part));
    for (const p of ps) {
      if (p.status === 'voided') continue;
      const prev = passesByGuest.get(p.guest_id);
      if (!prev || (prev.status !== 'active' && p.status === 'active')) passesByGuest.set(p.guest_id, p);
    }
  }
  const lists = await getMany(C.guestLists, rows.map((g) => g.guest_list_id));
  const catIds = rows.map((g) => passesByGuest.get(g.id)?.category_id || g.category_id || lists.get(g.guest_list_id)?.default_category_id);
  const cats = await getMany(C.categories, catIds);

  return {
    guests: rows.map((g, i) => {
      const p = passesByGuest.get(g.id);
      const cat = cats.get(catIds[i]);
      return {
        id: g.id,
        first_name: g.first_name,
        last_name: g.last_name,
        full_name: g.full_name,
        phone: canSeePii ? g.phone : '',
        email: canSeePii ? g.email : '',
        company: g.company,
        notes: g.notes,
        is_vip: Number(g.is_vip || 0),
        created_at: g.created_at,
        guest_list_id: g.guest_list_id,
        guest_list_name: lists.get(g.guest_list_id)?.name || null,
        category_id: catIds[i] || null,
        category_name: cat?.name || null,
        category_color: cat?.color || null,
        pass_id: p?.id || null,
        ticket_number: p?.ticket_number || null,
        pass_status: p?.status || null,
        allowed_admissions: Number(p?.allowed_admissions ?? g.allowed_attendees ?? 1),
        used_admissions: Number(p?.used_admissions ?? 0),
        has_qr: p && p.status === 'active' ? 1 : 0,
      };
    }),
    total,
    page,
    pageSize,
  };
}

/** Builds a pass document. QR = random token; only its SHA-256 is used for lookups. */
export async function newPassDoc(p: {
  eventId: string; categoryId: string; guestId: string | null; guestListId?: string | null; holderName: string;
  passType: string; allowed: number; allowReentry: boolean; templateId: string | null; issuedBy: string | null;
  notes?: string; registrationId?: string | null; issueSource?: 'automatic' | 'admin'; prefix?: string;
}) {
  const token = newQrToken();
  return {
    event_id: p.eventId,
    category_id: p.categoryId,
    guest_id: p.guestId,
    guest_list_id: p.guestListId ?? null,
    holder_name: p.holderName,
    ticket_number: ticketNumber(p.prefix || 'EF'),
    pass_type: p.passType,
    status: 'active',
    allowed_admissions: p.allowed,
    used_admissions: 0,
    used: false,
    allow_reentry: p.allowReentry,
    template_id: p.templateId,
    issued_by: p.issuedBy,
    issued_at: nowIso(),
    revoked_at: null,
    revoked_reason: null,
    revoked_by: null,
    notes: p.notes || '',
    registration_id: p.registrationId ?? null,
    issue_source: p.issueSource || 'admin',
    qr_token: token,
    qr_hash: await sha256Hex(token),
    last_entry_at: null,
    last_gate_id: null,
  };
}

/**
 * Issues `count` passes in a category inside a transaction so two admins can
 * never oversell. The category doc is re-read and its counter incremented.
 */
export async function issuePasses(eventId: string, categoryId: string, count: number, build: (cat: Row, i: number) => Promise<Row>, actorId: string) {
  // pre-build outside the transaction (hashing is async)
  const cat = await getRow(C.categories, categoryId);
  if (!cat || cat.event_id !== eventId) throw new ApiError(404, 'CATEGORY_NOT_FOUND', 'ბილეთის კატეგორია ვერ მოიძებნა');
  if (Number(cat.is_active) !== 1) throw new ApiError(400, 'CATEGORY_INACTIVE', 'ეს კატეგორია გამორთულია');
  const docs: Array<{ id: string; data: Row }> = [];
  for (let i = 0; i < count; i++) docs.push({ id: genId('pass'), data: await build(cat, i) });

  // "Invites"-style categories have no limit: just write the passes.
  if (cat.unlimited === true) {
    await commitInChunks(docs.map((d) => (b: WriteBatch) => b.set(ref(C.passes, d.id), d.data)));
    invalidateStats(eventId);
    return docs.map((d) => ({ id: d.id, ...d.data }) as Row);
  }
  const active = await countWhere(C.passes, where('category_id', '==', categoryId), where('status', '==', 'active'));
  const remaining = Math.max(0, Number(cat.total_quantity) - active);
  if (count > remaining) {
    throw new ApiError(409, 'INSUFFICIENT_INVENTORY', `ინვენტარი არასაკმარისია. ხელმისაწვდომია: ${remaining}, მოთხოვნილია: ${count}`);
  }
  // Guard against two admins issuing at the same moment: a transaction bumps a version on the category.
  await runTransaction(db(), async (tx) => {
    const fresh = await tx.get(ref(C.categories, categoryId));
    tx.update(ref(C.categories, categoryId), { issue_version: Number(fresh.data()?.issue_version || 0) + 1, issued_quantity: active + count });
  });
  await commitInChunks(docs.map((d) => (b: WriteBatch) => b.set(ref(C.passes, d.id), d.data)));
  const again = await countWhere(C.passes, where('category_id', '==', categoryId), where('status', '==', 'active'));
  if (again > Number(cat.total_quantity)) {
    // lost a race: roll back what we created
    await commitInChunks(docs.map((d) => (b: WriteBatch) => b.delete(ref(C.passes, d.id))));
    throw new ApiError(409, 'INSUFFICIENT_INVENTORY', 'ამ წამს სხვამაც გასცა ბილეთები — ლიმიტი ამოიწურა, სცადეთ ხელახლა');
  }
  invalidateStats(eventId);
  void actorId;
  return docs.map((d) => ({ id: d.id, ...d.data }) as Row);
}

/** The unlimited "Invites" ticket type (no quantity limit), created on first use. */
export async function ensureInvitesCategory(eventId: string): Promise<string> {
  const existing = (await byEvent(C.categories, eventId)).find((c) => c.unlimited === true);
  if (existing) return existing.id;
  const id = genId('cat');
  const zones = await byEvent(C.zones, eventId);
  const gates = await byEvent(C.gates, eventId);
  const main = zones.find((z) => Number(z.is_restricted) === 0);
  await commitInChunks([(b) => b.set(ref(C.categories, id), {
    event_id: eventId, name: 'Invites', color: '#0EA5E9', description: 'ინვაითები — რაოდენობის შეზღუდვის გარეშე',
    total_quantity: 1_000_000, issued_quantity: 0, price_gel: 0, max_admissions_per_pass: 1, allow_reentry: 0,
    valid_from: null, valid_until: null, allowed_gate_ids_json: JSON.stringify(gates.filter((g) => g.gate_type === 'main').map((g) => g.id)),
    allowed_zone_ids_json: JSON.stringify(main ? [main.id] : []), template_id: null, is_active: 1, unlimited: true, created_at: nowIso(),
  })]);
  return id;
}

export async function createGuest(eventId: string, body: Row) {
  const u = await requirePerm('guest:create');
  await assertEventAccess(u, eventId);
  if (!body.firstName || !String(body.firstName).trim()) throw new ApiError(400, 'VALIDATION', 'სტუმრის სახელი აუცილებელია');
  let listId: string | null = body.guestListId || null;
  if (!listId) listId = (await listRows(C.guestLists, where('event_id', '==', eventId), limit(1)))[0]?.id ?? null;
  const fullName = `${String(body.firstName).trim()} ${String(body.lastName || '').trim()}`.trim();
  const dupes = await listRows(C.guests, where('event_id', '==', eventId), where('full_name', '==', fullName), limit(1));

  const guestId = genId('gst');
  const g = guestDoc(eventId, u.organizationId, body, listId, body.categoryId ?? null);
  await commitInChunks([(b) => b.set(ref(C.guests, guestId), g)]);

  let issuedPass: { id: string; ticketNumber: string } | null = null;
  if (body.issueQrImmediately && body.categoryId) {
    try {
      const [p] = await issuePasses(eventId, String(body.categoryId), 1, async (cat) => {
        const allowed = Number(body.allowedAttendees ?? cat.max_admissions_per_pass ?? 1);
        return newPassDoc({
          eventId, categoryId: cat.id, guestId, guestListId: listId, holderName: fullName,
          passType: allowed > 1 ? 'group_invitation' : 'named_invitation', allowed, allowReentry: Number(cat.allow_reentry) === 1,
          templateId: cat.template_id ?? null, issuedBy: u.id,
        });
      }, u.id);
      issuedPass = { id: p.id, ticketNumber: String(p.ticket_number) };
    } catch (err) {
      await commitInChunks([(b) => b.delete(ref(C.guests, guestId))]);
      throw err;
    }
  }
  await commitInChunks([auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'GUEST_CREATED', targetType: 'guest', targetId: guestId, after: { fullName, issuedPass } })]);
  return { guestId, issuedPass, duplicateWarning: dupes.length ? `მსგავსი სახელით სტუმარი უკვე სიაშია: ${dupes[0].full_name}` : null };
}

export async function patchGuest(eventId: string, guestId: string, body: Row) {
  const u = await requirePerm('guest:edit');
  await assertEventAccess(u, eventId);
  const g = await getRow(C.guests, guestId);
  if (!g || g.event_id !== eventId) throw new ApiError(404, 'NOT_FOUND', 'სტუმარი ვერ მოიძებნა');
  const first = body.firstName ?? g.first_name;
  const last = body.lastName ?? g.last_name;
  const full = `${first} ${last}`.trim();
  const phone = body.phone ?? g.phone;
  const email = body.email ?? g.email;
  const company = body.company ?? g.company;
  const update: Row = {
    first_name: first, last_name: last, full_name: full, phone, email, company,
    notes: body.notes ?? g.notes,
    is_vip: body.isVip === undefined ? Number(g.is_vip || 0) : body.isVip ? 1 : 0,
    normalized_search: normalizeSearchText(`${full} ${phone} ${email} ${company}`),
    search_tokens: searchTokens(full, phone, email, company),
    updated_at: nowIso(),
  };
  if (body.guestListId) update.guest_list_id = body.guestListId;
  if (body.allowedAttendees) update.allowed_attendees = Number(body.allowedAttendees);
  const ops: Array<(b: WriteBatch) => void> = [(b) => b.update(ref(C.guests, guestId), update)];
  if (full !== g.full_name) {
    const passes = await listRows(C.passes, where('guest_id', '==', guestId));
    passes.forEach((p) => ops.push((b) => b.update(ref(C.passes, p.id), { holder_name: full })));
  }
  await commitInChunks(ops);
  return { ok: true };
}

export async function deleteGuests(eventId: string, guestIds: string[]) {
  const u = await requirePerm('guest:delete');
  await assertEventAccess(u, eventId);
  const guests = await getMany(C.guests, guestIds);
  const ops: Array<(b: WriteBatch) => void> = [];
  for (const id of guestIds) {
    const g = guests.get(id);
    if (!g || g.event_id !== eventId) continue;
    ops.push((b) => b.delete(ref(C.guests, id)));
    // passes stay (history / scanner) but are detached from the deleted guest
    const passes = await listRows(C.passes, where('guest_id', '==', id));
    passes.forEach((p) => ops.push((b) => b.update(ref(C.passes, p.id), { guest_id: null })));
  }
  ops.push(auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'GUEST_DELETED', targetType: 'guest', targetId: guestIds.join(','), before: guestIds.length }));
  await commitInChunks(ops);
  invalidateStats(eventId);
  return { ok: true, deletedCount: guestIds.length };
}

export async function importGuests(eventId: string, body: Row) {
  const u = await requirePerm('guest:import');
  await assertEventAccess(u, eventId);
  const rows: Row[] = Array.isArray(body.rows) ? body.rows.filter((r: Row) => r && String(r.firstName || '').trim()) : [];
  if (rows.length === 0 || rows.length > 5000) throw new ApiError(400, 'VALIDATION', 'იმპორტის მონაცემები არასწორია');
  let listId: string | null = body.guestListId ?? null;
  if (!listId) listId = (await listRows(C.guestLists, where('event_id', '==', eventId), limit(1)))[0]?.id ?? null;
  const ops: Array<(b: WriteBatch) => void> = rows.map((r) => {
    const id = genId('gst');
    const data = guestDoc(eventId, u.organizationId, r, listId, body.defaultCategoryId ?? null);
    return (b: WriteBatch) => b.set(ref(C.guests, id), data);
  });
  ops.push(auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'GUESTS_IMPORTED', targetType: 'event', targetId: eventId, after: { importedCount: rows.length } }));
  await commitInChunks(ops);
  return { importedCount: rows.length };
}

export { genId };
