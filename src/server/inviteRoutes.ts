import express, { Request, Response } from 'express';
import { DatabaseSync } from 'node:sqlite';
import QRCode from 'qrcode';
import { z } from 'zod';
import { maskPhone, normalizePhone } from '../lib/phone';
import { writeAuditLog } from './audit';
import { AuthedRequest, createRequireEventPermission } from './auth';
import { runInTransaction } from './db';
import { sendOtpSms } from './sms';
import { CheckinError } from './services/checkinService';
import {
  EventInviteRow,
  adminAddInvitations,
  adminCreateRegistration,
  adminEditRegistration,
  adminReactivateInvitation,
  adminRevokeAll,
  adminRevokeInvitation,
  adminSetBlocked,
  adminSetQuantity,
  checkPhoneVerification,
  claimInvitations,
  computeAvailability,
  createGuestSession,
  createPhoneVerification,
  ensureInviteCategory,
  getEventByInviteToken,
  getEventInviteRow,
  getInviteStats,
  getRegistrationHistory,
  listRegistrationPasses,
  newInviteToken,
  resolveGuestSession,
} from './services/publicInviteService';

// In-memory sliding-window limiter (per process). Keys cover IP, phone and event.
const hits = new Map<string, number[]>();
function allow(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) {
    hits.set(key, list);
    return false;
  }
  list.push(now);
  hits.set(key, list);
  return true;
}
export function resetInviteRateLimits() {
  hits.clear();
}

function clientIp(req: Request) {
  return String(req.ip || req.socket.remoteAddress || 'unknown');
}

function sendError(res: Response, err: unknown) {
  if (err instanceof CheckinError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code, ...(err.details || {}) });
  }
  throw err;
}

const nameField = z.string().trim().min(1).max(80);

function publicEventView(db: DatabaseSync, ev: EventInviteRow) {
  const stats = getInviteStats(db, ev);
  return {
    name: ev.name,
    description: ev.description,
    coverImageUrl: ev.cover_image_url,
    venueName: ev.venue_name,
    location: ev.location,
    startAt: ev.start_at,
    endAt: ev.end_at,
    availability: computeAvailability(db, ev),
    maxPerPhone: Number(ev.invite_max_per_phone || 1),
    available: stats.available,
    smsRequired: ev.invite_sms_required === 1,
    registrationDeadline: ev.invite_reg_deadline,
    registrationStart: ev.invite_reg_start,
  };
}

function loadTemplate(db: DatabaseSync, templateId: string | null) {
  if (!templateId) return null;
  const tpl = db.prepare('SELECT * FROM invitation_templates WHERE id = ?').get(templateId) as Record<string, unknown> | undefined;
  if (!tpl) return null;
  return {
    ...tpl,
    elements: db.prepare('SELECT * FROM template_elements WHERE template_id = ? ORDER BY z_index ASC').all(templateId),
  };
}

async function guestPassesPayload(db: DatabaseSync, ev: EventInviteRow, registrationId: string) {
  const reg = db.prepare('SELECT * FROM invitation_registrations WHERE id = ?').get(registrationId) as Record<string, any>;
  const passes = listRegistrationPasses(db, ev, registrationId, true);
  const withQr = await Promise.all(
    passes.map(async (p) => ({
      id: p.id,
      number: p.number,
      ticketNumber: p.ticketNumber,
      status: p.status,
      usedAt: p.usedAt,
      revokedAt: p.revokedAt,
      templateId: p.templateId,
      qrDataUrl: p.qrToken ? await QRCode.toDataURL(p.qrToken, { errorCorrectionLevel: 'H', margin: 2, width: 512 }) : null,
    }))
  );
  const templateIds = Array.from(new Set([ev.invite_template_id, ...withQr.map((p) => p.templateId)].filter(Boolean))) as string[];
  return {
    guest: {
      firstName: String(reg.first_name),
      lastName: String(reg.last_name),
      phoneMasked: maskPhone(String(reg.phone_normalized)),
      blocked: reg.status === 'blocked',
    },
    passes: withQr,
    templates: templateIds.map((id) => loadTemplate(db, id)).filter(Boolean),
    defaultTemplateId: ev.invite_template_id,
  };
}

