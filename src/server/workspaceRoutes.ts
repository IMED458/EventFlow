import express, { Response } from 'express';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AuthedRequest, createRequireEventPermission } from './auth';
import { generateId, hashQrToken } from './crypto';
import { getEventLiveStats } from './services/analyticsService';
import { CheckinError, admitPassTransaction, verifyQrForEvent } from './services/checkinService';
import { getEventInviteRow, getInviteStats } from './services/publicInviteService';

/**
 * Universal scanner: one scanner for every event. The pass (ticket, invitation,
 * VIP, backstage, public invitation…) tells us which event it belongs to; the
 * operator only needs check-in rights on that event.
 */
export function registerWorkspaceRoutes(
  router: express.Router,
  db: DatabaseSync,
  requireAuth: express.RequestHandler,
  onChange: (eventId: string) => void
) {
  function resolvePassEvent(code: string, organizationId: string): { eventId: string; passId: string } | null {
    const raw = code.trim();
    const byToken = db
      .prepare(`
        SELECT p.id as pass_id, p.event_id FROM qr_credentials qc
        JOIN passes p ON p.id = qc.pass_id
        JOIN events e ON e.id = p.event_id
        WHERE qc.token_hash = ? AND e.organization_id = ?
        LIMIT 1
      `)
      .get(hashQrToken(raw), organizationId) as { pass_id: string; event_id: string } | undefined;
    if (byToken) return { eventId: byToken.event_id, passId: byToken.pass_id };
    const byNumber = db
      .prepare(`
        SELECT p.id as pass_id, p.event_id FROM passes p
        JOIN events e ON e.id = p.event_id
        WHERE p.ticket_number = ? AND e.organization_id = ?
        LIMIT 1
      `)
      .get(raw.toUpperCase(), organizationId) as { pass_id: string; event_id: string } | undefined;
    return byNumber ? { eventId: byNumber.event_id, passId: byNumber.pass_id } : null;
  }

  function resolveEventIdForPass(passId: string, organizationId: string): string | null {
    const row = db
      .prepare('SELECT p.event_id FROM passes p JOIN events e ON e.id = p.event_id WHERE p.id = ? AND e.organization_id = ?')
      .get(passId, organizationId) as { event_id: string } | undefined;
    return row?.event_id ?? null;
  }

  /** Gate/zone chosen on the device only apply when they belong to the pass's event. */
  function scopedGateZone(eventId: string, gateId?: string | null, zoneId?: string | null) {
    const gate = gateId
      ? (db.prepare('SELECT id FROM entry_gates WHERE id = ? AND event_id = ?').get(gateId, eventId) as { id: string } | undefined)
      : undefined;
    const zone = zoneId
      ? (db.prepare('SELECT id FROM access_zones WHERE id = ? AND event_id = ?').get(zoneId, eventId) as { id: string } | undefined)
      : undefined;
    return { gateId: gate?.id ?? null, zoneId: zone?.id ?? null, zoneMismatch: Boolean(zoneId) && !zone };
  }

  function withEventPermission(req: AuthedRequest, res: Response, eventId: string, permission: 'checkin:scan' | 'checkin:zone_scan', fn: () => void) {
    req.body = { ...(req.body || {}), eventId };
    createRequireEventPermission(db, permission)(req, res, fn);
  }

  const eventMeta = (eventId: string) =>
    db.prepare('SELECT id, name, venue_name, start_at FROM events WHERE id = ?').get(eventId) as Record<string, string>;

  router.post('/checkin/verify', requireAuth, (req: AuthedRequest, res) => {
    const parsed = z
      .object({
        code: z.string().min(1).max(500),
        gateId: z.string().nullable().optional(),
        zoneId: z.string().nullable().optional(),
        isZoneCheckpoint: z.boolean().optional(),
        hintEventId: z.string().nullable().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'კოდი ცარიელია' });
    const d = parsed.data;
    const found = resolvePassEvent(d.code, req.auth!.organizationId);

    if (!found) {
      if (d.hintEventId) {
        const hint = db.prepare('SELECT id FROM events WHERE id = ? AND organization_id = ?').get(d.hintEventId, req.auth!.organizationId);
        if (hint) {
          db.prepare(`
            INSERT INTO scan_attempts (id, event_id, operator_user_id, raw_token_prefix, result_code, message)
            VALUES (?, ?, ?, ?, 'INVALID', 'არავალიდური QR კოდი')
          `).run(generateId('scn'), d.hintEventId, req.auth!.id, d.code.trim().slice(0, 12));
        }
      }
      return res.json({ status: 'INVALID', canAdmit: false, canReenter: false, messageKa: 'არავალიდური QR კოდი', messageEn: 'Invalid QR code' });
    }

    const permission = d.isZoneCheckpoint ? 'checkin:zone_scan' : 'checkin:scan';
    withEventPermission(req, res, found.eventId, permission, () => {
      const scoped = scopedGateZone(found.eventId, d.gateId, d.zoneId);
      if (d.isZoneCheckpoint && scoped.zoneMismatch) {
        return res.json({
          status: 'WRONG_EVENT', canAdmit: false, canReenter: false,
          messageKa: 'ეს ბილეთი სხვა ღონისძიებისაა — ამ ზონაში შესვლა არ შეიძლება',
          messageEn: 'This pass belongs to another event — not valid in this zone',
          event: eventMeta(found.eventId),
        });
      }
      const result = verifyQrForEvent(db, {
        eventId: found.eventId,
        code: d.code,
        gateId: scoped.gateId,
        zoneId: scoped.zoneId,
        operatorUserId: req.auth!.id,
        isZoneCheckpoint: d.isZoneCheckpoint,
      });
      res.json({ ...result, event: eventMeta(found.eventId), gateId: scoped.gateId });
    });
  });

  router.post('/checkin/admit', requireAuth, (req: AuthedRequest, res) => {
    const parsed = z
      .object({
        passId: z.string().min(1),
        gateId: z.string().nullable().optional(),
        zoneId: z.string().nullable().optional(),
        method: z.enum(['qr', 'manual']).default('qr'),
        peopleCount: z.number().int().min(1).max(50).default(1),
        idempotencyKey: z.string().min(4).max(120),
        isZoneCheckpoint: z.boolean().optional(),
        isReentry: z.boolean().optional(),
        zoneDirection: z.enum(['entry', 'exit']).optional(),
        notes: z.string().max(400).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი შესვლის მოთხოვნა' });
    const d = parsed.data;
    const eventId = resolveEventIdForPass(d.passId, req.auth!.organizationId);
    if (!eventId) return res.status(404).json({ error: 'ბილეთი ვერ მოიძებნა', code: 'PASS_NOT_FOUND' });

    withEventPermission(req, res, eventId, d.isZoneCheckpoint ? 'checkin:zone_scan' : 'checkin:scan', () => {
      const scoped = scopedGateZone(eventId, d.gateId, d.zoneId);
      try {
        const result = admitPassTransaction(db, {
          eventId,
          passId: d.passId,
          operatorUserId: req.auth!.id,
          gateId: scoped.gateId,
          zoneId: scoped.zoneId,
          method: d.method,
          peopleCount: d.peopleCount,
          idempotencyKey: d.idempotencyKey,
          isZoneCheckpoint: d.isZoneCheckpoint,
          isReentry: d.isReentry,
          zoneDirection: d.zoneDirection,
          notes: d.notes,
        });
        onChange(eventId);
        res.json({ ...result, eventId });
      } catch (err) {
        if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
        throw err;
      }
    });
  });

  // One-call summary for the event workspace header and the final report.
  router.get('/events/:eventId/summary', requireAuth, createRequireEventPermission(db, 'event:view'), (req: AuthedRequest, res) => {
    const { eventId } = req.params;
    const stats = getEventLiveStats(db, eventId);
    const ev = getEventInviteRow(db, eventId)!;
    const guests = db
      .prepare(`
        SELECT COUNT(*) as total,
          COUNT(CASE WHEN EXISTS (
            SELECT 1 FROM passes p WHERE p.guest_id = g.id AND p.used_admissions > 0
          ) THEN 1 END) as checked_in,
          COUNT(CASE WHEN g.is_vip = 1 THEN 1 END) as vip
        FROM guests g
        WHERE g.event_id = ? AND NOT EXISTS (SELECT 1 FROM invitation_registrations r WHERE r.guest_id = g.id)
      `)
      .get(eventId) as Record<string, number>;
    const scans = db
      .prepare(`
        SELECT result_code, COUNT(*) as cnt FROM scan_attempts WHERE event_id = ? GROUP BY result_code
      `)
      .all(eventId) as Array<{ result_code: string; cnt: number }>;
    const lastEntries = db
      .prepare(`
        SELECT at.created_at, at.people_count, at.method, g.full_name as guest_name, tc.name as category_name, p.ticket_number
        FROM admission_transactions at
        JOIN passes p ON p.id = at.pass_id
        JOIN ticket_categories tc ON tc.id = p.category_id
        LEFT JOIN guests g ON g.id = p.guest_id
        WHERE at.event_id = ? AND at.action_type = 'admit' AND at.status = 'committed'
        ORDER BY at.created_at DESC LIMIT 15
      `)
      .all(eventId);
    res.json({
      stats,
      invites: { ...getInviteStats(db, ev), enabled: ev.invite_enabled === 1 },
      guests: { total: Number(guests.total || 0), checkedIn: Number(guests.checked_in || 0), vip: Number(guests.vip || 0) },
      deniedScans: Object.fromEntries(scans.map((s) => [s.result_code, Number(s.cnt)])),
      lastEntries,
    });
  });
}
