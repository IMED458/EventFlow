import { Timestamp, WriteBatch, getDoc, limit, orderBy, runTransaction, where } from '../fs';
import { maskPhone, normalizePhone } from '../../lib/phone';
import { requirePerm } from '../session';
import { invalidateStats } from '../stats';
import { C, listNewest, searchByToken, Row, auditOp, byEvent, commitInChunks, countWhere, db, getMany, getRow, listRows, ref } from '../store';
import { ApiError, genId, newQrToken, nowIso, searchTokens, sha256Hex, ticketNumber } from '../util';
import { assertEventAccess, publicEventInfo } from './events';
import { qrDataUrl } from './passes';

// ---------------------------------------------------------------------------
// Public invitation link.
// /invites/{eventId}       public settings + atomic `allocated` counter
// /inviteLinks/{token}     token → eventId (replaceable)
// /registrations/{sha256(eventId|phone)}   one per phone per event
// Passes created from the link are ordinary passes, so the one scanner,
// designs, revocation and reports all work with them.
// Capacity = Active + Used invitations; revoking frees a seat.
// firestore.rules enforce all of this for unauthenticated guests too.
// ---------------------------------------------------------------------------

export type Availability = 'open' | 'paused' | 'closed' | 'full' | 'not_started' | 'ended' | 'disabled';

export const regKey = (eventId: string, phone: string) => sha256Hex(`${eventId}|${phone}`);

const toDate = (v: unknown): Date | null => (v instanceof Timestamp ? v.toDate() : v ? new Date(String(v)) : null);
const toIso = (v: unknown) => toDate(v)?.toISOString() ?? null;

export function availability(inv: Row | null, now = new Date()): Availability {
  // shared links work while sharing is on, even if the main link itself was deleted
  if (!inv || inv.enabled !== true) return 'disabled';
  if (inv.status === 'closed') return 'closed';
  if (inv.status === 'paused') return 'paused';
  const start = toDate(inv.reg_start);
  const end = toDate(inv.reg_deadline);
  if (start && start > now) return 'not_started';
  if (end && end < now) return 'ended';
  // limit 0 = no limit
  if (Number(inv.limit || 0) > 0 && Number(inv.allocated || 0) >= Number(inv.limit || 0)) return 'full';
  return 'open';
}