function guestBearer(req: Request): string {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

// ---------------------------------------------------------------------------

export function registerPublicInviteRoutes(router: express.Router, db: DatabaseSync) {
  router.get('/public/invite/:token', (req, res) => {
    if (!allow(`inv-view:${clientIp(req)}`, 120, 60_000)) return res.status(429).json({ error: 'Too many requests', code: 'RATE_LIMITED' });
    const ev = getEventByInviteToken(db, req.params.token);
    if (!ev || ev.invite_enabled !== 1) return res.status(404).json({ error: 'Invitation link not found', code: 'LINK_NOT_FOUND' });
    res.json({ event: publicEventView(db, ev) });
  });

  // Step 1: details → OTP sent (or, without SMS verification, invitations issued directly)
  router.post('/public/invite/:token/start', async (req, res) => {
    const ip = clientIp(req);
    const ev = getEventByInviteToken(db, req.params.token);
    if (!ev || ev.invite_enabled !== 1) return res.status(404).json({ error: 'Invitation link not found', code: 'LINK_NOT_FOUND' });

    // lookup = "show my existing invitations" (phone only, never issues new ones)
    const lookup = req.body?.lookup === true;
    const schema = z.object({
      firstName: lookup ? z.string().trim().max(80).optional().default('') : nameField,
      lastName: lookup ? z.string().trim().max(80).optional().default('') : nameField,
      phone: z.string().trim().min(5).max(30),
      quantity: lookup ? z.number().int().min(1).max(100).optional().default(1) : z.number().int().min(1).max(100),
      website: z.string().max(0).optional(), // honeypot: real users never fill it
      lookup: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Please fill in all fields correctly', code: 'VALIDATION' });
    const phone = normalizePhone(parsed.data.phone);
    if (!phone) return res.status(400).json({ error: 'Invalid phone number', code: 'INVALID_PHONE' });
    const maxPer = Math.max(1, Number(ev.invite_max_per_phone || 1));
    if (parsed.data.quantity > maxPer) {
      return res.status(400).json({ error: `Choose between 1 and ${maxPer} invitations.`, code: 'INVALID_QUANTITY' });
    }

    if (
      !allow(`inv-start-ip:${ip}`, 10, 10 * 60_000) ||
      !allow(`inv-start-phone:${ev.id}:${phone}`, 3, 10 * 60_000) ||
      !allow(`inv-start-event:${ev.id}`, 600, 60_000)
    ) {
      return res.status(429).json({ error: 'Too many attempts. Please try again in a few minutes.', code: 'RATE_LIMITED' });
    }

    const payload = { firstName: parsed.data.firstName, lastName: parsed.data.lastName, quantity: parsed.data.quantity, lookupOnly: lookup };

    if (ev.invite_sms_required !== 1) {
      if (lookup) {
        return res.status(409).json({
          error: 'Open the link on the device you registered with, or contact the organizer.',
          code: 'ALREADY_REGISTERED_UNVERIFIED',
        });
      }
      // No SMS: a new number gets its invitations; an existing number never sees them without verification.
      const exists = db.prepare('SELECT id FROM invitation_registrations WHERE event_id = ? AND phone_normalized = ?').get(ev.id, phone);
      if (exists) {
        return res.status(409).json({
          error: 'This number is already registered. Open the link on the device you registered with, or contact the organizer.',
          code: 'ALREADY_REGISTERED_UNVERIFIED',
        });
      }
      try {
        const result = claimInvitations(db, ev, { ...payload, phone, verified: false });
        const sessionToken = createGuestSession(db, ev.id, result.registrationId);
        return res.status(201).json({ step: 'done', sessionToken, result });
      } catch (err) {
        return sendError(res, err);
      }
    }

    const { id, code } = createPhoneVerification(db, { eventId: ev.id, phone, payload, ip });
    try {
      const sms = await sendOtpSms(phone, code, ev.name);
      res.json({
        step: 'verify',
        verificationId: id,
        phoneMasked: maskPhone(phone),
        expiresInSeconds: 300,
        testMode: !sms.delivered,
        ...(sms.devCode ? { devCode: sms.devCode } : {}),
      });
    } catch (err) {
      console.error('OTP SMS failed:', err instanceof Error ? err.message : err);
      res.status(502).json({ error: 'Could not send the SMS code. Please try again.', code: 'SMS_FAILED' });
    }
  });

  // Step 2: OTP → claim (new) or show existing
  router.post('/public/invite/:token/verify', (req, res) => {
    const ev = getEventByInviteToken(db, req.params.token);
    if (!ev || ev.invite_enabled !== 1) return res.status(404).json({ error: 'Invitation link not found', code: 'LINK_NOT_FOUND' });
    const schema = z.object({ verificationId: z.string().min(4).max(80), code: z.string().trim().regex(/^\d{6}$/) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Enter the 6-digit code', code: 'VALIDATION' });
    if (!allow(`inv-verify-ip:${clientIp(req)}`, 30, 10 * 60_000)) {
      return res.status(429).json({ error: 'Too many attempts. Please try again later.', code: 'RATE_LIMITED' });
    }
    try {
      const verified = checkPhoneVerification(db, ev.id, parsed.data.verificationId, parsed.data.code);
      const result = claimInvitations(db, ev, {
        firstName: verified.payload.firstName,
        lastName: verified.payload.lastName,
        quantity: verified.payload.quantity,
        phone: verified.phone,
        verified: true,
        lookupOnly: Boolean(verified.payload.lookupOnly),
      });
      const sessionToken = createGuestSession(db, ev.id, result.registrationId);
      res.json({ step: 'done', sessionToken, result });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Step 3: view passes (guest session from a verified phone only)
  router.get('/public/invite/:token/passes', async (req, res) => {
    const ev = getEventByInviteToken(db, req.params.token);
    if (!ev || ev.invite_enabled !== 1) return res.status(404).json({ error: 'Invitation link not found', code: 'LINK_NOT_FOUND' });
    const regId = resolveGuestSession(db, ev.id, guestBearer(req));
    if (!regId) return res.status(401).json({ error: 'Please verify your phone number again', code: 'SESSION_EXPIRED' });
    res.json(await guestPassesPayload(db, ev, regId));
  });
}

// ---------------------------------------------------------------------------

export function registerAdminInviteRoutes(
  router: express.Router,
  db: DatabaseSync,
  requireAuth: express.RequestHandler,
  onChange: (eventId: string) => void
) {
  const canView = createRequireEventPermission(db, 'pass:view');
  const canIssue = createRequireEventPermission(db, 'pass:issue');
  const canRevoke = createRequireEventPermission(db, 'pass:revoke');
  const canEdit = createRequireEventPermission(db, 'event:edit');
  const actorOf = (req: AuthedRequest) => ({ organizationId: req.auth!.organizationId, userId: req.auth!.id });

  const overview = (eventId: string) => {
    const ev = getEventInviteRow(db, eventId)!;
    return {
      settings: {
        enabled: ev.invite_enabled === 1,
        token: ev.invite_token,
        templateId: ev.invite_template_id,
        categoryId: ev.invite_category_id,
        totalLimit: Number(ev.invite_total_limit || 0),
        maxPerPhone: Number(ev.invite_max_per_phone || 1),
        registrationStart: ev.invite_reg_start,
        registrationDeadline: ev.invite_reg_deadline,
        status: ev.invite_status,
        smsRequired: ev.invite_sms_required === 1,
      },
      availability: computeAvailability(db, ev),
      stats: getInviteStats(db, ev),
    };
  };

  router.get('/events/:eventId/invites', requireAuth, canView, (req: AuthedRequest, res) => {
    res.json(overview(req.params.eventId));
  });

  router.put('/events/:eventId/invites/settings', requireAuth, canEdit, (req: AuthedRequest, res) => {
    const schema = z.object({
      enabled: z.boolean(),
      templateId: z.string().nullable().optional(),
      totalLimit: z.number().int().min(0).max(1_000_000),
      maxPerPhone: z.number().int().min(1).max(100),
      registrationStart: z.string().max(40).nullable().optional(),
      registrationDeadline: z.string().max(40).nullable().optional(),
      smsRequired: z.boolean(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი პარამეტრები', code: 'VALIDATION' });
    const d = parsed.data;
    const { eventId } = req.params;
    if (d.registrationStart && d.registrationDeadline && new Date(d.registrationStart) > new Date(d.registrationDeadline)) {
      return res.status(400).json({ error: 'რეგისტრაციის დასრულება დაწყებამდე ვერ იქნება', code: 'VALIDATION' });
    }
    if (d.templateId) {
      const tpl = db
        .prepare('SELECT id FROM invitation_templates WHERE id = ? AND organization_id = ? AND (event_id = ? OR event_id IS NULL)')
        .get(d.templateId, req.auth!.organizationId, eventId);
      if (!tpl) return res.status(400).json({ error: 'დიზაინი ვერ მოიძებნა', code: 'TEMPLATE_NOT_FOUND' });
    }
    runInTransaction(db, () => {
      const ev = getEventInviteRow(db, eventId)!;
      const before = overview(eventId).settings;
      const categoryId = ensureInviteCategory(db, ev, d.templateId ?? null, d.totalLimit);
      db.prepare(`
        UPDATE events SET
          invite_enabled = ?, invite_token = COALESCE(invite_token, ?), invite_template_id = ?, invite_category_id = ?,
          invite_total_limit = ?, invite_max_per_phone = ?, invite_reg_start = ?, invite_reg_deadline = ?,
          invite_sms_required = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(
        d.enabled ? 1 : 0,
        newInviteToken(),
        d.templateId ?? null,
        categoryId,
        d.totalLimit,
        d.maxPerPhone,
        d.registrationStart || null,
        d.registrationDeadline || null,
        d.smsRequired ? 1 : 0,
        eventId
      );
      writeAuditLog(db, {
        organizationId: req.auth!.organizationId, eventId, actorUserId: req.auth!.id,
        action: 'INVITE_SETTINGS_UPDATED', targetType: 'event', targetId: eventId,
        before, after: d,
      });
    });
    onChange(eventId);
    res.json(overview(eventId));
  });

  router.post('/events/:eventId/invites/status', requireAuth, canEdit, (req: AuthedRequest, res) => {
    const parsed = z.object({ status: z.enum(['active', 'paused', 'closed']) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი სტატუსი' });
    const { eventId } = req.params;
    const ev = getEventInviteRow(db, eventId)!;
    db.prepare(`UPDATE events SET invite_status = ?, updated_at = datetime('now') WHERE id = ?`).run(parsed.data.status, eventId);
    writeAuditLog(db, {
      organizationId: req.auth!.organizationId, eventId, actorUserId: req.auth!.id,
      action: 'INVITE_LINK_STATUS', targetType: 'event', targetId: eventId,
      before: { status: ev.invite_status }, after: { status: parsed.data.status },
    });
    res.json(overview(eventId));
  });

  // Replaces the shared URL. Already issued invitations keep working.
  router.post('/events/:eventId/invites/regenerate-link', requireAuth, canEdit, (req: AuthedRequest, res) => {
    const { eventId } = req.params;
    db.prepare(`UPDATE events SET invite_token = ?, updated_at = datetime('now') WHERE id = ?`).run(newInviteToken(), eventId);
    writeAuditLog(db, {
      organizationId: req.auth!.organizationId, eventId, actorUserId: req.auth!.id,
      action: 'INVITE_LINK_REGENERATED', targetType: 'event', targetId: eventId,
    });
    res.json(overview(eventId));
  });

  router.get('/events/:eventId/invites/registrations', requireAuth, canView, (req: AuthedRequest, res) => {
    const { eventId } = req.params;
    const q = String(req.query.q || '').trim().toLowerCase();
    const status = String(req.query.status || 'all');
    const from = String(req.query.from || '');
    const to = String(req.query.to || '');
    const rows = db
      .prepare(`
        SELECT r.*,
          COUNT(p.id) as total_count,
          COUNT(CASE WHEN p.status = 'active' THEN 1 END) as valid_count,
          COUNT(CASE WHEN p.status = 'active' AND p.used_admissions >= p.allowed_admissions THEN 1 END) as used_count,
          COUNT(CASE WHEN p.status = 'active' AND p.used_admissions < p.allowed_admissions THEN 1 END) as active_count,
          COUNT(CASE WHEN p.status = 'revoked' THEN 1 END) as revoked_count
        FROM invitation_registrations r
        LEFT JOIN passes p ON p.registration_id = r.id
        WHERE r.event_id = ?
        GROUP BY r.id
        ORDER BY r.created_at DESC
      `)
      .all(eventId) as Array<Record<string, any>>;

    const digits = q.replace(/\D/g, '');
    const filtered = rows.filter((r) => {
      if (q) {
        const name = `${r.first_name} ${r.last_name}`.toLowerCase();
        const phoneHit = digits.length >= 3 && String(r.phone_normalized).includes(digits);
        if (!name.includes(q) && !phoneHit) return false;
      }
      if (from && String(r.created_at).slice(0, 10) < from) return false;
      if (to && String(r.created_at).slice(0, 10) > to) return false;
      if (status === 'active' && Number(r.active_count) === 0) return false;
      if (status === 'used' && Number(r.used_count) === 0) return false;
      if (status === 'revoked' && Number(r.revoked_count) === 0) return false;
      if (status === 'blocked' && r.status !== 'blocked') return false;
      return true;
    });

    res.json({
      registrations: filtered.map((r) => ({
        id: r.id,
        firstName: r.first_name,
        lastName: r.last_name,
        phone: r.phone_normalized,
        phoneMasked: maskPhone(r.phone_normalized),
        verified: Boolean(r.phone_verified_at),
        status: r.status,
        source: r.source,
        requested: Number(r.initial_requested_quantity),
        total: Number(r.valid_count),
        used: Number(r.used_count),
        active: Number(r.active_count),
        revoked: Number(r.revoked_count),
        createdAt: r.created_at,
      })),
    });
  });

  router.get('/events/:eventId/invites/registrations/:regId', requireAuth, canView, (req: AuthedRequest, res) => {
    const { eventId, regId } = req.params;
    const ev = getEventInviteRow(db, eventId)!;
    const reg = db.prepare('SELECT * FROM invitation_registrations WHERE id = ? AND event_id = ?').get(regId, eventId) as Record<string, any> | undefined;
    if (!reg) return res.status(404).json({ error: 'ჩანაწერი ვერ მოიძებნა' });
    res.json({
      registration: {
        id: reg.id,
        firstName: reg.first_name,
        lastName: reg.last_name,
        phone: reg.phone_normalized,
        verifiedAt: reg.phone_verified_at,
        status: reg.status,
        source: reg.source,
        requested: reg.initial_requested_quantity,
        createdAt: reg.created_at,
      },
      passes: listRegistrationPasses(db, ev, regId, false),
      history: getRegistrationHistory(db, eventId, regId),
    });
  });

  const phoneBody = z.object({
    firstName: nameField,
    lastName: nameField,
    phone: z.string().trim().min(5).max(30),
  });

  router.post('/events/:eventId/invites/registrations', requireAuth, canIssue, (req: AuthedRequest, res) => {
    const parsed = phoneBody.extend({ quantity: z.number().int().min(1).max(500) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'შეავსეთ სახელი, გვარი, ტელეფონი და რაოდენობა', code: 'VALIDATION' });
    const phone = normalizePhone(parsed.data.phone);
    if (!phone) return res.status(400).json({ error: 'ტელეფონის ნომერი არასწორია', code: 'INVALID_PHONE' });
    try {
      const result = adminCreateRegistration(db, req.params.eventId, actorOf(req), { ...parsed.data, phone });
      onChange(req.params.eventId);
      res.status(201).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.patch('/events/:eventId/invites/registrations/:regId', requireAuth, canIssue, (req: AuthedRequest, res) => {
    const parsed = phoneBody.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'შეავსეთ ყველა ველი', code: 'VALIDATION' });
    const phone = normalizePhone(parsed.data.phone);
    if (!phone) return res.status(400).json({ error: 'ტელეფონის ნომერი არასწორია', code: 'INVALID_PHONE' });
    try {
      res.json(adminEditRegistration(db, req.params.eventId, req.params.regId, actorOf(req), { ...parsed.data, phone }));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/events/:eventId/invites/registrations/:regId/add', requireAuth, canIssue, (req: AuthedRequest, res) => {
    const parsed = z.object({ quantity: z.number().int().min(1).max(500) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'მიუთითეთ რაოდენობა' });
    try {
      const result = adminAddInvitations(db, req.params.eventId, req.params.regId, actorOf(req), parsed.data.quantity);
      onChange(req.params.eventId);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/events/:eventId/invites/registrations/:regId/quantity', requireAuth, canRevoke, (req: AuthedRequest, res) => {
    const parsed = z.object({ total: z.number().int().min(0).max(1000) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'მიუთითეთ რაოდენობა' });
    try {
      const result = adminSetQuantity(db, req.params.eventId, req.params.regId, actorOf(req), parsed.data.total);
      onChange(req.params.eventId);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/events/:eventId/invites/registrations/:regId/revoke-all', requireAuth, canRevoke, (req: AuthedRequest, res) => {
    const reason = String(req.body?.reason || '').slice(0, 300);
    try {
      const result = adminRevokeAll(db, req.params.eventId, req.params.regId, actorOf(req), reason);
      onChange(req.params.eventId);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/events/:eventId/invites/registrations/:regId/block', requireAuth, canRevoke, (req: AuthedRequest, res) => {
    const parsed = z.object({ blocked: z.boolean() }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი მოთხოვნა' });
    try {
      res.json(adminSetBlocked(db, req.params.eventId, req.params.regId, actorOf(req), parsed.data.blocked));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/events/:eventId/invites/passes/:passId/revoke', requireAuth, canRevoke, (req: AuthedRequest, res) => {
    const reason = String(req.body?.reason || '').slice(0, 300);
    try {
      const result = adminRevokeInvitation(db, req.params.eventId, req.params.passId, actorOf(req), reason);
      onChange(req.params.eventId);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/events/:eventId/invites/passes/:passId/reactivate', requireAuth, canIssue, (req: AuthedRequest, res) => {
    try {
      const result = adminReactivateInvitation(db, req.params.eventId, req.params.passId, actorOf(req));
      onChange(req.params.eventId);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });
}
