import QRCode from 'qrcode';
import { WriteBatch, increment, limit, orderBy, where } from '../fs';
import { requirePerm } from '../session';
import { invalidateStats } from '../stats';
import { C, Row, auditOp, byEvent, commitInChunks, countWhere, getMany, getRow, listNewest, listRows, ref } from '../store';
import { ApiError, genId, newQrToken, nowIso, searchTokens, sha256Hex } from '../util';
import { assertEventAccess, presetTemplateOps } from './events';
import { ensureInvitesCategory, issuePasses, newPassDoc } from './guests';

export const qrDataUrl = (token: string, width = 512) =>
  QRCode.toDataURL(token, { errorCorrectionLevel: 'H', margin: 2, width, color: { dark: '#000000', light: '#FFFFFF' } });

// "download all" first asks for the ids, then for the QR images of the same
// tickets: keep the rows read the first time so they are not read twice.
const recentRows = new Map<string, { row: Row; at: number }>();
function remember(rows: Row[]) {
  const now = Date.now();
  if (recentRows.size > 20_000) recentRows.clear();
  rows.forEach((row) => recentRows.set(row.id, { row, at: now }));
}

/** Shape the old SQL joins returned (`p.*` + names) so rendering code keeps working. */
async function decoratePasses(rows: Row[]) {
  const [cats, guests, templates, events, batches] = await Promise.all([
    getMany(C.categories, rows.map((p) => p.category_id)),
    getMany(C.guests, rows.map((p) => p.guest_id)),
    getMany(C.templates, rows.map((p) => p.template_id)),
    getMany(C.events, rows.map((p) => p.event_id)),
    getMany(C.batches, rows.map((p) => p.batch_id)),
  ]);
  return rows.map((p) => {
    const ev = events.get(p.event_id);
    const { qr_token: _t, qr_hash: _h, ...rest } = p;
    // a whole-batch download is recorded once on the batch, not on every ticket
    const batch = batches.get(p.batch_id);
    const batchDl = batch?.downloaded_at && (!p.downloaded_at || String(batch.downloaded_at) > String(p.downloaded_at));
    return {
      ...rest,
      ...(batchDl ? { downloaded_at: batch!.downloaded_at, download_count: Number(p.download_count || 0) + Number(batch!.download_count || 1) } : {}),
      allow_reentry: p.allow_reentry ? 1 : 0,
      category_name: cats.get(p.category_id)?.name || '',
      category_color: cats.get(p.category_id)?.color || '#4F46E5',
      guest_name: guests.get(p.guest_id)?.full_name || p.holder_name || null,
      guest_company: guests.get(p.guest_id)?.company || null,
      template_name: templates.get(p.template_id)?.name || null,
      event_name: ev?.name || '',
      start_at: ev?.start_at || '',
      venue_name: ev?.venue_name || '',
      has_qr: p.status === 'active' ? 1 : 0,
    };
  });
}

/** Sent = downloaded or shared (a whole-batch download counts for every ticket of the batch). */
type SentFilter = 'unsent' | 'downloaded' | 'shared' | '';
async function applySentFilter(rows: Row[], filter: SentFilter): Promise<Row[]> {
  if (!filter) return rows;
  const batches = await getMany(C.batches, rows.map((r) => r.batch_id));
  const downloaded = (r: Row) => Boolean(r.downloaded_at || batches.get(r.batch_id)?.downloaded_at);
  const shared = (r: Row) => Boolean(r.shared_at);
  if (filter === 'downloaded') return rows.filter(downloaded);
  if (filter === 'shared') return rows.filter(shared);
  return rows.filter((r) => !downloaded(r) && !shared(r));
}
const sentFilter = (params?: URLSearchParams): SentFilter => {
  const f = String(params?.get('filter') || '');
  return f === 'unsent' || f === 'downloaded' || f === 'shared' ? f : '';
};