function randomLinkToken() {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  let s = '';
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// ── guest side (no login) ──────────────────────────────────────────────────

/**
 * A token is either the event's main shared link (invites.token), an extra
 * shared link, or a personal link (fixed number of tickets, one recipient).
 */
async function resolveLink(token: string): Promise<{ inv: Row; link: Row; personal: boolean }> {
  if (!token || token.length > 64) throw new ApiError(404, 'LINK_NOT_FOUND', 'Invitation link not found');
  const link = await getRow(C.inviteLinks, token);
  const inv = link ? await getRow(C.invites, String(link.event_id)) : null;
  if (!link || !inv || link.status === 'cancelled') throw new ApiError(404, 'LINK_NOT_FOUND', 'Invitation link not found');
  const personal = link.kind === 'personal';
  if (!personal) {
    if (inv.enabled !== true) throw new ApiError(404, 'LINK_NOT_FOUND', 'Invitation link not found');
    if (link.kind !== 'common' && inv.token !== token) throw new ApiError(404, 'LINK_NOT_FOUND', 'Invitation link not found');
  }
  return { inv, link, personal };
}
async function inviteByToken(token: string) {
  return (await resolveLink(token)).inv;
}

export async function publicEvent(token: string) {
  const { inv, link, personal } = await resolveLink(token);
  const e = inv.event || {};
  if (personal) {
    return {
      event: {
        name: e.name, description: e.description, coverImageUrl: e.cover_image_url, venueName: e.venue_name, location: e.location,
        startAt: e.start_at, endAt: e.end_at,
        availability: (link.registration_id ? 'closed' : 'open') as Availability,
        maxPerPhone: Number(link.quantity || 1),
        available: Number(link.quantity || 1),
        smsRequired: false, registrationDeadline: null, registrationStart: null,
        personal: true, fixedQuantity: Number(link.quantity || 1), claimed: Boolean(link.registration_id), label: link.label || '',
      },
    };
  }
  return {
    event: {
      name: e.name,
      description: e.description,
      coverImageUrl: e.cover_image_url,
      venueName: e.venue_name,
      location: e.location,
      startAt: e.start_at,
      endAt: e.end_at,
      availability: availability(inv),
      maxPerPhone: Number(inv.max_per_phone || 1),
      available: Number(inv.limit || 0) > 0 ? Math.max(0, Number(inv.limit || 0) - Number(inv.allocated || 0)) : null,
      smsRequired: false,
      registrationDeadline: toIso(inv.reg_deadline),
      registrationStart: toIso(inv.reg_start),
    },
  };
}

/**
 * Registers a guest (or finds their existing registration). Phone + name is
 * the identity. The same phone never gets new passes: it sees its old ones.
 */
export async function publicRegister(token: string, body: Row) {
  const resolved = await resolveLink(token);
  if (resolved.personal) return personalRegister(token, resolved.inv, resolved.link, body);
  const inv = resolved.inv;
  const eventId = String(inv.id);
  const lookup = body.lookup === true;
  const phone = normalizePhone(String(body.phone || ''));
  if (!phone) throw new ApiError(400, 'INVALID_PHONE', 'Invalid phone number');
  if (body.website) throw new ApiError(400, 'VALIDATION', 'Please fill in all fields correctly');
  const key = await regKey(eventId, phone);

  const existing = await getRow(C.registrations, key);
  if (existing) return { step: 'done', sessionToken: key, result: { registrationId: key, alreadyRegistered: existing.source !== 'admin' || Boolean(existing.verified), preassigned: existing.source === 'admin' && !existing.verified, created: 0 } };
  if (lookup) throw new ApiError(404, 'NOT_REGISTERED', 'No invitations are registered for this number.');

  const first = String(body.firstName || '').trim();
  const last = String(body.lastName || '').trim();
  const qty = Math.floor(Number(body.quantity));
  if (!first || !last || first.length > 80 || last.length > 80) throw new ApiError(400, 'VALIDATION', 'Please fill in all fields correctly');
  const maxPer = Math.max(1, Number(inv.max_per_phone || 1));
  if (!(qty >= 1 && qty <= maxPer)) throw new ApiError(400, 'INVALID_QUANTITY', `Choose between 1 and ${maxPer} invitations.`);

  // Prepare passes (hashing is async, transactions must not await other work).
  const holder = `${first} ${last}`;
  const passes: Array<{ id: string; data: Row }> = [];
  for (let i = 0; i < qty; i++) {
    const qr = newQrToken();
    passes.push({
      id: genId('pass'),
      data: {
        event_id: eventId, category_id: inv.category_id, guest_id: null, guest_list_id: null, holder_name: holder,
        ticket_number: ticketNumber('INV'), pass_type: 'named_invitation', status: 'active', allowed_admissions: 1,
        used_admissions: 0, used: false, allow_reentry: false, template_id: inv.template_id ?? null, issued_by: null,
        issued_at: nowIso(), revoked_at: null, revoked_reason: null, revoked_by: null, notes: '', registration_id: key,
        issue_source: 'automatic', qr_token: qr, qr_hash: await sha256Hex(qr), last_entry_at: null, last_gate_id: null,
      },
    });
  }

  // Many guests may hit the last seats at the same moment. A commit that loses
  // the race is rejected by the rules (the counter moved), so retry with jitter;
  // the rules guarantee the limit can never be exceeded.
  for (let attempt = 0; ; attempt++) {
  try {
    const outcome = await runTransaction(db(), async (tx) => {
      const regSnap = await tx.get(ref(C.registrations, key));
      if (regSnap.exists()) return { existed: true };
      const invSnap = await tx.get(ref(C.invites, eventId));
      const fresh = { id: eventId, ...invSnap.data() } as Row;
      const state = availability(fresh);
      if (state === 'full') throw new ApiError(409, 'CAPACITY_FULL', 'Registration is now closed. All available invitations have been claimed.', { available: 0 });
      if (state !== 'open') throw new ApiError(403, `REGISTRATION_${state.toUpperCase()}`, 'Registration is not open for new guests.');
      const available = Number(fresh.limit || 0) > 0 ? Number(fresh.limit) - Number(fresh.allocated || 0) : Infinity;
      if (qty > available) throw new ApiError(409, 'QUANTITY_UNAVAILABLE', `Only ${available} invitation(s) are still available.`, { available });
      tx.set(ref(C.registrations, key), {
        event_id: eventId, first_name: first, last_name: last, phone, status: 'active', source: 'public', link_token: token,
        requested: qty, pass_ids: passes.map((p) => p.id), created_at: nowIso(), updated_at: nowIso(), verified: false,
        search_tokens: searchTokens(holder),
      });
      tx.update(ref(C.invites, eventId), { allocated: Number(fresh.allocated || 0) + qty, last_reg: key });
      passes.forEach((p) => tx.set(ref(C.passes, p.id), p.data));
      return { existed: false };
    });
    if (outcome.existed) return { step: 'done', sessionToken: key, result: { registrationId: key, alreadyRegistered: true, preassigned: false, created: 0 } };
    break;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (attempt < 12) {
      await new Promise((r) => setTimeout(r, 80 + Math.random() * 220 * (attempt + 1)));
      continue;
    }
    // A rules rejection here means the counter moved under us (limit reached / closed): report it plainly.
    const again = await getRow(C.invites, eventId);
    const state = availability(again);
    if (state === 'full') throw new ApiError(409, 'CAPACITY_FULL', 'Registration is now closed. All available invitations have been claimed.', { available: 0 });
    const available = Number(again?.limit || 0) > 0 ? Math.max(0, Number(again?.limit || 0) - Number(again?.allocated || 0)) : Infinity;
    if (qty > available) throw new ApiError(409, 'QUANTITY_UNAVAILABLE', `Only ${available} invitation(s) are still available.`, { available });
    if (await getRow(C.registrations, key)) return { step: 'done', sessionToken: key, result: { registrationId: key, alreadyRegistered: true, preassigned: false, created: 0 } };
    throw new ApiError(503, 'TRY_AGAIN', 'Please try again.');
  }
  }
  return { step: 'done', sessionToken: key, result: { registrationId: key, alreadyRegistered: false, preassigned: false, created: qty } };
}

export function displayStatus(p: Row, eventEnd: string) {
  if (p.status === 'revoked' || p.status === 'voided') return 'revoked';
  if (Number(p.used_admissions) >= Number(p.allowed_admissions)) return 'used';
  if (eventEnd && new Date(eventEnd) < new Date()) return 'expired';
  return 'active';
}

/** `session` is the registration id itself (sha256 of event|phone) — only someone who knows the phone has it. */
export async function publicPasses(token: string, session: string) {
  const inv = await inviteByToken(token);
  const reg = session ? await getRow(C.registrations, session) : null;
  if (!reg || reg.event_id !== inv.id) throw new ApiError(401, 'SESSION_EXPIRED', 'Please enter your phone number again');
  let passMap = await getMany(C.passes, reg.pass_ids || []);
  if (reg.link_kind === 'personal' && passMap.size < (reg.pass_ids || []).length) {
    await writeMissingPasses(inv, reg, passMap);
    passMap = await getMany(C.passes, reg.pass_ids || []);
  }
  const rows = (reg.pass_ids || []).map((id: string) => passMap.get(id)).filter(Boolean) as Row[];
  rows.sort((a, b) => String(a.issued_at).localeCompare(String(b.issued_at)));
  const passes = await Promise.all(
    rows.map(async (p, i) => {
      const status = displayStatus(p, inv.event?.end_at);
      return {
        id: p.id, number: i + 1, ticketNumber: p.ticket_number, status, usedAt: p.last_entry_at || null, revokedAt: p.revoked_at || null,
        templateId: p.template_id || null, qrDataUrl: status === 'revoked' ? null : await qrDataUrl(String(p.qr_token)),
      };
    })
  );
  const tplIds = Array.from(new Set([inv.template_id, ...passes.map((p) => p.templateId)].filter(Boolean))) as string[];
  const templates = (await Promise.all(tplIds.map((id) => getRow(C.templates, id)))).filter(Boolean);
  return {
    guest: { firstName: reg.first_name, lastName: reg.last_name, phoneMasked: maskPhone(reg.phone), blocked: reg.status === 'blocked' },
    passes,
    templates,
    defaultTemplateId: inv.template_id ?? null,
  };
}

// ── admin side ─────────────────────────────────────────────────────────────

async function stats(eventId: string, inv: Row | null) {
  const regs = await countWhere(C.registrations, where('event_id', '==', eventId));
  const regPasses = where('event_id', '==', eventId);
  const [issuedActive, used, revoked] = inv?.category_id
    ? await Promise.all([
        countWhere(C.passes, regPasses, where('category_id', '==', inv.category_id), where('status', '==', 'active')),
        countWhere(C.passes, regPasses, where('category_id', '==', inv.category_id), where('status', '==', 'active'), where('used', '==', true)),
        countWhere(C.passes, regPasses, where('category_id', '==', inv.category_id), where('status', '==', 'revoked')),
      ])
    : [0, 0, 0];
  const total = Number(inv?.limit || 0);
  const allocated = Number(inv?.allocated || 0);
  return {
    totalLimit: total,
    registrations: regs,
    verifiedRegistrations: 0,
    blockedRegistrations: await countWhere(C.registrations, where('event_id', '==', eventId), where('status', '==', 'blocked')),
    issued: issuedActive,
    active: Math.max(0, issuedActive - used),
    used,
    revoked,
    allocated,
    available: Math.max(0, total - allocated),
    allocatedPercent: total > 0 ? Math.round((allocated / total) * 1000) / 10 : 0,
  };
}

export async function inviteStatsForSummary(eventId: string) {
  const inv = await getRow(C.invites, eventId);
  return { ...(await stats(eventId, inv)), enabled: inv?.enabled === true };
}

async function overview(eventId: string) {
  const inv = await getRow(C.invites, eventId);
  return {
    settings: {
      enabled: inv?.enabled === true,
      token: inv?.token ?? null,
      templateId: inv?.template_id ?? null,
      categoryId: inv?.category_id ?? null,
      totalLimit: Number(inv?.limit || 0),
      maxPerPhone: Number(inv?.max_per_phone || 4),
      registrationStart: toIso(inv?.reg_start),
      registrationDeadline: toIso(inv?.reg_deadline),
      status: inv?.status || 'active',
      smsRequired: false,
    },
    availability: availability(inv),
    stats: await stats(eventId, inv),
  };
}

export async function getInvites(eventId: string) {
  const u = await requirePerm('pass:view');
  await assertEventAccess(u, eventId);
  return overview(eventId);
}

export async function saveInviteSettings(eventId: string, body: Row) {
  const u = await requirePerm('event:edit');
  const ev = await assertEventAccess(u, eventId);
  const limitN = Math.floor(Number(body.totalLimit));
  const maxPer = Math.floor(Number(body.maxPerPhone));
  if (!(limitN >= 0) || !(maxPer >= 1 && maxPer <= 100)) throw new ApiError(400, 'VALIDATION', 'არასწორი პარამეტრები');
  const start = body.registrationStart ? new Date(String(body.registrationStart)) : null;
  const end = body.registrationDeadline ? new Date(String(body.registrationDeadline)) : null;
  if (start && end && start > end) throw new ApiError(400, 'VALIDATION', 'რეგისტრაციის დასრულება დაწყებამდე ვერ იქნება');
  if (body.templateId) {
    const tpl = await getRow(C.templates, String(body.templateId));
    if (!tpl || tpl.event_id !== eventId) throw new ApiError(400, 'TEMPLATE_NOT_FOUND', 'დიზაინი ვერ მოიძებნა');
  }

  const inv = await getRow(C.invites, eventId);
  const ops: Array<(b: WriteBatch) => void> = [];
  let categoryId = inv?.category_id as string | undefined;
  if (categoryId && !(await getRow(C.categories, categoryId))) categoryId = undefined;
  if (!categoryId) {
    categoryId = genId('cat');
    const cats = await byEvent(C.categories, eventId);
    const base = cats.find((c) => /invitation/i.test(c.name) && !/vip|backstage|public/i.test(c.name)) || cats.find((c) => !/vip|backstage/i.test(c.name));
    const id = categoryId;
    ops.push((b) => b.set(ref(C.categories, id), {
      event_id: eventId, name: 'Public Invitation', color: '#7C3AED', description: 'საჯარო ლინკით რეგისტრირებული მოსაწვევები',
      total_quantity: Math.max(1, limitN), issued_quantity: 0, price_gel: 0, max_admissions_per_pass: 1, allow_reentry: 0,
      valid_from: null, valid_until: null, allowed_gate_ids_json: base?.allowed_gate_ids_json || '[]', allowed_zone_ids_json: base?.allowed_zone_ids_json || '[]',
      template_id: body.templateId || null, is_active: 1, created_at: nowIso(),
    }));
  } else {
    const id = categoryId;
    ops.push((b) => b.update(ref(C.categories, id), { total_quantity: Math.max(1, limitN), template_id: body.templateId || null, is_active: 1 }));
  }
  const token = inv?.token || randomLinkToken();
  const data = {
    event_id: eventId,
    token,
    enabled: Boolean(body.enabled),
    status: inv?.status || 'active',
    limit: limitN,
    max_per_phone: maxPer,
    reg_start: start ? Timestamp.fromDate(start) : null,
    reg_deadline: end ? Timestamp.fromDate(end) : null,
    allocated: Number(inv?.allocated || 0),
    last_reg: inv?.last_reg ?? null,
    template_id: body.templateId || null,
    category_id: categoryId,
    event: publicEventInfo(ev),
    updated_at: nowIso(),
  };
  ops.push((b) => b.set(ref(C.invites, eventId), data));
  if (Boolean(body.enabled)) ops.push((b) => b.set(ref(C.inviteLinks, token), { event_id: eventId, created_at: nowIso() }));
  ops.push(auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'INVITE_SETTINGS_UPDATED', targetType: 'event', targetId: eventId, after: body }));
  await commitInChunks(ops);
  invalidateStats(eventId);
  return overview(eventId);
}

