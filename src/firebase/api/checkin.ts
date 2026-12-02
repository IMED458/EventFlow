import { QueryConstraint, limit, orderBy, runTransaction, where } from '../fs';
import { PermissionCode, ScanStatusCode, evaluateScanAccess } from '../../lib/domain';
import { SessionUser, requirePerm, requireUser } from '../session';
import { invalidateStats } from '../stats';
import { C, listNewest, Row, auditOp, byEvent, commitInChunks, db, getMany, getRow, listRows, ref } from '../store';
import { ApiError, genId, nowIso, safeDocId, sha256Hex } from '../util';
import { assertEventAccess } from './events';
import { hasPermission } from '../../lib/domain';
import { newPassDoc } from './guests';

function statusMessages(status: ScanStatusCode): { ka: string; en: string } {
  switch (status) {
    case 'VALID': return { ka: 'ბილეთი ვალიდურია', en: 'Pass is valid' };
    case 'PARTIALLY_USED': return { ka: 'ნაწილობრივ გამოყენებული ჯგუფური ბილეთი', en: 'Partially used group pass' };
    case 'ALREADY_USED': return { ka: 'ეს ბილეთი / მოსაწვევი უკვე გამოყენებულია', en: 'This invitation has already been used.' };
    case 'REVOKED': return { ka: 'გაუქმებულია ორგანიზატორის მიერ', en: 'This invitation has been cancelled by the organizer.' };
    case 'WRONG_EVENT': return { ka: 'ეს ბილეთი ეკუთვნის სხვა ღონისძიებას', en: 'This ticket belongs to another event' };
    case 'WRONG_ZONE': return { ka: 'წვდომა აკრძალულია ამ ზონაში', en: 'Ticket is not permitted in this zone' };
    case 'WRONG_GATE': return { ka: 'ეს შესასვლელი არ არის დაშვებული ამ კატეგორიისთვის', en: 'Gate not permitted for this category' };
    case 'EXPIRED': return { ka: 'ბილეთის მოქმედების ვადა ამოიწურა', en: 'Ticket validity expired' };
    default: return { ka: 'არავალიდური QR კოდი', en: 'Invalid QR code' };
  }
}

// Gates, zones and categories barely change during an event — keep them in memory per device.
const metaCache = new Map<string, { at: number; value: Row | null }>();
async function cachedRow(col: string, id: string | null | undefined): Promise<Row | null> {
  if (!id) return null;
  const key = `${col}/${id}`;
  const hit = metaCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  const value = await getRow(col, id);
  metaCache.set(key, { at: Date.now(), value });
  return value;
}

const recentPasses = new Map<string, { at: number; row: Row }>();

/** Finds a pass by the scanned QR token (or a typed ticket number). The QR itself holds only a random token. */
async function findPassByCode(raw: string): Promise<Row | null> {
  const code = raw.trim();
  if (!code) return null;
  if (code.includes('.')) {
    const hash = await sha256Hex(code);
    const rows = await listRows(C.passes, where('qr_hash', '==', hash), limit(3));
    const exact = rows.find((p) => p.qr_token === code);
    if (exact) return exact;
  }
  const byNumber = await listRows(C.passes, where('ticket_number', '==', code.toUpperCase()), limit(1));
  return byNumber[0] || null;
}

function allowedZonesFor(pass: Row, cat: Row | null): string[] {
  if (Array.isArray(pass.custom_zone_ids)) return pass.custom_zone_ids;
  try {
    return JSON.parse(String(cat?.allowed_zone_ids_json || '[]'));
  } catch {
    return [];
  }
}
function allowedGatesFor(cat: Row | null): string[] {
  try {
    return JSON.parse(String(cat?.allowed_gate_ids_json || '[]'));
  } catch {
    return [];
  }
}