export async function listPasses(eventId: string, params?: URLSearchParams) {
  const u = await requirePerm('pass:view');
  await assertEventAccess(u, eventId);
  // ?ids=active → every active pass id (for "download all"); no joins
  if (params?.get('ids') === 'active') {
    const cons = [where('status', '==', 'active')];
    if (params.get('categoryId')) cons.push(where('category_id', '==', String(params.get('categoryId'))));
    if (params.get('batchId')) cons.push(where('batch_id', '==', String(params.get('batchId'))));
    const rows = await applySentFilter(await byEvent(C.passes, eventId, ...cons), sentFilter(params));
    remember(rows);
    // a batch comes in its 1..N order, with each ticket's number
    if (params.get('batchId')) {
      rows.sort((a, b) => Number(a.batch_index || 0) - Number(b.batch_index || 0));
      return { ids: rows.map((r) => r.id), numbers: rows.map((r) => Number(r.batch_index || 0)) };
    }
    return { ids: rows.sort((a, b) => String(a.ticket_number).localeCompare(String(b.ticket_number))).map((r) => r.id) };
  }
  // filtered by downloaded / shared: read the batch (or event) once, filter, then page
  const filter = sentFilter(params);
  if (filter) {
    const batchId = params?.get('batchId') ? String(params.get('batchId')) : '';
    let rows = batchId
      ? (await listRows(C.passes, where('batch_id', '==', batchId))).filter((r) => r.event_id === eventId).sort((a, b) => Number(a.batch_index || 0) - Number(b.batch_index || 0))
      : (await byEvent(C.passes, eventId)).sort((a, b) => String(b.issued_at || '').localeCompare(String(a.issued_at || '')));
    rows = await applySentFilter(rows, filter);
    const total = rows.length;
    if (batchId) {
      const max = Math.min(1000, Math.max(20, Number(params?.get('limit') || 300)));
      const after = Number(params?.get('after') || 0);
      const page = rows.filter((r) => Number(r.batch_index || 0) > after).slice(0, max);
      const last = Number(page[page.length - 1]?.batch_index || 0);
      return { passes: await decoratePasses(page), total, hasMore: rows.some((r) => Number(r.batch_index || 0) > last) && page.length === max };
    }
    const max = Math.min(5000, Math.max(50, Number(params?.get('limit') || 100)));
    return { passes: await decoratePasses(rows.slice(0, max)), total };
  }
  // one batch: its tickets in their 1..N order, one page at a time (?after=<last number>)
  if (params?.get('batchId')) {
    const batchId = String(params.get('batchId'));
    const max = Math.min(1000, Math.max(20, Number(params.get('limit') || 300)));
    const after = Number(params.get('after') || 0);
    let rows: Row[];
    try {
      rows = await listRows(C.passes, where('batch_id', '==', batchId), where('batch_index', '>', after), orderBy('batch_index'), limit(max));
    } catch (err) {
      if ((err as { code?: string })?.code !== 'failed-precondition') throw err;
      // index still building: read the batch once and page it in the browser
      rows = (await listRows(C.passes, where('batch_id', '==', batchId)))
        .filter((r) => Number(r.batch_index || 0) > after)
        .sort((a, b) => Number(a.batch_index || 0) - Number(b.batch_index || 0))
        .slice(0, max);
    }
    rows = rows.filter((r) => r.event_id === eventId);
    const total = after ? null : await countWhere(C.passes, where('batch_id', '==', batchId));
    return { passes: await decoratePasses(rows), total, hasMore: rows.length === max };
  }
  // everything: newest first, a page at a time (an event can have many thousands)
  const max = Math.min(5000, Math.max(50, Number(params?.get('limit') || 100)));
  const [rows, total] = await Promise.all([listNewest(C.passes, [where('event_id', '==', eventId)], 'issued_at', max), countWhere(C.passes, where('event_id', '==', eventId))]);
  return { passes: await decoratePasses(rows), total };
}