export async function setInviteStatus(eventId: string, body: Row) {
  const u = await requirePerm('event:edit');
  await assertEventAccess(u, eventId);
  if (!['active', 'paused', 'closed'].includes(String(body.status))) throw new ApiError(400, 'VALIDATION', 'არასწორი სტატუსი');
  await commitInChunks([
    (b) => b.update(ref(C.invites, eventId), { status: String(body.status), updated_at: nowIso() }),
    auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'INVITE_LINK_STATUS', targetType: 'event', targetId: eventId, after: body }),
  ]);
  return overview(eventId);
}

/** New URL; the old one stops working, issued invitations stay valid. */
export async function regenerateLink(eventId: string) {
  const u = await requirePerm('event:edit');
  await assertEventAccess(u, eventId);
  const inv = await getRow(C.invites, eventId);
  if (!inv) throw new ApiError(409, 'NOT_CONFIGURED', 'ჯერ ჩართეთ საჯარო მოსაწვევები');
  const token = randomLinkToken();
  await commitInChunks([
    (b) => b.delete(ref(C.inviteLinks, String(inv.token))),
    (b) => b.set(ref(C.inviteLinks, token), { event_id: eventId, created_at: nowIso() }),
    (b) => b.update(ref(C.invites, eventId), { token, updated_at: nowIso() }),
    auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'INVITE_LINK_REGENERATED', targetType: 'event', targetId: eventId }),
  ]);
  return overview(eventId);
}