async function scopedGateZone(eventId: string, gateId?: string | null, zoneId?: string | null) {
  const gate = gateId ? await cachedRow(C.gates, gateId) : null;
  const zone = zoneId ? await cachedRow(C.zones, zoneId) : null;
  return {
    gate: gate && gate.event_id === eventId ? gate : null,
    zone: zone && zone.event_id === eventId ? zone : null,
    zoneMismatch: Boolean(zoneId) && !(zone && zone.event_id === eventId),
  };
}

async function logAttempt(u: SessionUser, eventId: string, data: Row) {
  try {
    await commitInChunks([(b) => b.set(ref(C.scanAttempts, genId('scn')), { event_id: eventId, operator_user_id: u.id, operator_name: u.fullName, created_at: nowIso(), ...data })]);
  } catch {
    // logging must never block the door
  }
}

const accessOk = new Map<string, number>();
async function ensureCheckinAccess(u: SessionUser, eventId: string, zone: boolean) {
  const perm: PermissionCode = zone ? 'checkin:zone_scan' : 'checkin:scan';
  if (!hasPermission(u.orgRoleCode, perm, u.customGrants, u.customRevokes)) throw new ApiError(403, 'FORBIDDEN', 'არასაკმარისი უფლებები');
  const key = `${u.id}:${eventId}`;
  if ((accessOk.get(key) || 0) > Date.now()) return;
  await assertEventAccess(u, eventId);
  accessOk.set(key, Date.now() + 5 * 60_000);
}

export async function verify(body: Row) {
  const u = await requireUser();
  const code = String(body.code || '').trim();
  if (!code) throw new ApiError(400, 'VALIDATION', 'კოდი ცარიელია');
  const pass = await findPassByCode(code);

  if (!pass) {
    if (body.hintEventId) await logAttempt(u, String(body.hintEventId), { raw_token_prefix: code.slice(0, 12), result_code: 'INVALID', message: 'არავალიდური QR კოდი', pass_id: null, gate_id: body.gateId ?? null, zone_id: null });
    const m = statusMessages('INVALID');
    return { status: 'INVALID', canAdmit: false, canReenter: false, messageKa: m.ka, messageEn: m.en };
  }

  const eventId = String(pass.event_id);
  await ensureCheckinAccess(u, eventId, Boolean(body.isZoneCheckpoint));
  const event = await cachedRow(C.events, eventId);
  const eventMeta = { id: eventId, name: event?.name || '', venue_name: event?.venue_name || '', start_at: event?.start_at || '' };
  const scoped = await scopedGateZone(eventId, body.gateId, body.zoneId);
  if (body.isZoneCheckpoint && scoped.zoneMismatch) {
    return {
      status: 'WRONG_EVENT', canAdmit: false, canReenter: false,
      messageKa: 'ეს ბილეთი სხვა ღონისძიებისაა — ამ ზონაში შესვლა არ შეიძლება',
      messageEn: 'This pass belongs to another event — not valid in this zone',
      event: eventMeta,
    };
  }

  const cat = await cachedRow(C.categories, pass.category_id);
  const allowedZones = allowedZonesFor(pass, cat);
  const targetZoneId = scoped.zone?.id || (scoped.gate?.zone_id ?? null);
  const evaluation = evaluateScanAccess({
    passExists: true,
    passEventId: eventId,
    selectedEventId: eventId,
    passStatus: pass.status,
    credentialActive: pass.status === 'active',
    allowedAdmissions: Number(pass.allowed_admissions),
    usedAdmissions: Number(pass.used_admissions),
    allowReentry: Boolean(pass.allow_reentry),
    validFrom: cat?.valid_from || null,
    validUntil: cat?.valid_until || null,
    allowedGateIds: body.isZoneCheckpoint ? null : allowedGatesFor(cat),
    selectedGateId: body.isZoneCheckpoint ? null : scoped.gate?.id ?? null,
    allowedZoneIds: allowedZones,
    selectedZoneId: targetZoneId,
    isZoneCheckpoint: Boolean(body.isZoneCheckpoint),
  });
  const m = statusMessages(evaluation.status);
  if (!evaluation.canAdmit) {
    await logAttempt(u, eventId, { raw_token_prefix: code.slice(0, 12), result_code: evaluation.status, message: m.ka, pass_id: pass.id, ticket_number: pass.ticket_number, gate_id: scoped.gate?.id ?? null, zone_id: targetZoneId });
  }
  const zones = await Promise.all(allowedZones.map((z) => cachedRow(C.zones, z)));
  const guest = pass.guest_id && !pass.holder_name ? await getRow(C.guests, pass.guest_id) : null;
  recentPasses.set(pass.id, { at: Date.now(), row: pass });
  const lastGate = pass.last_gate_id ? await cachedRow(C.gates, pass.last_gate_id) : null;
  return {
    status: evaluation.status,
    canAdmit: evaluation.canAdmit,
    canReenter: evaluation.canReenter,
    messageKa: m.ka,
    messageEn: m.en,
    event: eventMeta,
    gateId: scoped.gate?.id ?? null,
    pass: {
      id: pass.id,
      ticketNumber: String(pass.ticket_number),
      categoryId: String(pass.category_id),
      categoryName: String(cat?.name || ''),
      categoryColor: String(cat?.color || '#4F46E5'),
      guestName: guest?.full_name || pass.holder_name || null,
      guestCompany: guest?.company || null,
      allowedAdmissions: evaluation.allowedAdmissions,
      usedAdmissions: evaluation.usedAdmissions,
      remainingAdmissions: evaluation.remainingAdmissions,
      allowReentry: Boolean(pass.allow_reentry),
      allowedZoneNames: zones.filter(Boolean).map((z) => String(z!.name)),
      lastEntryAt: pass.last_entry_at || null,
      lastEntryGate: lastGate?.name || null,
    },
  };
}