/** Batches of an event with their real sizes. */
export async function listBatches(eventId: string, params?: URLSearchParams) {
  const u = await requirePerm('pass:view');
  await assertEventAccess(u, eventId);
  const docs = await byEvent(C.batches, eventId);
  // batches made before batch records existed: register them once (name + date from one of their tickets)
  const known = new Set(docs.map((d) => d.id));
  const missing = String(params?.get('ids') || '').split(',').filter((id) => id && !known.has(id)).slice(0, 30);
  for (const id of missing) {
    const sample = await listRows(C.passes, where('event_id', '==', eventId), where('batch_id', '==', id), limit(1));
    if (!sample[0]) continue;
    const doc = { event_id: eventId, name: String(sample[0].batch_name || id), category_id: sample[0].category_id, created_at: String(sample[0].issued_at || nowIso()), backfilled: true };
    await commitInChunks([(b) => b.set(ref(C.batches, id), doc)]);
    docs.push({ id, ...doc });
  }
  const batches = await Promise.all(
    docs.map(async (b) => ({
      id: b.id,
      name: String(b.name || b.id),
      created_at: String(b.created_at || ''),
      count: await countWhere(C.passes, where('event_id', '==', eventId), where('batch_id', '==', b.id)),
    }))
  );
  return { batches: batches.filter((b) => b.count > 0).sort((a, b) => b.created_at.localeCompare(a.created_at)) };
}