function regView(r: Row, passes: Row[]) {
  const valid = passes.filter((p) => p.status === 'active');
  const used = valid.filter((p) => Number(p.used_admissions) >= Number(p.allowed_admissions)).length;
  return {
    id: r.id, firstName: r.first_name, lastName: r.last_name, phone: r.phone, phoneMasked: maskPhone(r.phone),
    verified: Boolean(r.verified), status: r.status, source: r.source, requested: Number(r.requested || 0),
    total: valid.length, used, active: valid.length - used, revoked: passes.filter((p) => p.status === 'revoked').length,
    createdAt: r.created_at,
  };
}

export async function listRegistrations(eventId: string, params: URLSearchParams) {
  const u = await requirePerm('pass:view');
  await assertEventAccess(u, eventId);
  const q = String(params.get('q') || '').trim();
  const qLower = q.toLowerCase();
  const all = params.get('all') === '1';
  let regs: Row[];
  const phone = /\d{6,}/.test(q.replace(/[\s-]/g, '')) ? normalizePhone(q) : null;
  if (phone) {
    const r = await getRow(C.registrations, await regKey(eventId, phone));
    regs = r ? [r] : [];
  } else if (q && !all) {
    const token = qLower.split(/\s+/).sort((x, y) => y.length - x.length)[0].slice(0, 20);
    regs = await searchByToken(C.registrations, eventId, token, 300);
  } else if (all) {
    regs = await byEvent(C.registrations, eventId);
  } else {
    regs = await listNewest(C.registrations, [where('event_id', '==', eventId)], 'created_at', Number(params.get('limit') || 200));
  }
  const passMap = await getMany(C.passes, regs.flatMap((r) => r.pass_ids || []));
  const status = params.get('status') || 'all';
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  const digits = q.replace(/\D/g, '');
  const rows = regs
    .map((r) => regView(r, (r.pass_ids || []).map((id: string) => passMap.get(id)).filter(Boolean) as Row[]))
    .filter((r) => {
      if (q && !phone) {
        const name = `${r.firstName} ${r.lastName}`.toLowerCase();
        if (!qLower.split(/\s+/).every((w) => name.includes(w)) && !(digits.length >= 3 && r.phone.includes(digits))) return false;
      }
      if (from && String(r.createdAt).slice(0, 10) < from) return false;
      if (to && String(r.createdAt).slice(0, 10) > to) return false;
      if (status === 'active' && r.active === 0) return false;
      if (status === 'used' && r.used === 0) return false;
      if (status === 'revoked' && r.revoked === 0) return false;
      if (status === 'blocked' && r.status !== 'blocked') return false;
      return true;
    })
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return { registrations: rows };
}

async function loadReg(eventId: string, regId: string) {
  const r = await getRow(C.registrations, regId);
  if (!r || r.event_id !== eventId) throw new ApiError(404, 'REGISTRATION_NOT_FOUND', 'ჩანაწერი ვერ მოიძებნა');
  return r;
}

export async function registrationDetail(eventId: string, regId: string) {
  const u = await requirePerm('pass:view');
  const ev = await assertEventAccess(u, eventId);
  const r = await loadReg(eventId, regId);
  const passMap = await getMany(C.passes, r.pass_ids || []);
  const rows = (r.pass_ids || []).map((id: string) => passMap.get(id)).filter(Boolean) as Row[];
  rows.sort((a, b) => String(a.issued_at).localeCompare(String(b.issued_at)));
  const people = await getMany(C.members, rows.map((p) => p.revoked_by));
  const history = (await listRows(C.audit, where('event_id', '==', eventId), where('target_id', 'in', [regId, ...rows.map((p) => p.id)].slice(0, 30)), limit(200)))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const actors = await getMany(C.members, history.map((h) => h.actor_user_id));
  return {
    registration: { id: r.id, firstName: r.first_name, lastName: r.last_name, phone: r.phone, verifiedAt: r.verified ? r.updated_at : null, status: r.status, source: r.source, requested: r.requested, createdAt: r.created_at },
    passes: rows.map((p, i) => ({
      id: p.id, number: i + 1, ticketNumber: p.ticket_number, status: displayStatus(p, ev.end_at), source: p.issue_source || 'automatic',
      issuedAt: p.issued_at, usedAt: p.last_entry_at || null, revokedAt: p.revoked_at || null, revokedReason: p.revoked_reason || null,
      revokedBy: p.revoked_by ? people.get(p.revoked_by)?.full_name || 'Admin' : null, templateId: p.template_id || null,
    })),
    history: history.map((h) => ({ ...h, actor_name: actors.get(h.actor_user_id)?.full_name || null })),
  };
}

/**
 * Adds `qty` passes to a registration. Admins may go above the per-phone limit
 * but never above the event total. The counter is bumped in a transaction.
 */
