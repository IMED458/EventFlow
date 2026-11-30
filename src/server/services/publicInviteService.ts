import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { normalizeSearchText } from '../../lib/domain';
import { writeAuditLog } from '../audit';
import { createQrCredentialPayload, decryptQrToken, generateId, hashToken } from '../crypto';
import { runInTransaction } from '../db';
import { CheckinError } from './checkinService';

// ---------------------------------------------------------------------------
// Public Invitation Registration
//
// Invitations are stored as regular `passes` (one admission each) linked to an
// `invitation_registrations` row, so the existing QR credentials, designs,
// revocation, scanner and reports all work with them unchanged.
// Capacity = passes in the event's invitation category with status 'active'
// (Active + Used). Revoked passes free their seat but stay in history.
// ---------------------------------------------------------------------------

export type InviteLinkStatus = 'active' | 'paused' | 'closed';
export type PublicAvailability = 'open' | 'paused' | 'closed' | 'full' | 'not_started' | 'ended' | 'disabled';

const OTP_TTL_MS = 5 * 60_000;
const OTP_MAX_ATTEMPTS = 5;
const GUEST_SESSION_TTL_MS = 30 * 24 * 60 * 60_000;

export interface EventInviteRow {
  id: string;
  organization_id: string;
  name: string;
  description: string;
  cover_image_url: string;
  venue_name: string;
  location: string;
  start_at: string;
  end_at: string;
  invite_enabled: number;
  invite_token: string | null;
  invite_template_id: string | null;
  invite_category_id: string | null;
  invite_total_limit: number;
  invite_max_per_phone: number;
  invite_reg_start: string | null;
  invite_reg_deadline: string | null;
  invite_status: InviteLinkStatus;
  invite_sms_required: number;
}

export function newInviteToken(): string {
  // 12 chars of base62-ish randomness (~71 bits); unguessable but short enough to share.
  return crypto.randomBytes(9).toString('base64url');
}

export function getEventByInviteToken(db: DatabaseSync, token: string): EventInviteRow | undefined {
  if (!token || token.length > 64) return undefined;
  return db.prepare('SELECT * FROM events WHERE invite_token = ?').get(token) as EventInviteRow | undefined;
}

export function getEventInviteRow(db: DatabaseSync, eventId: string): EventInviteRow | undefined {
  return db.prepare('SELECT * FROM events WHERE id = ?').get(eventId) as EventInviteRow | undefined;
}

export function countAllocated(db: DatabaseSync, ev: EventInviteRow): number {
  if (!ev.invite_category_id) return 0;
  const row = db
    .prepare(`SELECT COUNT(*) as cnt FROM passes WHERE category_id = ? AND status = 'active'`)
    .get(ev.invite_category_id) as { cnt: number };
  return Number(row.cnt);
}

export function getInviteStats(db: DatabaseSync, ev: EventInviteRow) {
  const regRow = db
    .prepare(`
      SELECT COUNT(*) as registrations,
             COUNT(CASE WHEN status = 'blocked' THEN 1 END) as blocked,
             COUNT(CASE WHEN phone_verified_at IS NOT NULL THEN 1 END) as verified
      FROM invitation_registrations WHERE event_id = ?
    `)
    .get(ev.id) as Record<string, number>;
  const passRow = db
    .prepare(`
      SELECT
        COUNT(CASE WHEN status = 'active' THEN 1 END) as issued,
        COUNT(CASE WHEN status = 'active' AND used_admissions >= allowed_admissions THEN 1 END) as used,
        COUNT(CASE WHEN status = 'active' AND used_admissions < allowed_admissions THEN 1 END) as active,
        COUNT(CASE WHEN status = 'revoked' THEN 1 END) as revoked
      FROM passes WHERE event_id = ? AND registration_id IS NOT NULL
    `)
    .get(ev.id) as Record<string, number>;
  const allocated = countAllocated(db, ev);
  const total = Number(ev.invite_total_limit || 0);
  return {
    totalLimit: total,
    registrations: Number(regRow.registrations || 0),
    verifiedRegistrations: Number(regRow.verified || 0),
    blockedRegistrations: Number(regRow.blocked || 0),
    issued: Number(passRow.issued || 0),
    active: Number(passRow.active || 0),
    used: Number(passRow.used || 0),
    revoked: Number(passRow.revoked || 0),
    allocated,
    available: Math.max(0, total - allocated),
    allocatedPercent: total > 0 ? Math.round((allocated / total) * 1000) / 10 : 0,
  };
}