/**
 * Admits a pass. Runs in a Firestore transaction: if two gates scan the same
 * QR at the same moment, one of them retries, sees the updated count and is
 * refused — a code can never be used more times than it allows.
 */
export async function admit(body: Row) {
  const u = await requireUser();
  const passId = String(body.passId || '');
  const idem = String(body.idempotencyKey || '');
  if (!passId || idem.length < 4) throw new ApiError(400, 'VALIDATION', 'არასწორი შესვლის მოთხოვნა');
  // Reuse what verify() just read when possible: one fewer Firestore read per entry.
  const cachedPass = recentPasses.get(passId);
  const passRow = cachedPass && Date.now() - cachedPass.at < 120_000 ? cachedPass.row : await getRow(C.passes, passId);
  if (!passRow) throw new ApiError(404, 'PASS_NOT_FOUND', 'ბილეთი ვერ მოიძებნა');
  const eventId = String(passRow.event_id);
  const isZone = Boolean(body.isZoneCheckpoint);
  await ensureCheckinAccess(u, eventId, isZone);

  const scoped = await scopedGateZone(eventId, body.gateId, body.zoneId);
  const cat = await cachedRow(C.categories, passRow.category_id);
  const targetZoneId = scoped.zone?.id || (scoped.gate?.zone_id ?? null);
  const allowedZones = allowedZonesFor(passRow, cat);
  const count = Math.max(1, Math.min(50, Math.floor(Number(body.peopleCount || 1))));
  const method = body.method === 'manual' ? 'manual' : 'qr';
  const guest = passRow.holder_name ? { full_name: passRow.holder_name } as Row : passRow.guest_id ? await getRow(C.guests, passRow.guest_id) : null;
  const zoneName = targetZoneId ? (await cachedRow(C.zones, targetZoneId))?.name || null : null;

  if (targetZoneId && allowedZones.length > 0 && !allowedZones.includes(targetZoneId)) {
    await logAttempt(u, eventId, { pass_id: passId, ticket_number: passRow.ticket_number, result_code: 'WRONG_ZONE', message: 'ზონაში წვდომა აკრძალულია', gate_id: scoped.gate?.id ?? null, zone_id: targetZoneId });
    if (isZone) {
      await commitInChunks([(b) => b.set(ref(C.zoneLogs, genId('zlog')), {
        event_id: eventId, pass_id: passId, guest_id: passRow.guest_id ?? null, guest_name: guest?.full_name || passRow.holder_name || null,
        ticket_number: passRow.ticket_number, zone_id: targetZoneId, zone_name: zoneName, gate_id: scoped.gate?.id ?? null, gate_name: scoped.gate?.name || null,
        operator_user_id: u.id, operator_name: u.fullName, direction: body.zoneDirection || 'entry', result: 'denied', reason: 'არასაკმარისი ზონის უფლება', created_at: nowIso(),
      })]);
    }
    throw new ApiError(403, 'WRONG_ZONE', 'წვდომა აკრძალულია ამ ზონაში');
  }

  if (isZone && targetZoneId) {
    if (passRow.status !== 'active') throw new ApiError(409, 'REVOKED', 'ბილეთი გაუქმებულია ან არააქტიურია');
    const zlogId = genId('zlog');
    await commitInChunks([(b) => b.set(ref(C.zoneLogs, zlogId), {
      event_id: eventId, pass_id: passId, guest_id: passRow.guest_id ?? null, guest_name: guest?.full_name || passRow.holder_name || null,
      ticket_number: passRow.ticket_number, zone_id: targetZoneId, zone_name: zoneName, gate_id: scoped.gate?.id ?? null, gate_name: scoped.gate?.name || null,
      operator_user_id: u.id, operator_name: u.fullName, direction: body.zoneDirection || 'entry', result: 'granted', reason: String(body.notes || 'Zone access granted'), created_at: nowIso(),
    })]);
    return { idempotentReplay: false, zoneOnly: true, zoneLogId: zlogId, eventId };
  }

  const allowedGates = allowedGatesFor(cat);
  if (scoped.gate && allowedGates.length > 0 && !allowedGates.includes(scoped.gate.id)) {
    await logAttempt(u, eventId, { pass_id: passId, ticket_number: passRow.ticket_number, result_code: 'WRONG_GATE', message: 'შესასვლელი არ არის დაშვებული', gate_id: scoped.gate.id, zone_id: targetZoneId });
    throw new ApiError(403, 'WRONG_GATE', 'ეს შესასვლელი არ არის დაშვებული ამ ბილეთისთვის');
  }

  const admissionId = `adm_${safeDocId(idem)}`;
  try {
    const result = await runTransaction(db(), async (tx) => {
      // both reads in one round trip
      const [existing, snap] = await Promise.all([tx.get(ref(C.admissions, admissionId)), tx.get(ref(C.passes, passId))]);
      if (existing.exists()) return { idempotentReplay: true, zoneOnly: false, transaction: { id: existing.id, ...existing.data() }, eventId };
      if (!snap.exists()) throw new ApiError(404, 'INVALID', 'ბილეთი ვერ მოიძებნა');
      const p = snap.data();
      if (p.status !== 'active') throw new ApiError(409, 'REVOKED', 'ბილეთი გაუქმებულია ან არააქტიურია');
      const used = Number(p.used_admissions || 0);
      const allowed = Number(p.allowed_admissions || 1);
      const reentry = used >= allowed && Boolean(p.allow_reentry) && Boolean(body.isReentry);
      if (!reentry && used + count > allowed) {
        throw new ApiError(409, 'ALREADY_USED', 'ბილეთი უკვე გამოყენებულია ან დარჩენილი რაოდენობა არასაკმარისია');
      }
      const now = nowIso();
      const recorded = reentry ? 0 : count;
      if (!reentry) {
        tx.update(ref(C.passes, passId), { used_admissions: used + count, used: true, last_entry_at: now, last_gate_id: scoped.gate?.id ?? null, updated_at: now });
      } else {
        tx.update(ref(C.passes, passId), { last_entry_at: now, last_gate_id: scoped.gate?.id ?? null, updated_at: now });
      }
      const adm = {
        event_id: eventId, pass_id: passId, guest_id: p.guest_id ?? null, guest_name: guest?.full_name || p.holder_name || null,
        ticket_number: p.ticket_number, category_id: p.category_id, category_name: cat?.name || '',
        operator_user_id: u.id, operator_name: u.fullName, gate_id: scoped.gate?.id ?? null, gate_name: scoped.gate?.name || null,
        zone_id: targetZoneId, zone_name: zoneName, method, action_type: 'admit', people_count: recorded,
        idempotency_key: idem, status: 'committed', notes: String(body.notes || (reentry ? 'Re-entry permitted' : '')),
        created_at: now, hour_key: now.slice(0, 13),
      };
      tx.set(ref(C.admissions, admissionId), adm);
      return { idempotentReplay: false, zoneOnly: false, transaction: { id: admissionId, ...adm }, pass: { id: passId, ...p, used_admissions: used + recorded }, eventId };
    });
    recentPasses.delete(passId);
    return result;
  } catch (err) {
    recentPasses.delete(passId);
    if (err instanceof ApiError && err.code === 'ALREADY_USED') {
      await logAttempt(u, eventId, { pass_id: passId, ticket_number: passRow.ticket_number, result_code: 'ALREADY_USED', message: 'დაშვების ლიმიტი ამოწურულია', gate_id: scoped.gate?.id ?? null, zone_id: targetZoneId });
    }
    throw err;
  }
}