async function addPassesTx(eventId: string, reg: Row | null, qty: number, actorId: string, newReg?: Row & { id: string }) {
  const inv = await getRow(C.invites, eventId);
  if (!inv?.category_id) throw new ApiError(409, 'NOT_CONFIGURED', 'ჯერ ჩართეთ საჯარო მოსაწვევები');
  const regId = newReg?.id || reg!.id;
  const holder = newReg ? `${newReg.first_name} ${newReg.last_name}` : `${reg!.first_name} ${reg!.last_name}`;
  const passes: Array<{ id: string; data: Row }> = [];
  for (let i = 0; i < qty; i++) {
    const qr = newQrToken();
    passes.push({
      id: genId('pass'),
      data: {
        event_id: eventId, category_id: inv.category_id, guest_id: null, guest_list_id: null, holder_name: holder,
        ticket_number: ticketNumber('INV'), pass_type: 'named_invitation', status: 'active', allowed_admissions: 1, used_admissions: 0,
        used: false, allow_reentry: false, template_id: inv.template_id ?? null, issued_by: actorId, issued_at: nowIso(),
        revoked_at: null, revoked_reason: null, revoked_by: null, notes: '', registration_id: regId, issue_source: 'admin',
        qr_token: qr, qr_hash: await sha256Hex(qr), last_entry_at: null, last_gate_id: null,
      },
    });
  }
  await runTransaction(db(), async (tx) => {
    const invSnap = await tx.get(ref(C.invites, eventId));
    const regSnap = await tx.get(ref(C.registrations, regId));
    const allocated = Number(invSnap.data()?.allocated || 0);
    const limitN = Number(invSnap.data()?.limit || 0);
    if (allocated + qty > limitN) {
      const available = Math.max(0, limitN - allocated);
      throw new ApiError(409, available === 0 ? 'CAPACITY_FULL' : 'QUANTITY_UNAVAILABLE', `ხელმისაწვდომია მხოლოდ ${available} მოსაწვევი. საჭიროების შემთხვევაში გაზარდეთ საერთო ლიმიტი.`, { available });
    }
    if (newReg) {
      if (regSnap.exists()) throw new ApiError(409, 'PHONE_EXISTS', 'ეს ნომერი ამ ღონისძიებაზე უკვე რეგისტრირებულია');
      const { id: _id, ...data } = newReg;
      tx.set(ref(C.registrations, regId), { ...data, pass_ids: passes.map((p) => p.id) });
    } else {
      const ids = (regSnap.data()?.pass_ids || []) as string[];
      tx.update(ref(C.registrations, regId), { pass_ids: [...ids, ...passes.map((p) => p.id)], updated_at: nowIso() });
    }
    tx.update(ref(C.invites, eventId), { allocated: allocated + qty });
    passes.forEach((p) => tx.set(ref(C.passes, p.id), p.data));
  });
  invalidateStats(eventId);
}

export async function adminCreateRegistration(eventId: string, body: Row) {
  const u = await requirePerm('pass:issue');
  await assertEventAccess(u, eventId);
  const phone = normalizePhone(String(body.phone || ''));
  const qty = Math.floor(Number(body.quantity));
  if (!body.firstName || !body.lastName || !(qty >= 1 && qty <= 500)) throw new ApiError(400, 'VALIDATION', 'შეავსეთ სახელი, გვარი, ტელეფონი და რაოდენობა');
  if (!phone) throw new ApiError(400, 'INVALID_PHONE', 'ტელეფონის ნომერი არასწორია');
  const id = await regKey(eventId, phone);
  await addPassesTx(eventId, null, qty, u.id, {
    id, event_id: eventId, first_name: String(body.firstName).trim(), last_name: String(body.lastName).trim(), phone,
    status: 'active', source: 'admin', requested: qty, created_at: nowIso(), updated_at: nowIso(), verified: false, created_by: u.id,
    search_tokens: searchTokens(`${body.firstName} ${body.lastName}`, phone),
  });
  await commitInChunks([auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'INVITE_PREASSIGNED', targetType: 'invitation_registration', targetId: id, after: { quantity: qty } })]);
  return { registrationId: id };
}

export async function adminAdd(eventId: string, regId: string, body: Row) {
  const u = await requirePerm('pass:issue');
  await assertEventAccess(u, eventId);
  const qty = Math.floor(Number(body.quantity));
  if (!(qty >= 1 && qty <= 500)) throw new ApiError(400, 'VALIDATION', 'მიუთითეთ რაოდენობა');
  const reg = await loadReg(eventId, regId);
  await addPassesTx(eventId, reg, qty, u.id);
  await commitInChunks([auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'INVITES_ADDED', targetType: 'invitation_registration', targetId: regId, after: { added: qty } })]);
  return { added: qty };
}

/** Revokes passes and gives their seats back to the counter, atomically. */
async function revokeTx(eventId: string, passIds: string[], actorId: string, reason: string) {
  if (passIds.length === 0) return 0;
  return runTransaction(db(), async (tx) => {
    const invSnap = await tx.get(ref(C.invites, eventId));
    const snaps = await Promise.all(passIds.map((id) => tx.get(ref(C.passes, id))));
    const inviteCat = invSnap.data()?.category_id;
    let freed = 0;
    snaps.forEach((s) => {
      if (!s.exists() || s.data().status !== 'active') return;
      tx.update(s.ref, { status: 'revoked', revoked_at: nowIso(), revoked_reason: reason || 'Cancelled by the organizer', revoked_by: actorId });
      if (s.data().category_id === inviteCat) freed++;
    });
    if (freed && invSnap.exists()) tx.update(ref(C.invites, eventId), { allocated: Math.max(0, Number(invSnap.data()?.allocated || 0) - freed) });
    return snaps.filter((s) => s.exists() && s.data().status === 'active').length;
  });
}

export async function adminRevokePass(eventId: string, passId: string, body: Row) {
  const u = await requirePerm('pass:revoke');
  await assertEventAccess(u, eventId);
  const p = await getRow(C.passes, passId);
  if (!p || p.event_id !== eventId) throw new ApiError(404, 'PASS_NOT_FOUND', 'მოსაწვევი ვერ მოიძებნა');
  await revokeTx(eventId, [passId], u.id, String(body?.reason || ''));
  await commitInChunks([auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'INVITE_REVOKED', targetType: 'pass', targetId: passId, before: { status: p.status } })]);
  invalidateStats(eventId);
  return { ok: true };
}