export async function issueBatch(eventId: string, body: Row) {
  const u = await requirePerm('pass:issue');
  await assertEventAccess(u, eventId);
  const qty = Math.floor(Number(body.quantity));
  if (body.categoryId === '__invites__') body.categoryId = await ensureInvitesCategory(eventId);
  if (!body.categoryId || !(qty >= 1 && qty <= 5000)) throw new ApiError(400, 'VALIDATION', 'რაოდენობა 1-დან 5000-მდე (ერთ პარტიაში)');
  const guestIds: string[] = Array.isArray(body.guestIds) ? body.guestIds : [];
  const guests = await getMany(C.guests, guestIds);
  // every batch is labelled, so its tickets can be found, shown and downloaded together later
  const batchId = genId('batch');
  const batchName = String(body.batchName || '').trim() || `პარტია ${new Date().toLocaleString('ka-GE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
  const created = await issuePasses(eventId, String(body.categoryId), qty, async (cat, i) => {
    const gid = guestIds[i] || null;
    const doc = await newPassDoc({
      eventId, categoryId: cat.id, guestId: gid, holderName: gid ? String(guests.get(gid)?.full_name || '') : '',
      passType: String(body.passType || 'unnamed_ticket'), allowed: Math.max(1, Number(body.allowedAdmissionsPerPass || 1)),
      allowReentry: Number(cat.allow_reentry) === 1, templateId: body.templateId !== undefined ? body.templateId : cat.template_id ?? null,
      issuedBy: u.id, notes: body.notes,
    });
    return { ...doc, batch_id: batchId, batch_name: batchName, batch_index: i + 1 };
  }, u.id);
  await commitInChunks([(b) => b.set(ref(C.batches, batchId), { event_id: eventId, name: batchName, count: created.length, category_id: String(body.categoryId), created_by: u.id, created_at: nowIso() })]);
  await commitInChunks([auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'PASS_BATCH_ISSUED', targetType: 'ticket_category', targetId: String(body.categoryId), after: { quantity: qty, passType: body.passType, batchId, batchName } })]);
  return { allocationId: batchId, batchId, batchName, issuedCount: created.length, passes: created.map((p) => ({ id: p.id, ticketNumber: p.ticket_number, guestId: p.guest_id })) };
}

/** 1..100 passes for one recipient (or unnamed), returned with QR images ready to render. */
export async function issueBundle(eventId: string, body: Row) {
  const u = await requirePerm('pass:issue');
  await assertEventAccess(u, eventId);
  const qty = Math.floor(Number(body.quantity));
  if (!body.categoryId || !(qty >= 1 && qty <= 500)) throw new ApiError(400, 'VALIDATION', 'არასწორი ბილეთების პარამეტრები');
  const name = String(body.recipientName || '').trim();
  const cat = await getRow(C.categories, String(body.categoryId));
  if (!cat || cat.event_id !== eventId) throw new ApiError(404, 'CATEGORY_NOT_FOUND', 'ბილეთის კატეგორია ვერ მოიძებნა');

  let guestId: string | null = null;
  let guestRecord: Row | null = null;
  if (name) {
    const parts = name.split(/\s+/);
    const isVip = body.isVip ?? String(cat.name).toLowerCase().includes('vip');
    const lists = await byEvent(C.guestLists, eventId);
    let listId = body.guestListId || (isVip ? lists.find((l) => /vip/i.test(l.name)) : lists.find((l) => /main/i.test(l.name)))?.id || lists[0]?.id || null;
    const ops: Array<(b: WriteBatch) => void> = [];
    if (!listId) {
      listId = genId('gl');
      const lid = listId;
      ops.push((b) => b.set(ref(C.guestLists, lid), { event_id: eventId, name: 'Main Guest List', description: 'ძირითადი სია', default_category_id: cat.id, created_at: nowIso() }));
    }
    guestId = genId('gst');
    guestRecord = {
      org_id: u.organizationId, event_id: eventId, first_name: parts[0], last_name: parts.slice(1).join(' '), full_name: name,
      normalized_search: name.toLowerCase(), search_tokens: searchTokens(name, body.recipientPhone), phone: String(body.recipientPhone || ''),
      email: '', company: '', notes: String(body.notes || ''), is_vip: isVip ? 1 : 0, guest_list_id: listId, category_id: cat.id,
      allowed_attendees: qty, created_at: nowIso(), updated_at: nowIso(),
    };
    const gid = guestId;
    const rec = guestRecord;
    ops.push((b) => b.set(ref(C.guests, gid), rec));
    await commitInChunks(ops);
  }

  const group = body.issueMode === 'group';
  let created: Row[];
  try {
    created = await issuePasses(eventId, cat.id, group ? 1 : qty, async (c) =>
      newPassDoc({
        eventId, categoryId: c.id, guestId, holderName: name, passType: group ? 'group_invitation' : name ? 'named_invitation' : 'unnamed_ticket',
        allowed: group ? qty : 1, allowReentry: Number(c.allow_reentry) === 1,
        templateId: body.templateId !== undefined ? body.templateId : c.template_id ?? null, issuedBy: u.id, notes: body.notes,
      }), u.id);
  } catch (err) {
    if (guestId) await commitInChunks([(b) => b.delete(ref(C.guests, guestId!))]);
    throw err;
  }
  const decorated = await decoratePasses(created);
  const items = await Promise.all(
    decorated.map(async (p, i) => ({ pass: p, qrToken: created[i].qr_token, qrDataUrl: await qrDataUrl(String(created[i].qr_token), 440) }))
  );
  await commitInChunks([auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'PASS_BUNDLE_ISSUED', targetType: 'ticket_category', targetId: cat.id, after: { quantity: qty, name } })]);
  return { guest: guestRecord ? { id: guestId, ...guestRecord } : null, issuedCount: items.length, items };
}

async function loadPass(eventId: string, passId: string) {
  const p = await getRow(C.passes, passId);
  if (!p || p.event_id !== eventId) throw new ApiError(404, 'PASS_NOT_FOUND', 'ბილეთი ვერ მოიძებნა');
  return p;
}

export async function revokePass(eventId: string, passId: string, body: Row) {
  const u = await requirePerm('pass:revoke');
  await assertEventAccess(u, eventId);
  const p = await loadPass(eventId, passId);
  await commitInChunks([
    (b) => b.update(ref(C.passes, passId), { status: 'revoked', revoked_at: nowIso(), revoked_reason: String(body?.reason || 'გაუქმებულია'), revoked_by: u.id }),
    auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'PASS_REVOKED', targetType: 'pass', targetId: passId, before: { status: p.status }, after: { status: 'revoked' } }),
  ]);
  invalidateStats(eventId);
  return { ok: true };
}

/** Re-activates a pass with a NEW QR code — any old printout stops working. */
export async function reissuePass(eventId: string, passId: string) {
  const u = await requirePerm('pass:issue');
  await assertEventAccess(u, eventId);
  const p = await loadPass(eventId, passId);
  const token = newQrToken();
  const hash = await sha256Hex(token);
  await commitInChunks([
    (b) => b.update(ref(C.passes, passId), { status: 'active', revoked_at: null, revoked_reason: null, revoked_by: null, qr_token: token, qr_hash: hash }),
    auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'PASS_QR_REISSUED', targetType: 'pass', targetId: passId }),
  ]);
  invalidateStats(eventId);
  return { ok: true, ticketNumber: String(p.ticket_number) };
}

export async function assignGuest(eventId: string, passId: string, body: Row) {
  const u = await requirePerm('pass:issue');
  await assertEventAccess(u, eventId);
  await loadPass(eventId, passId);
  const g = await getRow(C.guests, String(body.guestId || ''));
  if (!g || g.event_id !== eventId) throw new ApiError(400, 'VALIDATION', 'მიუთითეთ სტუმარი');
  await commitInChunks([
    (b) => b.update(ref(C.passes, passId), { guest_id: g.id, holder_name: g.full_name }),
    auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'PASS_ASSIGNED_TO_GUEST', targetType: 'pass', targetId: passId, after: { guestId: g.id } }),
  ]);
  return { ok: true };
}

export async function passQr(eventId: string, passId: string) {
  const u = await requirePerm('pass:issue');
  await assertEventAccess(u, eventId);
  const p = await loadPass(eventId, passId);
  if (p.status !== 'active' || !p.qr_token) throw new ApiError(404, 'NO_QR', 'აქტიური QR კოდი ვერ მოიძებნა');
  const [decorated] = await decoratePasses([p]);
  return { pass: decorated, qrToken: p.qr_token, qrDataUrl: await qrDataUrl(String(p.qr_token)) };
}

export async function bulkQr(eventId: string, body: Row) {
  const u = await requirePerm('pass:issue');
  await assertEventAccess(u, eventId);
  const ids: string[] = Array.isArray(body.passIds) ? body.passIds.slice(0, 500) : [];
  if (ids.length === 0) throw new ApiError(400, 'VALIDATION', 'აირჩიეთ ბილეთები');
  const fresh = Date.now() - 10 * 60_000;
  const cached = new Map<string, Row>();
  ids.forEach((id) => {
    const hit = recentRows.get(id);
    if (hit && hit.at > fresh) cached.set(id, hit.row);
  });
  const map = await getMany(C.passes, ids.filter((id) => !cached.has(id)));
  cached.forEach((row, id) => map.set(id, row));
  const rows = ids.map((id) => map.get(id)).filter((p): p is Row => Boolean(p && p.event_id === eventId && p.status === 'active' && p.qr_token));
  const decorated = await decoratePasses(rows);
  const items = await Promise.all(decorated.map(async (p, i) => ({ pass: p, qrDataUrl: await qrDataUrl(String(rows[i].qr_token), 420) })));
  return { items };
}

// ── designs ───────────────────────────────────────────────────────────────

function elementsFromBody(elements: Row[] = []) {
  return elements.map((el, idx) => ({
    id: genId('el'),
    element_type: el.elementType,
    placeholder_key: el.placeholderKey || '',
    text_content: el.textContent || '',
    x: Number(el.x),
    y: Number(el.y),
    width: Number(el.width),
    height: Number(el.height),
    font_family: el.fontFamily || 'Plus Jakarta Sans',
    font_size: Number(el.fontSize || 28),
    font_weight: String(el.fontWeight || '600'),
    color: el.color || '#FFFFFF',
    align: el.align || 'center',
    z_index: el.zIndex ?? idx + 1,
  }));
}

/** Firestore documents are capped at 1 MiB; uploaded artwork is compressed before it gets here. */
function assertTemplateSize(data: Row) {
  const size = JSON.stringify(data).length;
  if (size > 1_000_000) {
    throw new ApiError(413, 'TOO_LARGE', 'სურათი ძალიან დიდია. ატვირთეთ უფრო მცირე ზომის ფაილი (რეკომენდებულია 2000px-მდე).');
  }
}

const sortTemplates = (rows: Row[]) => rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));

export async function listTemplates(eventId: string) {
  const u = await requirePerm('template:view');
  await assertEventAccess(u, eventId);
  return { templates: sortTemplates(await byEvent(C.templates, eventId)) };
}

export async function createTemplate(eventId: string, body: Row) {
  const u = await requirePerm('template:manage');
  await assertEventAccess(u, eventId);
  if (!body.name) throw new ApiError(400, 'VALIDATION', 'შაბლონის მონაცემები არასწორია');
  const id = genId('tpl');
  const data = {
    org_id: u.organizationId,
    event_id: eventId,
    name: String(body.name),
    orientation: body.orientation || 'portrait',
    width: Number(body.width || 900),
    height: Number(body.height || 1200),
    background_url: String(body.backgroundUrl || ''),
    background_color: String(body.backgroundColor || '#111827'),
    created_by: u.id,
    created_at: nowIso(),
    updated_at: nowIso(),
    elements: elementsFromBody(body.elements),
  };
  assertTemplateSize(data);
  await commitInChunks([(b) => b.set(ref(C.templates, id), data)]);
  return { template: { id, ...data } };
}

export async function patchTemplate(eventId: string, templateId: string, body: Row) {
  const u = await requirePerm('template:manage');
  await assertEventAccess(u, eventId);
  const t = await getRow(C.templates, templateId);
  if (!t) throw new ApiError(404, 'NOT_FOUND', 'შაბლონი ვერ მოიძებნა');
  const update: Row = { updated_at: nowIso() };
  if (body.name !== undefined) update.name = body.name;
  if (body.orientation !== undefined) update.orientation = body.orientation;
  if (body.width !== undefined) update.width = Number(body.width);
  if (body.height !== undefined) update.height = Number(body.height);
  if (body.backgroundUrl !== undefined) update.background_url = body.backgroundUrl;
  if (body.backgroundColor !== undefined) update.background_color = body.backgroundColor;
  if (body.elements) update.elements = elementsFromBody(body.elements);
  assertTemplateSize({ ...t, ...update });
  await commitInChunks([(b) => b.update(ref(C.templates, templateId), update)]);
  return { template: { ...t, ...update } };
}

export async function duplicateTemplate(eventId: string, templateId: string) {
  const u = await requirePerm('template:manage');
  await assertEventAccess(u, eventId);
  const t = await getRow(C.templates, templateId);
  if (!t) throw new ApiError(404, 'NOT_FOUND', 'შაბლონი ვერ მოიძებნა');
  const id = genId('tpl');
  const { id: _old, ...rest } = t;
  await commitInChunks([(b) => b.set(ref(C.templates, id), { ...rest, event_id: eventId, name: `${t.name} (ასლი)`, created_by: u.id, created_at: nowIso(), updated_at: nowIso() })]);
  return { templateId: id };
}

export async function restoreDefaultTemplates(eventId: string) {
  const u = await requirePerm('template:manage');
  const ev = await assertEventAccess(u, eventId);
  const existing = await byEvent(C.templates, eventId);
  const { ops } = presetTemplateOps({
    orgId: u.organizationId, eventId, eventName: ev.name, venueName: ev.venue_name, startAt: ev.start_at, hasVip: Number(ev.has_vip) !== 0,
    createdBy: u.id, skipNames: new Set(existing.map((t) => String(t.name))),
  });
  await commitInChunks(ops);
  return { templates: sortTemplates(await byEvent(C.templates, eventId)) };
}

export async function recordArtifacts(eventId: string, body: Row) {
  const u = await requirePerm('pass:issue');
  await assertEventAccess(u, eventId);
  const ids: string[] = Array.isArray(body.passIds) ? body.passIds : [];
  await commitInChunks(ids.map((pid) => (b: WriteBatch) => b.set(ref(C.artifacts, genId('art')), {
    event_id: eventId, pass_id: pid, template_id: body.templateId ?? null, format: body.format, generated_by: u.id, created_at: nowIso(),
  })));
  return { ok: true, count: ids.length };
}

export { listRows, where };


/**
 * Deletes every ticket / invitation of an event (optionally one ticket type),
 * together with their entry records, so counters and reports start from zero.
 * Link registrations are removed too and the invitation counter is reset.
 */
export async function deleteAllPasses(eventId: string, body: Row) {
  const u = await requirePerm('pass:revoke');
  await assertEventAccess(u, eventId);
  const categoryId = body?.categoryId ? String(body.categoryId) : null;
  const passes = categoryId ? await byEvent(C.passes, eventId, where('category_id', '==', categoryId)) : await byEvent(C.passes, eventId);
  const passIds = new Set(passes.map((p) => p.id));
  const ops: Array<(b: WriteBatch) => void> = passes.map((p) => (b: WriteBatch) => b.delete(ref(C.passes, p.id)));
  let admissions = 0;
  for (const col of [C.admissions, C.scanAttempts, C.zoneLogs, C.artifacts]) {
    const rows = await byEvent(col, eventId);
    rows.filter((r) => !categoryId || passIds.has(r.pass_id)).forEach((r) => {
      if (col === C.admissions) admissions++;
      ops.push((b) => b.delete(ref(col, r.id)));
    });
  }
  if (!categoryId) (await byEvent(C.batches, eventId)).forEach((b) => ops.push((bt) => bt.delete(ref(C.batches, b.id))));
  const inv = await getRow(C.invites, eventId);
  if (!categoryId || categoryId === inv?.category_id) {
    const regs = await byEvent(C.registrations, eventId);
    regs.forEach((r) => ops.push((b) => b.delete(ref(C.registrations, r.id))));
    if (inv) ops.push((b) => b.update(ref(C.invites, eventId), { allocated: 0, last_reg: null }));
  }
  ops.push(auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'PASSES_DELETED_ALL', targetType: 'event', targetId: eventId, after: { passes: passes.length, admissions, categoryId } }));
  await commitInChunks(ops);
  invalidateStats(eventId);
  return { deleted: passes.length, admissions };
}


/** Remembers that tickets were downloaded or shared (shown as badges in the ticket list). */
export async function markPasses(eventId: string, body: Row) {
  const u = await requirePerm('pass:issue');
  await assertEventAccess(u, eventId);
  const ids: string[] = Array.isArray(body.passIds) ? body.passIds.slice(0, 5000) : [];
  const batchIds: string[] = Array.isArray(body.batchIds) ? body.batchIds.slice(0, 200) : [];
  const action = body.action === 'share' ? 'share' : 'download';
  const via = String(body.via || '').slice(0, 30) || null;
  const now = nowIso();
  const data: Row =
    action === 'share'
      ? { shared_at: now, shared_via: via, shared_by: u.id, share_count: increment(1) }
      : { downloaded_at: now, downloaded_by: u.id, download_count: increment(1) };
  // whole batches: one write on the batch instead of one per ticket
  const batchOps = action === 'download'
    ? batchIds.map((id) => (b: WriteBatch) => b.set(ref(C.batches, id), { downloaded_at: now, downloaded_by: u.id, download_count: increment(1) }, { merge: true }))
    : [];
  await commitInChunks([...batchOps, ...ids.map((id) => (b: WriteBatch) => b.update(ref(C.passes, id), data))]);
  return { ok: true, count: ids.length, batches: batchOps.length, at: now };
}