/** Guest-list entry without QR: uses the guest's pass, or creates a list-entry pass on the fly. */
export async function manualGuest(eventId: string, body: Row) {
  const u = await requirePerm('checkin:manual');
  await assertEventAccess(u, eventId);
  const g = await getRow(C.guests, String(body.guestId || ''));
  if (!g || g.event_id !== eventId) throw new ApiError(404, 'GUEST_NOT_FOUND', 'სტუმარი ვერ მოიძებნა');
  const passes = (await listRows(C.passes, where('guest_id', '==', g.id), where('status', '==', 'active')))
    .filter((p) => p.event_id === eventId)
    .sort((a, b) => (Number(b.allowed_admissions) - Number(b.used_admissions)) - (Number(a.allowed_admissions) - Number(a.used_admissions)));
  let passId = passes[0]?.id as string | undefined;
  if (!passId) {
    const list = g.guest_list_id ? await getRow(C.guestLists, g.guest_list_id) : null;
    let categoryId = g.category_id || list?.default_category_id;
    if (!categoryId) categoryId = (await byEvent(C.categories, eventId, where('is_active', '==', 1), limit(1)))[0]?.id;
    if (!categoryId) throw new ApiError(400, 'NO_CATEGORY', 'ღონისძიებას არ აქვს აქტიური ბილეთის კატეგორია');
    passId = genId('pass');
    const doc = await newPassDoc({
      eventId, categoryId, guestId: g.id, guestListId: g.guest_list_id ?? null, holderName: g.full_name, passType: 'manual_list_entry',
      allowed: Math.max(1, Number(g.allowed_attendees || 1)), allowReentry: false, templateId: null, issuedBy: u.id, prefix: 'EF-MAN',
    });
    const id = passId;
    await commitInChunks([(b) => b.set(ref(C.passes, id), doc)]);
  }
  return admit({
    passId, gateId: body.gateId ?? null, zoneId: body.zoneId ?? null, method: 'manual', peopleCount: body.peopleCount ?? 1,
    idempotencyKey: body.idempotencyKey, notes: body.notes || 'Manual guest-list admission',
  });
}