export async function adminReactivatePass(eventId: string, passId: string) {
  const u = await requirePerm('pass:issue');
  await assertEventAccess(u, eventId);
  await runTransaction(db(), async (tx) => {
    const s = await tx.get(ref(C.passes, passId));
    const invSnap = await tx.get(ref(C.invites, eventId));
    if (!s.exists() || s.data().event_id !== eventId) throw new ApiError(404, 'PASS_NOT_FOUND', 'მოსაწვევი ვერ მოიძებნა');
    const p = s.data();
    if (p.status !== 'revoked') return;
    if (Number(p.used_admissions) > 0) throw new ApiError(409, 'PASS_USED', 'გამოყენებული მოსაწვევის აღდგენა შეუძლებელია');
    if (invSnap.exists() && p.category_id === invSnap.data().category_id) {
      const allocated = Number(invSnap.data().allocated || 0);
      if (allocated + 1 > Number(invSnap.data().limit || 0)) throw new ApiError(409, 'CAPACITY_FULL', 'ლიმიტი ამოწურულია — ჯერ გაზარდეთ საერთო ლიმიტი');
      tx.update(ref(C.invites, eventId), { allocated: allocated + 1 });
    }
    tx.update(ref(C.passes, passId), { status: 'active', revoked_at: null, revoked_reason: null, revoked_by: null });
  });
  await commitInChunks([auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'INVITE_REACTIVATED', targetType: 'pass', targetId: passId })]);
  invalidateStats(eventId);
  return { ok: true };
}

export async function adminRevokeAll(eventId: string, regId: string, body: Row) {
  const u = await requirePerm('pass:revoke');
  await assertEventAccess(u, eventId);
  const reg = await loadReg(eventId, regId);
  const revoked = await revokeTx(eventId, reg.pass_ids || [], u.id, String(body?.reason || ''));
  await commitInChunks([auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'INVITES_REVOKED_ALL', targetType: 'invitation_registration', targetId: regId, after: { revoked } })]);
  invalidateStats(eventId);
  return { revoked };
}

export async function adminSetQuantity(eventId: string, regId: string, body: Row) {
  const u = await requirePerm('pass:revoke');
  await assertEventAccess(u, eventId);
  const target = Math.floor(Number(body.total));
  if (!(target >= 0 && target <= 1000)) throw new ApiError(400, 'VALIDATION', 'მიუთითეთ რაოდენობა');
  const reg = await loadReg(eventId, regId);
  const passMap = await getMany(C.passes, reg.pass_ids || []);
  const valid = Array.from(passMap.values()).filter((p) => p.status === 'active');
  if (target > valid.length) return adminAdd(eventId, regId, { quantity: target - valid.length });
  if (target === valid.length) return { ok: true };
  const unused = valid.filter((p) => Number(p.used_admissions) === 0).sort((a, b) => String(b.issued_at).localeCompare(String(a.issued_at)));
  const n = valid.length - target;
  if (unused.length < n) throw new ApiError(409, 'TOO_MANY_USED', `შესაძლებელია მხოლოდ ${unused.length} გამოუყენებელი მოსაწვევის გაუქმება`);
  await revokeTx(eventId, unused.slice(0, n).map((p) => p.id), u.id, 'Quantity reduced by the organizer');
  await commitInChunks([auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'INVITES_QUANTITY_REDUCED', targetType: 'invitation_registration', targetId: regId, before: { active: valid.length }, after: { active: target } })]);
  invalidateStats(eventId);
  return { ok: true };
}

export async function adminBlock(eventId: string, regId: string, body: Row) {
  const u = await requirePerm('pass:revoke');
  await assertEventAccess(u, eventId);
  await loadReg(eventId, regId);
  const status = body.blocked ? 'blocked' : 'active';
  await commitInChunks([
    (b) => b.update(ref(C.registrations, regId), { status, updated_at: nowIso() }),
    auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: body.blocked ? 'INVITE_GUEST_BLOCKED' : 'INVITE_GUEST_UNBLOCKED', targetType: 'invitation_registration', targetId: regId }),
  ]);
  return { ok: true };
}

/** Editing details. Changing the phone moves the registration to the new phone's key. */
export async function adminEdit(eventId: string, regId: string, body: Row) {
  const u = await requirePerm('pass:issue');
  await assertEventAccess(u, eventId);
  const reg = await loadReg(eventId, regId);
  const phone = normalizePhone(String(body.phone || ''));
  if (!body.firstName || !body.lastName) throw new ApiError(400, 'VALIDATION', 'შეავსეთ ყველა ველი');
  if (!phone) throw new ApiError(400, 'INVALID_PHONE', 'ტელეფონის ნომერი არასწორია');
  const first = String(body.firstName).trim();
  const last = String(body.lastName).trim();
  const holder = `${first} ${last}`;
  const ops: Array<(b: WriteBatch) => void> = [];
  let newId = regId;
  if (phone !== reg.phone) {
    newId = await regKey(eventId, phone);
    if ((await getDoc(ref(C.registrations, newId))).exists()) throw new ApiError(409, 'PHONE_EXISTS', 'ეს ნომერი ამ ღონისძიებაზე უკვე რეგისტრირებულია');
    const { id: _id, ...data } = reg;
    ops.push((b) => b.set(ref(C.registrations, newId), { ...data, first_name: first, last_name: last, phone, search_tokens: searchTokens(holder, phone), updated_at: nowIso() }));
    ops.push((b) => b.delete(ref(C.registrations, regId)));
  } else {
    ops.push((b) => b.update(ref(C.registrations, regId), { first_name: first, last_name: last, search_tokens: searchTokens(holder, phone), updated_at: nowIso() }));
  }
  (reg.pass_ids || []).forEach((pid: string) => ops.push((b) => b.update(ref(C.passes, pid), { holder_name: holder, registration_id: newId })));
  ops.push(auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'INVITE_GUEST_EDITED', targetType: 'invitation_registration', targetId: newId, after: { first, last, phoneChanged: newId !== regId } }));
  await commitInChunks(ops);
  return { ok: true, registrationId: newId };
}

export { limit };


/** Cancel the link: it stops opening at once; invitations already issued stay valid. Can be turned on again. */
export async function disableInviteLink(eventId: string) {
  const u = await requirePerm('event:edit');
  await assertEventAccess(u, eventId);
  const inv = await getRow(C.invites, eventId);
  if (!inv) throw new ApiError(404, 'NOT_CONFIGURED', 'ლინკი არ არსებობს');
  await commitInChunks([
    // the link record stays (so it can be switched back on from the list); a disabled link does not open
    (b) => b.update(ref(C.invites, eventId), { enabled: false, updated_at: nowIso() }),
    auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'INVITE_LINK_DISABLED', targetType: 'event', targetId: eventId }),
  ]);
  return overview(eventId);
}

/**
 * Delete the link completely, together with every registration and every
 * invitation (QR) issued through it and their entry records.
 */