export function computeAvailability(db: DatabaseSync, ev: EventInviteRow, now = new Date()): PublicAvailability {
  if (ev.invite_enabled !== 1 || !ev.invite_token) return 'disabled';
  if (ev.invite_status === 'closed') return 'closed';
  if (ev.invite_status === 'paused') return 'paused';
  if (ev.invite_reg_start && new Date(ev.invite_reg_start) > now) return 'not_started';
  if (ev.invite_reg_deadline && new Date(ev.invite_reg_deadline) < now) return 'ended';
  if (countAllocated(db, ev) >= Number(ev.invite_total_limit || 0)) return 'full';
  return 'open';
}

/** Creates (or refreshes) the dedicated category that holds this event's invitations. */
export function ensureInviteCategory(db: DatabaseSync, ev: EventInviteRow, templateId: string | null, totalLimit: number): string {
  if (ev.invite_category_id) {
    const exists = db.prepare('SELECT id FROM ticket_categories WHERE id = ?').get(ev.invite_category_id);
    if (exists) {
      db.prepare('UPDATE ticket_categories SET total_quantity = ?, template_id = COALESCE(?, template_id), is_active = 1 WHERE id = ?')
        .run(totalLimit, templateId, ev.invite_category_id);
      return ev.invite_category_id;
    }
  }
  // Inherit gates/zones from the general/regular invitation category so the scanner accepts it at the main gate.
  const base = db
    .prepare(`
      SELECT allowed_gate_ids_json, allowed_zone_ids_json FROM ticket_categories
      WHERE event_id = ? AND LOWER(name) NOT LIKE '%vip%' AND LOWER(name) NOT LIKE '%backstage%'
      ORDER BY CASE WHEN LOWER(name) LIKE '%invitation%' THEN 0 ELSE 1 END, created_at
      LIMIT 1
    `)
    .get(ev.id) as { allowed_gate_ids_json: string; allowed_zone_ids_json: string } | undefined;
  const catId = generateId('cat');
  db.prepare(`
    INSERT INTO ticket_categories (
      id, event_id, name, color, description, total_quantity, issued_quantity,
      price_gel, max_admissions_per_pass, allow_reentry, allowed_gate_ids_json,
      allowed_zone_ids_json, template_id, is_active
    ) VALUES (?, ?, 'Public Invitation', '#7C3AED', 'საჯარო ლინკით რეგისტრირებული მოსაწვევები', ?, 0, 0, 1, 0, ?, ?, ?, 1)
  `).run(
    catId,
    ev.id,
    totalLimit,
    base?.allowed_gate_ids_json || '[]',
    base?.allowed_zone_ids_json || '[]',
    templateId
  );
  return catId;
}

// --- issuing ---------------------------------------------------------------