export async function reverse(eventId: string, body: Row) {
  const u = await requirePerm('checkin:reverse');
  await assertEventAccess(u, eventId);
  const txId = String(body.transactionId || '');
  const reason = String(body.reason || '').trim();
  if (!txId || reason.length < 2) throw new ApiError(400, 'VALIDATION', 'მიუთითეთ გაუქმების მიზეზი');
  const result = await runTransaction(db(), async (tx) => {
    const aSnap = await tx.get(ref(C.admissions, txId));
    if (!aSnap.exists() || aSnap.data().event_id !== eventId) throw new ApiError(404, 'TX_NOT_FOUND', 'შესვლის ჩანაწერი ვერ მოიძებნა');
    const a = aSnap.data();
    if (a.action_type !== 'admit' || a.status !== 'committed') throw new ApiError(409, 'ALREADY_REVERSED', 'ეს შესვლა უკვე გაუქმებულია');
    const pSnap = await tx.get(ref(C.passes, a.pass_id));
    tx.update(ref(C.admissions, txId), { status: 'reversed', reversed_at: nowIso(), reversed_by: u.id, reversal_reason: reason });
    const people = Number(a.people_count || 0);
    if (pSnap.exists() && people > 0) {
      const newUsed = Math.max(0, Number(pSnap.data().used_admissions || 0) - people);
      tx.update(ref(C.passes, a.pass_id), { used_admissions: newUsed, used: newUsed > 0, updated_at: nowIso() });
    }
    return { reversalId: `rev_${txId}`, reversedTransactionId: txId, restoredCount: people };
  });
  await commitInChunks([auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'ADMISSION_REVERSED', targetType: 'admission_transaction', targetId: txId, after: { reason } })]);
  invalidateStats(eventId);
  return result;
}