export async function deleteInviteLink(eventId: string) {
  const u = await requirePerm('event:edit');
  await assertEventAccess(u, eventId);
  const inv = await getRow(C.invites, eventId);
  if (!inv) throw new ApiError(404, 'NOT_CONFIGURED', 'ლინკი არ არსებობს');
  const otherLinks = (await byEvent(C.inviteLinks, eventId)).filter((l) => l.kind && l.id !== inv.token);
  const otherTokens = new Set(otherLinks.map((l) => l.id));
  // the main link's own registrations (old ones carry no link token)
  const regs = (await byEvent(C.registrations, eventId)).filter((r) => !r.link_token || !otherTokens.has(String(r.link_token)));
  const { ops, passes } = await purgeRegistrations(eventId, regs);
  if (inv.token) ops.push((b) => b.delete(ref(C.inviteLinks, String(inv.token))));
  if (otherLinks.length) {
    // other links still use the invitation settings: keep them, switch the main link off
    ops.push((b) => b.update(ref(C.invites, eventId), { token: null, allocated: 0, updated_at: nowIso() }));
  } else {
    if (inv.category_id) {
      const left = await byEvent(C.passes, eventId, where('category_id', '==', inv.category_id));
      left.forEach((p) => ops.push((b) => b.delete(ref(C.passes, p.id))));
      ops.push((b) => b.delete(ref(C.categories, String(inv.category_id))));
    }
    ops.push((b) => b.delete(ref(C.invites, eventId)));
  }
  ops.push(auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'INVITE_LINK_DELETED', targetType: 'event', targetId: eventId, after: { invitations: passes, registrations: regs.length } }));
  await commitInChunks(ops);
  invalidateStats(eventId);
  return { deleted: passes, registrations: regs.length };
}


// ── several links per event ────────────────────────────────────────────────
// inviteLinks/{token}: { event_id, kind: 'common' | 'personal', label, quantity,
//   status: 'active' | 'cancelled', registration_id (personal, once used) }
// The event's first shared link is invites.token (kind missing on old data).

const MAX_PERSONAL = 5000;

async function newInvitePass(inv: Row, id: string, holder: string, regId: string, index: number) {
  const qr = newQrToken();
  return {
    event_id: String(inv.id), category_id: inv.category_id, guest_id: null, guest_list_id: null, holder_name: holder,
    ticket_number: ticketNumber('INV'), pass_type: 'named_invitation', status: 'active', allowed_admissions: 1,
    used_admissions: 0, used: false, allow_reentry: false, template_id: inv.template_id ?? null, issued_by: null,
    issued_at: nowIso(), revoked_at: null, revoked_reason: null, revoked_by: null, notes: '', registration_id: regId,
    issue_source: 'personal_link', link_index: index, qr_token: qr, qr_hash: await sha256Hex(qr), last_entry_at: null, last_gate_id: null,
  };
}

/** Writes the tickets of a personal registration that are not in the database yet (safe to repeat). */
async function writeMissingPasses(inv: Row, reg: Row, existing?: Map<string, Row>) {
  const ids: string[] = reg.pass_ids || [];
  const have = existing || (await getMany(C.passes, ids));
  const holder = `${reg.first_name} ${reg.last_name}`.trim();
  const ops: Array<(b: WriteBatch) => void> = [];
  for (let i = 0; i < ids.length; i++) {
    if (have.has(ids[i])) continue;
    const data = await newInvitePass(inv, ids[i], holder, String(reg.id), i + 1);
    ops.push((b) => b.set(ref(C.passes, ids[i]), data));
  }
  if (ops.length) await commitInChunks(ops);
}

/** Personal link: the first person to register gets exactly `quantity` tickets; then the link is used. */
async function personalRegister(token: string, inv: Row, link: Row, body: Row) {
  const eventId = String(inv.id);
  const phone = normalizePhone(String(body.phone || ''));
  if (!phone) throw new ApiError(400, 'INVALID_PHONE', 'Invalid phone number');
  if (body.website) throw new ApiError(400, 'VALIDATION', 'Please fill in all fields correctly');
  const key = await sha256Hex(`${token}|${phone}`);
  const existing = await getRow(C.registrations, key);
  if (existing) {
    await writeMissingPasses(inv, existing);
    return { step: 'done', sessionToken: key, result: { registrationId: key, alreadyRegistered: true, preassigned: false, created: 0 } };
  }
  if (body.lookup === true) throw new ApiError(404, 'NOT_REGISTERED', 'No invitations are registered for this number.');
  if (link.registration_id) throw new ApiError(409, 'LINK_USED', 'This personal link has already been used.');
  const first = String(body.firstName || '').trim();
  const last = String(body.lastName || '').trim();
  if (!first || !last || first.length > 80 || last.length > 80) throw new ApiError(400, 'VALIDATION', 'Please fill in all fields correctly');
  const qty = Math.max(1, Math.min(MAX_PERSONAL, Number(link.quantity || 1)));
  const passIds = Array.from({ length: qty }, () => genId('pass'));
  const holder = `${first} ${last}`;

  // claim the link and record the registration atomically; the tickets follow in chunks
  const claimed = await runTransaction(db(), async (tx) => {
    const l = await tx.get(ref(C.inviteLinks, token));
    const r = await tx.get(ref(C.registrations, key));
    if (r.exists()) return 'mine';
    if (!l.exists() || l.data()?.status === 'cancelled') throw new ApiError(404, 'LINK_NOT_FOUND', 'Invitation link not found');
    if (l.data()?.registration_id) throw new ApiError(409, 'LINK_USED', 'This personal link has already been used.');
    tx.update(ref(C.inviteLinks, token), { registration_id: key, claimed_at: nowIso(), claimed_by: holder });
    tx.set(ref(C.registrations, key), {
      event_id: eventId, first_name: first, last_name: last, phone, status: 'active', source: 'personal_link',
      link_token: token, link_kind: 'personal', requested: qty, pass_ids: passIds, created_at: nowIso(), updated_at: nowIso(),
      verified: false, search_tokens: searchTokens(holder, phone),
    });
    return 'new';
  });
  const reg = (await getRow(C.registrations, key))!;
  await writeMissingPasses(inv, reg, claimed === 'new' ? new Map() : undefined);
  invalidateStats(eventId);
  return { step: 'done', sessionToken: key, result: { registrationId: key, alreadyRegistered: claimed !== 'new', preassigned: false, created: claimed === 'new' ? qty : 0 } };
}