function issueInvitationPasses(
  db: DatabaseSync,
  ev: EventInviteRow,
  reg: { id: string; guest_id: string | null },
  quantity: number,
  source: 'automatic' | 'admin',
  actorUserId: string | null
) {
  if (!ev.invite_category_id) throw new CheckinError(409, 'NOT_CONFIGURED', 'Invitation registration is not configured');
  const insertPass = db.prepare(`
    INSERT INTO passes (
      id, event_id, category_id, guest_id, guest_list_id, ticket_number,
      pass_type, status, allowed_admissions, used_admissions, allow_reentry,
      template_id, issued_by, notes, registration_id, issue_source
    ) VALUES (?, ?, ?, ?, NULL, ?, 'named_invitation', 'active', 1, 0, 0, ?, ?, '', ?, ?)
  `);
  const insertQr = db.prepare(`
    INSERT INTO qr_credentials (id, pass_id, event_id, token_hash, token_ciphertext, token_prefix, is_active)
    VALUES (?, ?, ?, ?, ?, ?, 1)
  `);
  const ids: string[] = [];
  for (let i = 0; i < quantity; i++) {
    const passId = generateId('pass');
    const ticketNumber = `INV-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    insertPass.run(passId, ev.id, ev.invite_category_id, reg.guest_id, ticketNumber, ev.invite_template_id, actorUserId, reg.id, source);
    const qr = createQrCredentialPayload(ev.id, passId);
    insertQr.run(generateId('qr'), passId, ev.id, qr.tokenHash, qr.tokenCiphertext, qr.tokenPrefix);
    ids.push(passId);
  }
  syncCategoryIssued(db, ev.invite_category_id);
  return ids;
}

function syncCategoryIssued(db: DatabaseSync, categoryId: string) {
  db.prepare(`
    UPDATE ticket_categories
    SET issued_quantity = (SELECT COUNT(*) FROM passes WHERE category_id = ? AND status = 'active')
    WHERE id = ?
  `).run(categoryId, categoryId);
}

function createGuestRow(db: DatabaseSync, ev: EventInviteRow, firstName: string, lastName: string, phone: string): string {
  const guestId = generateId('gst');
  const fullName = `${firstName} ${lastName}`.trim();
  db.prepare(`
    INSERT INTO guests (id, organization_id, event_id, first_name, last_name, full_name, normalized_search, phone, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Public invitation')
  `).run(guestId, ev.organization_id, ev.id, firstName, lastName, fullName, normalizeSearchText(`${fullName} ${phone}`), phone);
  return guestId;
}

function ensureCapacity(db: DatabaseSync, ev: EventInviteRow, quantity: number) {
  const allocated = countAllocated(db, ev);
  const available = Math.max(0, Number(ev.invite_total_limit || 0) - allocated);
  if (available <= 0) {
    throw new CheckinError(409, 'CAPACITY_FULL', 'Registration is now closed. All available invitations have been claimed.', { available: 0 });
  }
  if (quantity > available) {
    throw new CheckinError(409, 'QUANTITY_UNAVAILABLE', `Only ${available} invitation(s) are still available.`, { available });
  }
}

export interface ClaimResult {
  registrationId: string;
  alreadyRegistered: boolean;
  preassigned: boolean;
  created: number;
}

/**
 * Called only after the phone number has been verified (or when the event does
 * not require SMS). Runs in one IMMEDIATE transaction; the UNIQUE(event, phone)
 * index is the last line of defence against concurrent duplicates.
 */
export function claimInvitations(
  db: DatabaseSync,
  ev: EventInviteRow,
  input: { firstName: string; lastName: string; phone: string; quantity: number; verified: boolean; lookupOnly?: boolean }
): ClaimResult {
  return runInTransaction(db, () => {
    const fresh = getEventInviteRow(db, ev.id)!;
    const existing = db
      .prepare('SELECT * FROM invitation_registrations WHERE event_id = ? AND phone_normalized = ?')
      .get(fresh.id, input.phone) as Record<string, unknown> | undefined;

    if (existing) {
      const preassigned = existing.source === 'admin' && !existing.phone_verified_at;
      if (input.verified && !existing.phone_verified_at) {
        db.prepare(`UPDATE invitation_registrations SET phone_verified_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`)
          .run(String(existing.id));
      }
      return { registrationId: String(existing.id), alreadyRegistered: !preassigned, preassigned, created: 0 };
    }

    if (input.lookupOnly) {
      throw new CheckinError(404, 'NOT_REGISTERED', 'No invitations are registered for this number.');
    }
    const availability = computeAvailability(db, fresh);
    if (availability === 'full') {
      throw new CheckinError(409, 'CAPACITY_FULL', 'Registration is now closed. All available invitations have been claimed.', { available: 0 });
    }
    if (availability !== 'open') {
      throw new CheckinError(403, `REGISTRATION_${availability.toUpperCase()}`, 'Registration is not open for new guests.');
    }
    const maxPer = Math.max(1, Number(fresh.invite_max_per_phone || 1));
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > maxPer) {
      throw new CheckinError(400, 'INVALID_QUANTITY', `Choose between 1 and ${maxPer} invitations.`);
    }
    ensureCapacity(db, fresh, input.quantity);

    const guestId = createGuestRow(db, fresh, input.firstName, input.lastName, input.phone);
    const regId = generateId('ireg');
    db.prepare(`
      INSERT INTO invitation_registrations (
        id, event_id, guest_id, first_name, last_name, phone_normalized, phone_verified_at,
        initial_requested_quantity, status, source
      ) VALUES (?, ?, ?, ?, ?, ?, ${input.verified ? "datetime('now')" : 'NULL'}, ?, 'active', 'public')
    `).run(regId, fresh.id, guestId, input.firstName, input.lastName, input.phone, input.quantity);

    issueInvitationPasses(db, fresh, { id: regId, guest_id: guestId }, input.quantity, 'automatic', null);

    writeAuditLog(db, {
      organizationId: fresh.organization_id,
      eventId: fresh.id,
      action: 'INVITE_REGISTERED',
      targetType: 'invitation_registration',
      targetId: regId,
      after: { quantity: input.quantity, verified: input.verified },
    });
    return { registrationId: regId, alreadyRegistered: false, preassigned: false, created: input.quantity };
  });
}

// --- OTP -------------------------------------------------------------------

function hashOtp(verificationId: string, code: string) {
  return hashToken(`otp:${verificationId}:${code}`);
}

export function createPhoneVerification(
  db: DatabaseSync,
  params: { eventId: string; phone: string; payload: Record<string, unknown>; ip: string }
) {
  const id = generateId('pv');
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  db.prepare(`
    INSERT INTO phone_verifications (id, event_id, phone_normalized, code_hash, payload_json, max_attempts, expires_at, ip_address)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    params.eventId,
    params.phone,
    hashOtp(id, code),
    JSON.stringify(params.payload),
    OTP_MAX_ATTEMPTS,
    new Date(Date.now() + OTP_TTL_MS).toISOString(),
    params.ip
  );
  return { id, code };
}

export function checkPhoneVerification(db: DatabaseSync, eventId: string, verificationId: string, code: string) {
  return runInTransaction(db, () => {
    const row = db
      .prepare('SELECT * FROM phone_verifications WHERE id = ? AND event_id = ?')
      .get(verificationId, eventId) as Record<string, unknown> | undefined;
    if (!row) throw new CheckinError(404, 'OTP_NOT_FOUND', 'Verification request not found. Request a new code.');
    if (row.verified_at) throw new CheckinError(409, 'OTP_USED', 'This code was already used. Request a new code.');
    if (new Date(String(row.expires_at)) < new Date()) throw new CheckinError(410, 'OTP_EXPIRED', 'The code has expired. Request a new code.');
    if (Number(row.attempts) >= Number(row.max_attempts)) {
      throw new CheckinError(429, 'OTP_LOCKED', 'Too many wrong attempts. Request a new code.');
    }
    const expected = Buffer.from(String(row.code_hash));
    const actual = Buffer.from(hashOtp(verificationId, String(code).trim()));
    const ok = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    if (!ok) {
      db.prepare('UPDATE phone_verifications SET attempts = attempts + 1 WHERE id = ?').run(verificationId);
      const left = Number(row.max_attempts) - Number(row.attempts) - 1;
      throw new CheckinError(400, 'OTP_INVALID', `Incorrect code. ${Math.max(0, left)} attempt(s) left.`, { attemptsLeft: Math.max(0, left) });
    }
    db.prepare(`UPDATE phone_verifications SET verified_at = datetime('now') WHERE id = ?`).run(verificationId);
    return {
      phone: String(row.phone_normalized),
      payload: JSON.parse(String(row.payload_json || '{}')) as { firstName: string; lastName: string; quantity: number; lookupOnly?: boolean },
    };
  });
}

// --- guest sessions ----------------------------------------------------------

export function createGuestSession(db: DatabaseSync, eventId: string, registrationId: string): string {
  const raw = crypto.randomBytes(32).toString('base64url');
  db.prepare(`INSERT INTO invite_guest_sessions (id, event_id, registration_id, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)`)
    .run(generateId('igs'), eventId, registrationId, hashToken(`igs:${raw}`), new Date(Date.now() + GUEST_SESSION_TTL_MS).toISOString());
  return raw;
}

export function resolveGuestSession(db: DatabaseSync, eventId: string, raw: string): string | null {
  if (!raw) return null;
  const row = db
    .prepare('SELECT registration_id, expires_at FROM invite_guest_sessions WHERE token_hash = ? AND event_id = ?')
    .get(hashToken(`igs:${raw}`), eventId) as { registration_id: string; expires_at: string } | undefined;
  if (!row || new Date(row.expires_at) < new Date()) return null;
  return row.registration_id;
}

// --- views -----------------------------------------------------------------

export function passDisplayStatus(p: { status: string; used_admissions: number; allowed_admissions: number }, eventEnd: string) {
  if (p.status === 'revoked' || p.status === 'voided') return 'revoked';
  if (Number(p.used_admissions) >= Number(p.allowed_admissions)) return 'used';
  if (p.status === 'expired' || (eventEnd && new Date(eventEnd) < new Date())) return 'expired';
  return 'active';
}

/** Full pass list for a registration. QR tokens are included only when `withQr` is set. */
export function listRegistrationPasses(db: DatabaseSync, ev: EventInviteRow, registrationId: string, withQr: boolean) {
  const rows = db
    .prepare(`
      SELECT p.id, p.ticket_number, p.status, p.allowed_admissions, p.used_admissions, p.issued_at,
             p.revoked_at, p.revoked_reason, p.issue_source, p.template_id, u.full_name as revoked_by_name,
             (SELECT MAX(created_at) FROM admission_transactions at WHERE at.pass_id = p.id AND at.action_type = 'admit' AND at.status = 'committed') as used_at,
             (SELECT token_ciphertext FROM qr_credentials qc WHERE qc.pass_id = p.id AND qc.is_active = 1 ORDER BY created_at DESC LIMIT 1) as token_ciphertext
      FROM passes p
      LEFT JOIN users u ON u.id = p.revoked_by
      WHERE p.registration_id = ? AND p.event_id = ?
      ORDER BY p.issued_at, p.ticket_number
    `)
    .all(registrationId, ev.id) as Array<Record<string, any>>;
  return rows.map((r, index) => {
    const status = passDisplayStatus(r as any, ev.end_at);
    let qrToken: string | null = null;
    if (withQr && status !== 'revoked' && r.token_ciphertext) {
      try {
        qrToken = decryptQrToken(String(r.token_ciphertext));
      } catch {
        qrToken = null;
      }
    }
    return {
      id: String(r.id),
      number: index + 1,
      ticketNumber: String(r.ticket_number),
      status,
      source: String(r.issue_source || 'automatic'),
      issuedAt: String(r.issued_at),
      usedAt: r.used_at ? String(r.used_at) : null,
      revokedAt: r.revoked_at ? String(r.revoked_at) : null,
      revokedReason: r.revoked_reason ? String(r.revoked_reason) : null,
      revokedBy: r.revoked_by_name ? String(r.revoked_by_name) : null,
      templateId: r.template_id ? String(r.template_id) : null,
      qrToken,
    };
  });
}

// --- admin actions -----------------------------------------------------------

type Actor = { organizationId: string; userId: string };

function loadRegistration(db: DatabaseSync, eventId: string, regId: string) {
  const reg = db
    .prepare('SELECT * FROM invitation_registrations WHERE id = ? AND event_id = ?')
    .get(regId, eventId) as Record<string, any> | undefined;
  if (!reg) throw new CheckinError(404, 'REGISTRATION_NOT_FOUND', 'Registration not found');
  return reg;
}

/** Admin pre-assigns invitations to a phone that has not registered yet (or adds to an existing one). */
export function adminCreateRegistration(
  db: DatabaseSync,
  eventId: string,
  actor: Actor,
  input: { firstName: string; lastName: string; phone: string; quantity: number }
) {
  return runInTransaction(db, () => {
    const ev = getEventInviteRow(db, eventId)!;
    if (!ev.invite_category_id) throw new CheckinError(409, 'NOT_CONFIGURED', 'Enable public invitations first');
    const dup = db.prepare('SELECT id FROM invitation_registrations WHERE event_id = ? AND phone_normalized = ?').get(eventId, input.phone);
    if (dup) throw new CheckinError(409, 'PHONE_EXISTS', 'This phone number is already registered for this event');
    ensureCapacity(db, ev, input.quantity);
    const guestId = createGuestRow(db, ev, input.firstName, input.lastName, input.phone);
    const regId = generateId('ireg');
    db.prepare(`
      INSERT INTO invitation_registrations (id, event_id, guest_id, first_name, last_name, phone_normalized,
        initial_requested_quantity, status, source, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 'admin', ?)
    `).run(regId, eventId, guestId, input.firstName, input.lastName, input.phone, input.quantity, actor.userId);
    issueInvitationPasses(db, ev, { id: regId, guest_id: guestId }, input.quantity, 'admin', actor.userId);
    writeAuditLog(db, {
      organizationId: actor.organizationId, eventId, actorUserId: actor.userId,
      action: 'INVITE_PREASSIGNED', targetType: 'invitation_registration', targetId: regId,
      after: { quantity: input.quantity },
    });
    return { registrationId: regId };
  });
}

/** Admin adds invitations. May exceed the per-phone limit, never the event total. */
export function adminAddInvitations(db: DatabaseSync, eventId: string, regId: string, actor: Actor, quantity: number) {
  return runInTransaction(db, () => {
    const ev = getEventInviteRow(db, eventId)!;
    const reg = loadRegistration(db, eventId, regId);
    ensureCapacity(db, ev, quantity);
    const before = activeCount(db, regId);
    issueInvitationPasses(db, ev, { id: regId, guest_id: reg.guest_id }, quantity, 'admin', actor.userId);
    db.prepare(`UPDATE invitation_registrations SET updated_at = datetime('now') WHERE id = ?`).run(regId);
    writeAuditLog(db, {
      organizationId: actor.organizationId, eventId, actorUserId: actor.userId,
      action: 'INVITES_ADDED', targetType: 'invitation_registration', targetId: regId,
      before: { active: before }, after: { active: before + quantity, added: quantity },
    });
    return { added: quantity };
  });
}

function activeCount(db: DatabaseSync, regId: string): number {
  return Number((db.prepare(`SELECT COUNT(*) as c FROM passes WHERE registration_id = ? AND status = 'active'`).get(regId) as { c: number }).c);
}

function revokePassRow(db: DatabaseSync, passId: string, actorUserId: string, reason: string) {
  db.prepare(`UPDATE passes SET status = 'revoked', revoked_at = datetime('now'), revoked_reason = ?, revoked_by = ? WHERE id = ?`)
    .run(reason, actorUserId, passId);
  db.prepare('UPDATE qr_credentials SET is_active = 0 WHERE pass_id = ?').run(passId);
}

export function adminRevokeInvitation(db: DatabaseSync, eventId: string, passId: string, actor: Actor, reason: string) {
  return runInTransaction(db, () => {
    const pass = db.prepare('SELECT * FROM passes WHERE id = ? AND event_id = ?').get(passId, eventId) as Record<string, any> | undefined;
    if (!pass) throw new CheckinError(404, 'PASS_NOT_FOUND', 'Invitation not found');
    if (pass.status === 'revoked') return { ok: true };
    revokePassRow(db, passId, actor.userId, reason || 'Cancelled by the organizer');
    syncCategoryIssued(db, String(pass.category_id));
    writeAuditLog(db, {
      organizationId: actor.organizationId, eventId, actorUserId: actor.userId,
      action: 'INVITE_REVOKED', targetType: 'pass', targetId: passId,
      before: { status: pass.status, registrationId: pass.registration_id }, after: { status: 'revoked', reason },
    });
    return { ok: true };
  });
}

/** Re-activates a revoked invitation that was never used. The original QR becomes valid again. */
export function adminReactivateInvitation(db: DatabaseSync, eventId: string, passId: string, actor: Actor) {
  return runInTransaction(db, () => {
    const ev = getEventInviteRow(db, eventId)!;
    const pass = db.prepare('SELECT * FROM passes WHERE id = ? AND event_id = ?').get(passId, eventId) as Record<string, any> | undefined;
    if (!pass) throw new CheckinError(404, 'PASS_NOT_FOUND', 'Invitation not found');
    if (pass.status !== 'revoked') return { ok: true };
    if (Number(pass.used_admissions) > 0) throw new CheckinError(409, 'PASS_USED', 'A used invitation cannot be re-activated');
    if (String(pass.category_id) === ev.invite_category_id) ensureCapacity(db, ev, 1);
    db.prepare(`UPDATE passes SET status = 'active', revoked_at = NULL, revoked_reason = NULL, revoked_by = NULL WHERE id = ?`).run(passId);
    const latest = db.prepare('SELECT id FROM qr_credentials WHERE pass_id = ? ORDER BY created_at DESC LIMIT 1').get(passId) as { id: string } | undefined;
    if (latest) db.prepare('UPDATE qr_credentials SET is_active = 1 WHERE id = ?').run(latest.id);
    syncCategoryIssued(db, String(pass.category_id));
    writeAuditLog(db, {
      organizationId: actor.organizationId, eventId, actorUserId: actor.userId,
      action: 'INVITE_REACTIVATED', targetType: 'pass', targetId: passId,
      before: { status: 'revoked' }, after: { status: 'active', registrationId: pass.registration_id },
    });
    return { ok: true };
  });
}

export function adminRevokeAll(db: DatabaseSync, eventId: string, regId: string, actor: Actor, reason: string) {
  return runInTransaction(db, () => {
    loadRegistration(db, eventId, regId);
    const passes = db.prepare(`SELECT id, category_id FROM passes WHERE registration_id = ? AND status = 'active'`).all(regId) as Array<{ id: string; category_id: string }>;
    for (const p of passes) revokePassRow(db, p.id, actor.userId, reason || 'Cancelled by the organizer');
    for (const cat of new Set(passes.map((p) => p.category_id))) syncCategoryIssued(db, cat);
    writeAuditLog(db, {
      organizationId: actor.organizationId, eventId, actorUserId: actor.userId,
      action: 'INVITES_REVOKED_ALL', targetType: 'invitation_registration', targetId: regId,
      before: { active: passes.length }, after: { active: 0, reason },
    });
    return { revoked: passes.length };
  });
}

/** Sets the number of valid (active + used) invitations. Lowering revokes newest unused ones first. */
export function adminSetQuantity(db: DatabaseSync, eventId: string, regId: string, actor: Actor, target: number) {
  const current = activeCount(db, regId);
  if (target > current) return adminAddInvitations(db, eventId, regId, actor, target - current);
  if (target === current) return { ok: true };
  return runInTransaction(db, () => {
    loadRegistration(db, eventId, regId);
    const unused = db
      .prepare(`SELECT id, category_id FROM passes WHERE registration_id = ? AND status = 'active' AND used_admissions = 0 ORDER BY issued_at DESC, ticket_number DESC`)
      .all(regId) as Array<{ id: string; category_id: string }>;
    const toRevoke = current - target;
    if (unused.length < toRevoke) {
      throw new CheckinError(409, 'TOO_MANY_USED', `Only ${unused.length} unused invitation(s) can be cancelled`);
    }
    const chosen = unused.slice(0, toRevoke);
    for (const p of chosen) revokePassRow(db, p.id, actor.userId, 'Quantity reduced by the organizer');
    for (const cat of new Set(chosen.map((p) => p.category_id))) syncCategoryIssued(db, cat);
    writeAuditLog(db, {
      organizationId: actor.organizationId, eventId, actorUserId: actor.userId,
      action: 'INVITES_QUANTITY_REDUCED', targetType: 'invitation_registration', targetId: regId,
      before: { active: current }, after: { active: target },
    });
    return { ok: true };
  });
}

export function adminSetBlocked(db: DatabaseSync, eventId: string, regId: string, actor: Actor, blocked: boolean) {
  return runInTransaction(db, () => {
    const reg = loadRegistration(db, eventId, regId);
    const status = blocked ? 'blocked' : 'active';
    db.prepare(`UPDATE invitation_registrations SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(status, regId);
    writeAuditLog(db, {
      organizationId: actor.organizationId, eventId, actorUserId: actor.userId,
      action: blocked ? 'INVITE_GUEST_BLOCKED' : 'INVITE_GUEST_UNBLOCKED', targetType: 'invitation_registration', targetId: regId,
      before: { status: reg.status }, after: { status },
    });
    return { ok: true };
  });
}

export function adminEditRegistration(
  db: DatabaseSync,
  eventId: string,
  regId: string,
  actor: Actor,
  input: { firstName: string; lastName: string; phone: string }
) {
  return runInTransaction(db, () => {
    const reg = loadRegistration(db, eventId, regId);
    if (input.phone !== reg.phone_normalized) {
      const dup = db.prepare('SELECT id FROM invitation_registrations WHERE event_id = ? AND phone_normalized = ? AND id != ?').get(eventId, input.phone, regId);
      if (dup) throw new CheckinError(409, 'PHONE_EXISTS', 'This phone number is already registered for this event');
    }
    const phoneChanged = input.phone !== reg.phone_normalized;
    db.prepare(`
      UPDATE invitation_registrations
      SET first_name = ?, last_name = ?, phone_normalized = ?,
          phone_verified_at = ${phoneChanged ? 'NULL' : 'phone_verified_at'}, updated_at = datetime('now')
      WHERE id = ?
    `).run(input.firstName, input.lastName, input.phone, regId);
    if (phoneChanged) db.prepare('DELETE FROM invite_guest_sessions WHERE registration_id = ?').run(regId);
    if (reg.guest_id) {
      const fullName = `${input.firstName} ${input.lastName}`.trim();
      db.prepare(`UPDATE guests SET first_name = ?, last_name = ?, full_name = ?, phone = ?, normalized_search = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(input.firstName, input.lastName, fullName, input.phone, normalizeSearchText(`${fullName} ${input.phone}`), reg.guest_id);
    }
    writeAuditLog(db, {
      organizationId: actor.organizationId, eventId, actorUserId: actor.userId,
      action: 'INVITE_GUEST_EDITED', targetType: 'invitation_registration', targetId: regId,
      before: { firstName: reg.first_name, lastName: reg.last_name, phoneChanged: false },
      after: { firstName: input.firstName, lastName: input.lastName, phoneChanged },
    });
    return { ok: true };
  });
}

export function getRegistrationHistory(db: DatabaseSync, eventId: string, regId: string) {
  return db
    .prepare(`
      SELECT a.id, a.action, a.before_json, a.after_json, a.created_at, u.full_name as actor_name
      FROM audit_logs a
      LEFT JOIN users u ON u.id = a.actor_user_id
      WHERE a.event_id = ? AND (
        a.target_id = ? OR a.target_id IN (SELECT id FROM passes WHERE registration_id = ?)
      )
      ORDER BY a.created_at DESC
      LIMIT 200
    `)
    .all(eventId, regId, regId);
}