export async function logs(eventId: string, params?: URLSearchParams) {
  const u = await requirePerm('checkin:view_logs');
  await assertEventAccess(u, eventId);
  const own: QueryConstraint[] = u.orgRoleCode === 'door_staff' ? [where('operator_user_id', '==', u.id)] : [];
  // the scanner only shows the last few entries: read just those
  if (params?.get('recent')) {
    const n = Math.min(50, Math.max(1, Number(params.get('recent'))));
    return { admissions: await listNewest(C.admissions, [where('event_id', '==', eventId), ...own], 'created_at', n), scanAttempts: [], zoneLogs: [] };
  }
  const [admissions, scanAttempts, zoneLogs] = await Promise.all([
    listNewest(C.admissions, [where('event_id', '==', eventId), ...own], 'created_at', 300),
    listNewest(C.scanAttempts, [where('event_id', '==', eventId), ...own], 'created_at', 200),
    listNewest(C.zoneLogs, [where('event_id', '==', eventId)], 'created_at', 200),
  ]);
  return { admissions, scanAttempts, zoneLogs };
}

export async function auditLogs(eventId: string) {
  const u = await requirePerm('audit:view');
  await assertEventAccess(u, eventId);
  const rows = await listNewest(C.audit, [where('event_id', '==', eventId)], 'created_at', 300);
  const actors = await getMany(C.members, rows.map((r) => r.actor_user_id));
  return { auditLogs: rows.map((r) => ({ ...r, actor_name: actors.get(r.actor_user_id)?.full_name || null, actor_email: actors.get(r.actor_user_id)?.email || null })) };
}


/**
 * Door scanner, one step: find the code, check it and record the entry.
 * Returns ADMITTED (green) or the reason it was refused (red). No second
 * request and no button press — the entry is confirmed automatically.
 * The entry itself is a Firestore transaction, so a code can never be used
 * more often than it allows, even if two phones scan it at the same moment.
 */