/** Makes sure the event has its invitation settings (category, design) so links can issue tickets. */
async function ensureInviteBase(eventId: string, enableShared: boolean) {
  const inv = await getRow(C.invites, eventId);
  if (inv && (!enableShared || inv.enabled === true)) return inv;
  const tpl = (await byEvent(C.templates, eventId))[0];
  await saveInviteSettings(eventId, {
    enabled: enableShared || inv?.enabled === true,
    templateId: inv?.template_id ?? tpl?.id ?? null,
    totalLimit: inv ? Number(inv.limit || 0) : 0,
    maxPerPhone: inv ? Number(inv.max_per_phone || 4) : 4,
    registrationStart: toIso(inv?.reg_start),
    registrationDeadline: toIso(inv?.reg_deadline),
  });
  return (await getRow(C.invites, eventId))!;
}

export async function listLinks(eventId: string) {
  const u = await requirePerm('pass:view');
  await assertEventAccess(u, eventId);
  const inv = await getRow(C.invites, eventId);
  const links = (await byEvent(C.inviteLinks, eventId)).filter((l) => l.kind || l.id === inv?.token);
  const claimed = await getMany(C.registrations, links.map((l) => l.registration_id));
  const rows = await Promise.all(
    links.map(async (l) => {
      const personal = l.kind === 'personal';
      const main = l.id === inv?.token;
      const reg = personal ? claimed.get(l.registration_id) : null;
      return {
        token: l.id,
        kind: personal ? 'personal' : 'common',
        main,
        label: String(l.label || (main ? 'მთავარი ლინკი' : '')),
        quantity: personal ? Number(l.quantity || 0) : null,
        status: l.status === 'cancelled' || (!personal && inv?.enabled !== true) ? 'cancelled' : personal && l.registration_id ? 'used' : 'active',
        claimedBy: reg ? { name: `${reg.first_name} ${reg.last_name}`.trim(), phone: maskPhone(reg.phone), registrationId: reg.id, at: l.claimed_at || reg.created_at } : null,
        registrations: personal ? (reg ? 1 : 0) : await countWhere(C.registrations, where('event_id', '==', eventId), where('link_token', '==', l.id)),
        createdAt: String(l.created_at || ''),
      };
    })
  );
  rows.sort((a, b) => Number(b.main) - Number(a.main) || b.createdAt.localeCompare(a.createdAt));
  return { links: rows };
}

export async function createLink(eventId: string, body: Row) {
  const u = await requirePerm('event:edit');
  await assertEventAccess(u, eventId);
  const personal = body.kind === 'personal';
  const label = String(body.label || '').trim().slice(0, 80);
  const qty = Math.floor(Number(body.quantity));
  if (personal && !(qty >= 1 && qty <= MAX_PERSONAL)) throw new ApiError(400, 'VALIDATION', `ბილეთების რაოდენობა 1-დან ${MAX_PERSONAL}-მდე`);
  await ensureInviteBase(eventId, !personal);
  const token = randomLinkToken();
  await commitInChunks([
    (b) => b.set(ref(C.inviteLinks, token), {
      event_id: eventId, kind: personal ? 'personal' : 'common', label, quantity: personal ? qty : null,
      status: 'active', registration_id: null, created_by: u.id, created_at: nowIso(),
    }),
    auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'INVITE_LINK_CREATED', targetType: 'invite_link', targetId: token, after: { kind: personal ? 'personal' : 'common', label, quantity: personal ? qty : null } }),
  ]);
  return { token };
}

async function loadLink(eventId: string, token: string) {
  const link = await getRow(C.inviteLinks, token);
  if (!link || link.event_id !== eventId) throw new ApiError(404, 'LINK_NOT_FOUND', 'ლინკი ვერ მოიძებნა');
  return link;
}

/** Cancel (or turn back on) one link. Tickets already issued stay valid. */
export async function setLinkStatus(eventId: string, token: string, body: Row) {
  const u = await requirePerm('event:edit');
  await assertEventAccess(u, eventId);
  const inv = await getRow(C.invites, eventId);
  if (token === inv?.token) {
    if (body.active) await ensureInviteBase(eventId, true);
    else await disableInviteLink(eventId);
    return { ok: true };
  }
  await loadLink(eventId, token);
  await commitInChunks([
    (b) => b.update(ref(C.inviteLinks, token), { status: body.active ? 'active' : 'cancelled', updated_at: nowIso() }),
    auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: body.active ? 'INVITE_LINK_RESTORED' : 'INVITE_LINK_CANCELLED', targetType: 'invite_link', targetId: token }),
  ]);
  return { ok: true };
}

/** Removes registrations, their tickets and those tickets' entry records. */
async function purgeRegistrations(eventId: string, regs: Row[]) {
  const passIds = new Set<string>(regs.flatMap((r) => (r.pass_ids || []) as string[]));
  const ops: Array<(b: WriteBatch) => void> = [];
  passIds.forEach((id) => ops.push((b) => b.delete(ref(C.passes, id))));
  regs.forEach((r) => ops.push((b) => b.delete(ref(C.registrations, r.id))));
  if (passIds.size) {
    for (const col of [C.admissions, C.scanAttempts, C.zoneLogs]) {
      (await byEvent(col, eventId)).filter((r) => passIds.has(r.pass_id)).forEach((r) => ops.push((b) => b.delete(ref(col, r.id))));
    }
  }
  return { ops, passes: passIds.size };
}

/** Deletes one link together with the registrations and tickets that came through it. */
export async function deleteLink(eventId: string, token: string) {
  const u = await requirePerm('event:edit');
  await assertEventAccess(u, eventId);
  const inv = await getRow(C.invites, eventId);
  if (token === inv?.token) return deleteInviteLink(eventId);
  await loadLink(eventId, token);
  const regs = (await byEvent(C.registrations, eventId)).filter((r) => r.link_token === token);
  const { ops, passes } = await purgeRegistrations(eventId, regs);
  ops.push((b) => b.delete(ref(C.inviteLinks, token)));
  ops.push(auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'INVITE_LINK_DELETED', targetType: 'invite_link', targetId: token, after: { invitations: passes, registrations: regs.length } }));
  await commitInChunks(ops);
  invalidateStats(eventId);
  return { deleted: passes, registrations: regs.length };
}