export async function scanAndAdmit(body: Row) {
  const u = await requireUser();
  const code = String(body.code || '').trim();
  if (!code) throw new ApiError(400, 'VALIDATION', 'კოდი ცარიელია');
  const isZone = Boolean(body.isZoneCheckpoint);
  const pass = await findPassByCode(code);
  if (!pass) {
    if (body.hintEventId) void logAttempt(u, String(body.hintEventId), { raw_token_prefix: code.slice(0, 12), result_code: 'INVALID', message: 'არავალიდური QR კოდი', pass_id: null, gate_id: body.gateId ?? null, zone_id: null });
    const m = statusMessages('INVALID');
    return { status: 'INVALID', admitted: false, messageKa: m.ka, messageEn: m.en };
  }
  const eventId = String(pass.event_id);
  await ensureCheckinAccess(u, eventId, isZone);
  // The phone resends a scan (same scanId) when the answer was lost on a bad
  // connection. If that scan was already recorded, it is the same entry: green.
  const scanId = String(body.scanId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  const idem = scanId ? `scan_${pass.id}_${scanId}` : `scan_${pass.id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const [replay, event, cat] = await Promise.all([
    scanId && !isZone ? getRow(C.admissions, `adm_${safeDocId(idem)}`) : Promise.resolve(null),
    cachedRow(C.events, eventId),
    cachedRow(C.categories, pass.category_id),
  ]);
  const scoped = await scopedGateZone(eventId, body.gateId, body.zoneId);
  const targetZoneId = scoped.zone?.id || (scoped.gate?.zone_id ?? null);
  const info = {
    event: { id: eventId, name: event?.name || '' },
    pass: {
      id: pass.id,
      ticketNumber: String(pass.ticket_number),
      categoryName: String(cat?.name || ''),
      categoryColor: String(cat?.color || '#4F46E5'),
      guestName: pass.holder_name || null,
      allowedAdmissions: Number(pass.allowed_admissions || 1),
      usedAdmissions: Number(pass.used_admissions || 0),
      lastEntryAt: pass.last_entry_at || null,
    },
  };
  if (replay && replay.status === 'committed') {
    return {
      status: 'ADMITTED', admitted: true, zoneOnly: false, replay: true,
      messageKa: 'შესვლა დადასტურებულია', messageEn: 'Entry confirmed', ...info,
    };
  }
  const evaluation = evaluateScanAccess({
    passExists: true, passEventId: eventId, selectedEventId: eventId, passStatus: pass.status, credentialActive: pass.status === 'active',
    allowedAdmissions: Number(pass.allowed_admissions), usedAdmissions: Number(pass.used_admissions), allowReentry: Boolean(pass.allow_reentry),
    validFrom: cat?.valid_from || null, validUntil: cat?.valid_until || null,
    allowedGateIds: isZone ? null : allowedGatesFor(cat), selectedGateId: isZone ? null : scoped.gate?.id ?? null,
    allowedZoneIds: allowedZonesFor(pass, cat), selectedZoneId: targetZoneId, isZoneCheckpoint: isZone,
  });
  if (!evaluation.canAdmit) {
    const m = statusMessages(evaluation.status);
    void logAttempt(u, eventId, { raw_token_prefix: code.slice(0, 12), result_code: evaluation.status, message: m.ka, pass_id: pass.id, ticket_number: pass.ticket_number, gate_id: scoped.gate?.id ?? null, zone_id: targetZoneId });
    return { status: evaluation.status, admitted: false, canReenter: evaluation.canReenter, messageKa: m.ka, messageEn: m.en, ...info };
  }
  recentPasses.set(pass.id, { at: Date.now(), row: pass });
  try {
    const res = await admit({
      passId: pass.id, gateId: scoped.gate?.id ?? null, zoneId: isZone ? targetZoneId : null, method: 'qr', peopleCount: 1,
      idempotencyKey: idem, isZoneCheckpoint: isZone,
      zoneDirection: body.zoneDirection,
    });
    return {
      status: 'ADMITTED', admitted: true, zoneOnly: Boolean((res as Row).zoneOnly),
      messageKa: isZone ? 'ზონაში შესვლა დადასტურებულია' : 'შესვლა დადასტურებულია', messageEn: isZone ? 'Zone access granted' : 'Entry confirmed',
      ...info,
      pass: { ...info.pass, usedAdmissions: info.pass.usedAdmissions + (isZone ? 0 : 1) },
    };
  } catch (err) {
    if (err instanceof ApiError && ['ALREADY_USED', 'REVOKED', 'WRONG_ZONE', 'WRONG_GATE'].includes(err.code)) {
      const m = statusMessages(err.code as ScanStatusCode);
      return { status: err.code, admitted: false, messageKa: m.ka, messageEn: m.en, ...info };
    }
    throw err;
  }
}
