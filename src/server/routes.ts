import express, { Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import { DatabaseSync } from 'node:sqlite';
import QRCode from 'qrcode';
import { z } from 'zod';
import {
  RoleCode,
  hasPermission,
  normalizeSearchText,
} from '../lib/domain';
import { writeAuditLog } from './audit';
import {
  AuthedRequest,
  SESSION_COOKIE_NAME,
  createRequireAuth,
  createRequireEventPermission,
  getEffectivePermissionList,
  loadAuthContext,
  requireOrgPermission,
} from './auth';
import {
  createQrCredentialPayload,
  generateId,
  generateSessionToken,
  hashPassword,
  hashToken,
  verifyPassword,
} from './crypto';
import { runInTransaction } from './db';
import { registerAdminInviteRoutes, registerPublicInviteRoutes } from './inviteRoutes';
import { registerWorkspaceRoutes } from './workspaceRoutes';
import { getEventLiveStats } from './services/analyticsService';
import {
  CheckinError,
  admitGuestWithoutQrTransaction,
  admitPassTransaction,
  reverseAdmissionTransaction,
  verifyQrForEvent,
} from './services/checkinService';
import {
  getAuthorizedPassQrToken,
  issuePassBatchTransaction,
  reissuePassQrTransaction,
  revokePassTransaction,
} from './services/passService';
import {
  bootstrapEventResources,
  ensureVipResourcesForEvent,
  insertPresetTemplatesForEvent,
} from './services/eventBootstrapService';

// Simple in-memory sliding-window rate limiter for auth endpoints
const loginAttempts = new Map<string, number[]>();
function checkRateLimit(key: string, maxRequests = 25, windowMs = 60_000): boolean {
  const now = Date.now();
  const list = (loginAttempts.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= maxRequests) {
    loginAttempts.set(key, list);
    return false;
  }
  list.push(now);
  loginAttempts.set(key, list);
  return true;
}

// SSE subscribers per event for real-time attendance updates
const eventStreams = new Map<string, Set<Response>>();
export function broadcastEventUpdate(db: DatabaseSync, eventId: string) {
  const clients = eventStreams.get(eventId);
  if (!clients || clients.size === 0) return;
  const stats = getEventLiveStats(db, eventId);
  const payload = `data: ${JSON.stringify({ type: 'stats', stats, timestamp: Date.now() })}\n\n`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}

export function createApiRouter(db: DatabaseSync) {
  const router = express.Router();
  const requireAuth = createRequireAuth(db);

  // Healthcheck
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Google AI Studio / Gemini is intentionally server-side so the API key is
  // never included in the browser bundle or returned to authenticated users.
  router.get('/ai/status', requireAuth, (_req, res) => {
    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    res.json({
      configured: Boolean(apiKey),
      provider: 'Google AI Studio',
      model: process.env.GEMINI_MODEL || 'gemini-flash-latest',
    });
  });

  router.post('/ai/event-draft', requireAuth, async (req: AuthedRequest, res) => {
    const auth = req.auth!;
    const canUseEventAi =
      hasPermission(auth.orgRoleCode, 'event:create', auth.customGrants, auth.customRevokes) ||
      hasPermission(auth.orgRoleCode, 'event:edit', auth.customGrants, auth.customRevokes);
    if (!canUseEventAi) {
      return res.status(403).json({ error: 'არასაკმარისი უფლებები AI ასისტენტის გამოსაყენებლად' });
    }

    if (!checkRateLimit(`ai-event-draft:${auth.id}`, 10, 60_000)) {
      return res.status(429).json({ error: 'AI მოთხოვნების ლიმიტი ამოიწურა. სცადეთ ერთ წუთში.' });
    }

    const schema = z.object({
      brief: z.string().trim().min(10).max(1500),
      language: z.enum(['ka', 'en']).default('ka'),
      current: z
        .object({
          name: z.string().max(160).optional(),
          description: z.string().max(2000).optional(),
          venueName: z.string().max(160).optional(),
          location: z.string().max(240).optional(),
          totalCapacity: z.number().int().min(1).max(1_000_000).optional(),
        })
        .optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'AI დავალება უნდა შეიცავდეს მინიმუმ 10 სიმბოლოს' });
    }

    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      return res.status(503).json({
        error: 'Google AI Studio არ არის დაკავშირებული. სერვერზე დაამატეთ GEMINI_API_KEY.',
        code: 'AI_NOT_CONFIGURED',
      });
    }

    const outputSchema = z.object({
      name: z.string().min(2).max(160),
      description: z.string().min(20).max(1200),
      venueName: z.string().min(2).max(160),
      location: z.string().min(2).max(240),
      totalCapacity: z.number().int().min(20).max(1_000_000),
      estimatedAttendees: z.number().int().min(1).max(1_000_000),
      hasVip: z.boolean(),
      generalQuantity: z.number().int().min(1).max(1_000_000),
      vipQuantity: z.number().int().min(0).max(1_000_000),
      generalPriceGel: z.number().min(0).max(100_000),
      vipPriceGel: z.number().min(0).max(100_000),
    });

    try {
      const ai = new GoogleGenAI({ apiKey });
      const response = await ai.models.generateContent({
        model: process.env.GEMINI_MODEL || 'gemini-flash-latest',
        contents: JSON.stringify({
          request: parsed.data.brief,
          existingDraft: parsed.data.current || null,
          currency: 'GEL',
          market: 'Georgia',
        }),
        config: {
          abortSignal: AbortSignal.timeout(30_000),
          temperature: 0.65,
          maxOutputTokens: 1200,
          responseMimeType: 'application/json',
          responseJsonSchema: {
            type: 'object',
            additionalProperties: false,
            required: [
              'name',
              'description',
              'venueName',
              'location',
              'totalCapacity',
              'estimatedAttendees',
              'hasVip',
              'generalQuantity',
              'vipQuantity',
              'generalPriceGel',
              'vipPriceGel',
            ],
            properties: {
              name: { type: 'string' },
              description: { type: 'string' },
              venueName: { type: 'string' },
              location: { type: 'string' },
              totalCapacity: { type: 'integer' },
              estimatedAttendees: { type: 'integer' },
              hasVip: { type: 'boolean' },
              generalQuantity: { type: 'integer' },
              vipQuantity: { type: 'integer' },
              generalPriceGel: { type: 'number' },
              vipPriceGel: { type: 'number' },
            },
          },
          systemInstruction:
            parsed.data.language === 'ka'
              ? 'შენ ხარ გამოცდილი ღონისძიებების პროდიუსერი საქართველოში. დააბრუნე რეალისტური, მოკლე და გამართული ქართული ტექსტი. რიცხვები უნდა იყოს პრაქტიკული და ბილეთების რაოდენობა არ უნდა აღემატებოდეს ტევადობას.'
              : 'You are an experienced event producer in Georgia. Return concise, polished English copy and realistic operational numbers. Ticket quantities must not exceed capacity.',
        },
      });

      const json = response.text ? JSON.parse(response.text) : null;
      const draft = outputSchema.parse(json);
      const totalCapacity = draft.totalCapacity;
      const vipQuantity = draft.hasVip ? Math.min(draft.vipQuantity, totalCapacity) : 0;
      const generalQuantity = Math.min(draft.generalQuantity, Math.max(1, totalCapacity - vipQuantity));

      res.json({
        draft: {
          ...draft,
          totalCapacity,
          estimatedAttendees: Math.min(draft.estimatedAttendees, totalCapacity),
          vipQuantity,
          generalQuantity,
          vipPriceGel: draft.hasVip ? draft.vipPriceGel : 0,
        },
        model: process.env.GEMINI_MODEL || 'gemini-flash-latest',
      });
    } catch (error) {
      console.error('Gemini event draft failed:', error instanceof Error ? error.message : error);
      res.status(502).json({ error: 'AI ასისტენტმა პასუხი ვერ მოამზადა. სცადეთ ხელახლა.' });
    }
  });

  // Setup status
  router.get('/auth/setup-status', (_req, res) => {
    const row = db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
    const demoEnabled = process.env.NODE_ENV !== 'production' && process.env.ENABLE_DEMO_SEED !== 'false';
    res.json({
      needsSetup: Number(row.cnt) === 0,
      demoMode: demoEnabled,
    });
  });

  // First-admin setup (only when DB has zero users)
  router.post('/auth/setup', async (req, res) => {
    const countRow = db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
    if (Number(countRow.cnt) > 0) {
      return res.status(403).json({ error: 'სისტემა უკვე ინიციალიზებულია' });
    }
    const schema = z.object({
      organizationName: z.string().min(2).max(120),
      fullName: z.string().min(2).max(120),
      email: z.string().email(),
      password: z.string().min(8).max(100),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'მონაცემები არასწორია', details: parsed.error.flatten() });
    }

    const { organizationName, fullName, email, password } = parsed.data;
    const pwHash = await hashPassword(password);
    const orgId = generateId('org');
    const userId = generateId('usr');
    const slug = normalizeSearchText(organizationName).replace(/[^a-z0-9]+/g, '-') || `org-${Date.now()}`;

    runInTransaction(db, () => {
      db.prepare(`INSERT INTO organizations (id, name, slug, default_language) VALUES (?, ?, ?, 'ka')`).run(
        orgId,
        organizationName,
        `${slug}-${Date.now().toString(36)}`
      );
      db.prepare(`INSERT INTO users (id, email, password_hash, full_name, is_active) VALUES (?, ?, ?, ?, 1)`).run(
        userId,
        email.toLowerCase().trim(),
        pwHash,
        fullName
      );
      db.prepare(`INSERT INTO organization_memberships (id, organization_id, user_id, role_id, is_active) VALUES (?, ?, ?, 'role_super_admin', 1)`).run(
        generateId('mem'),
        orgId,
        userId
      );
    });

    const session = generateSessionToken();
    const expiresAt = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    db.prepare(`INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`).run(
      generateId('ses'),
      userId,
      session.hash,
      expiresAt
    );

    res.cookie(SESSION_COOKIE_NAME, session.raw, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 7 * 24 * 3600_000,
    });
    res.json({ token: session.raw, user: loadAuthContext(db, session.raw) });
  });

  // Login
  router.post('/auth/login', async (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`login:${ip}`, 30, 60_000)) {
      return res.status(429).json({ error: 'ძალიან ბევრი მცდელობა, სცადეთ 1 წუთში' });
    }

    const schema = z.object({
      email: z.string().email(),
      password: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'მიუთითეთ ელ. ფოსტა და პაროლი' });
    }

    const userRow = db
      .prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1')
      .get(parsed.data.email.trim()) as Record<string, unknown> | undefined;

    if (!userRow || userRow.is_active !== 1) {
      return res.status(401).json({ error: 'არასწორი ელ. ფოსტა ან პაროლი' });
    }

    const ok = await verifyPassword(parsed.data.password, String(userRow.password_hash));
    if (!ok) {
      return res.status(401).json({ error: 'არასწორი ელ. ფოსტა ან პაროლი' });
    }

    const session = generateSessionToken();
    const expiresAt = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    db.prepare(`INSERT INTO sessions (id, user_id, token_hash, expires_at, ip_address, user_agent) VALUES (?, ?, ?, ?, ?, ?)`).run(
      generateId('ses'),
      String(userRow.id),
      session.hash,
      expiresAt,
      ip,
      req.headers['user-agent'] || ''
    );

    const ctx = loadAuthContext(db, session.raw);
    if (!ctx) {
      return res.status(403).json({ error: 'ორგანიზაციაში წვდომა შეჩერებულია' });
    }

    res.cookie(SESSION_COOKIE_NAME, session.raw, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 7 * 24 * 3600_000,
    });
    res.json({
      token: session.raw,
      user: { ...ctx, permissions: getEffectivePermissionList(ctx) },
    });
  });

  router.post('/auth/logout', (req, res) => {
    const cookieTok = req.cookies?.[SESSION_COOKIE_NAME];
    const authHdr = req.headers.authorization?.replace(/^Bearer\s+/i, '');
    const tok = authHdr || cookieTok;
    if (tok) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(tok));
    }
    res.clearCookie(SESSION_COOKIE_NAME);
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
    const auth = req.auth!;
    res.json({
      user: {
        ...auth,
        permissions: getEffectivePermissionList(auth),
      },
    });
  });

  router.patch('/auth/profile', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      fullName: z.string().min(2).max(120).optional(),
      phone: z.string().max(40).optional(),
      newPassword: z.string().min(8).max(100).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'არასწორი მონაცემები' });
    }
    const { fullName, phone, newPassword } = parsed.data;
    if (fullName !== undefined) {
      db.prepare(`UPDATE users SET full_name = ?, updated_at = datetime('now') WHERE id = ?`).run(fullName, req.auth!.id);
    }
    if (phone !== undefined) {
      db.prepare(`UPDATE users SET phone = ?, updated_at = datetime('now') WHERE id = ?`).run(phone, req.auth!.id);
    }
    if (newPassword) {
      const pwHash = await hashPassword(newPassword);
      db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).run(pwHash, req.auth!.id);
    }
    res.json({ ok: true });
  });

  router.post('/auth/forgot-password', (req, res) => {
    const schema = z.object({ email: z.string().email() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'მიუთითეთ სწორი ელ. ფოსტა' });
    const user = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(parsed.data.email) as { id: string } | undefined;
    if (!user) {
      // Do not reveal user existence
      return res.json({ ok: true, message: 'თუ ანგარიში არსებობს, აღდგენის კოდი გაიგზავნა' });
    }
    const rawReset = Math.random().toString(36).slice(2, 8).toUpperCase();
    const resetHash = hashToken(rawReset);
    const expires = new Date(Date.now() + 30 * 60_000).toISOString();
    db.prepare('UPDATE users SET reset_token_hash = ?, reset_token_expires_at = ? WHERE id = ?').run(resetHash, expires, user.id);

    // Return devPreviewCode only in non-production for MVP testability without SMTP
    const devPreviewCode = process.env.NODE_ENV !== 'production' ? rawReset : undefined;
    res.json({ ok: true, message: 'აღდგენის კოდი გენერირებულია', devPreviewCode });
  });

  router.post('/auth/reset-password', async (req, res) => {
    const schema = z.object({
      email: z.string().email(),
      code: z.string().min(4),
      newPassword: z.string().min(8),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'მონაცემები არასწორია' });

    const user = db
      .prepare('SELECT id, reset_token_hash, reset_token_expires_at FROM users WHERE LOWER(email) = LOWER(?)')
      .get(parsed.data.email) as Record<string, unknown> | undefined;

    if (
      !user ||
      !user.reset_token_hash ||
      user.reset_token_hash !== hashToken(parsed.data.code.trim().toUpperCase()) ||
      new Date(String(user.reset_token_expires_at)) < new Date()
    ) {
      return res.status(400).json({ error: 'აღდგენის კოდი არასწორია ან ვადაგასულია' });
    }

    const pwHash = await hashPassword(parsed.data.newPassword);
    db.prepare('UPDATE users SET password_hash = ?, reset_token_hash = NULL, reset_token_expires_at = NULL WHERE id = ?').run(
      pwHash,
      String(user.id)
    );
    res.json({ ok: true });
  });

  // Organization & Roles
  router.get('/organization', requireAuth, (req: AuthedRequest, res) => {
    const org = db.prepare('SELECT * FROM organizations WHERE id = ?').get(req.auth!.organizationId);
    res.json({ organization: org });
  });

  router.patch('/organization', requireAuth, requireOrgPermission('org:manage'), (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(120).optional(),
      default_language: z.enum(['ka', 'en']).optional(),
      timezone: z.string().min(2).max(64).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი მონაცემები' });
    const d = parsed.data;
    if (d.name) db.prepare('UPDATE organizations SET name = ? WHERE id = ?').run(d.name, req.auth!.organizationId);
    if (d.default_language) db.prepare('UPDATE organizations SET default_language = ? WHERE id = ?').run(d.default_language, req.auth!.organizationId);
    if (d.timezone) db.prepare('UPDATE organizations SET timezone = ? WHERE id = ?').run(d.timezone, req.auth!.organizationId);
    res.json({ organization: db.prepare('SELECT * FROM organizations WHERE id = ?').get(req.auth!.organizationId) });
  });

  router.get('/roles', requireAuth, (_req, res) => {
    const roles = db.prepare('SELECT * FROM roles').all();
    const perms = db.prepare('SELECT * FROM permissions').all();
    const mappings = db.prepare('SELECT * FROM role_permissions').all();
    res.json({ roles, permissions: perms, rolePermissions: mappings });
  });

  // Staff list & management
  router.get('/staff', requireAuth, requireOrgPermission('staff:view'), (req: AuthedRequest, res) => {
    const rows = db
      .prepare(`
        SELECT
          u.id, u.email, u.full_name, u.phone, u.is_active, u.created_at,
          om.role_id, r.code as role_code, r.name_ka as role_name_ka, r.name_en as role_name_en,
          om.custom_grants_json, om.custom_revokes_json
        FROM organization_memberships om
        JOIN users u ON u.id = om.user_id
        JOIN roles r ON r.id = om.role_id
        WHERE om.organization_id = ?
        ORDER BY u.created_at DESC
      `)
      .all(req.auth!.organizationId);

    const assignments = db
      .prepare(`
        SELECT es.*, e.name as event_name, r.code as role_code, eg.name as gate_name
        FROM event_staff es
        JOIN events e ON e.id = es.event_id
        JOIN roles r ON r.id = es.role_id
        LEFT JOIN entry_gates eg ON eg.id = es.assigned_gate_id
        WHERE e.organization_id = ?
      `)
      .all(req.auth!.organizationId);

    res.json({ staff: rows, eventAssignments: assignments });
  });

  router.post('/staff/invite', requireAuth, requireOrgPermission('staff:manage'), async (req: AuthedRequest, res) => {
    const schema = z.object({
      email: z.string().email(),
      fullName: z.string().min(2).max(120),
      phone: z.string().max(40).optional(),
      password: z.string().min(8).max(100),
      roleCode: z.enum([
        'org_admin',
        'event_manager',
        'ticket_manager',
        'door_supervisor',
        'door_staff',
        'vip_staff',
        'analyst',
      ]),
      eventId: z.string().optional(),
      assignedGateId: z.string().nullable().optional(),
      allowedZoneIds: z.array(z.string()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი მონაცემები', details: parsed.error.flatten() });

    const d = parsed.data;
    const existing = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(d.email);
    if (existing) {
      return res.status(409).json({ error: 'ამ ელ. ფოსტით მომხმარებელი უკვე არსებობს' });
    }

    const pwHash = await hashPassword(d.password);
    const userId = generateId('usr');
    const roleId = `role_${d.roleCode}`;

    runInTransaction(db, () => {
      db.prepare(`INSERT INTO users (id, email, password_hash, full_name, phone, is_active) VALUES (?, ?, ?, ?, ?, 1)`).run(
        userId,
        d.email.toLowerCase().trim(),
        pwHash,
        d.fullName,
        d.phone || ''
      );
      db.prepare(`INSERT INTO organization_memberships (id, organization_id, user_id, role_id, is_active) VALUES (?, ?, ?, ?, 1)`).run(
        generateId('mem'),
        req.auth!.organizationId,
        userId,
        roleId
      );
      if (d.eventId) {
        db.prepare(`
          INSERT INTO event_staff (id, event_id, user_id, role_id, assigned_gate_id, allowed_zone_ids_json, is_active)
          VALUES (?, ?, ?, ?, ?, ?, 1)
        `).run(
          generateId('stf'),
          d.eventId,
          userId,
          roleId,
          d.assignedGateId ?? null,
          JSON.stringify(d.allowedZoneIds || [])
        );
      }
      writeAuditLog(db, {
        organizationId: req.auth!.organizationId,
        eventId: d.eventId ?? null,
        actorUserId: req.auth!.id,
        action: 'STAFF_INVITED',
        targetType: 'user',
        targetId: userId,
        after: { email: d.email, roleCode: d.roleCode },
      });
    });

    res.status(201).json({ id: userId });
  });

  router.patch('/staff/:userId', requireAuth, requireOrgPermission('staff:manage'), (req: AuthedRequest, res) => {
    const schema = z.object({
      isActive: z.boolean().optional(),
      roleCode: z
        .enum([
          'super_admin',
          'org_admin',
          'event_manager',
          'ticket_manager',
          'door_supervisor',
          'door_staff',
          'vip_staff',
          'analyst',
        ])
        .optional(),
      customGrants: z.array(z.string()).optional(),
      customRevokes: z.array(z.string()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი მონაცემები' });

    const { userId } = req.params;
    const member = db
      .prepare('SELECT * FROM organization_memberships WHERE organization_id = ? AND user_id = ?')
      .get(req.auth!.organizationId, userId) as Record<string, unknown> | undefined;
    if (!member) return res.status(404).json({ error: 'თანამშრომელი ვერ მოიძებნა' });

    if (parsed.data.isActive !== undefined) {
      const val = parsed.data.isActive ? 1 : 0;
      db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(val, userId);
      db.prepare('UPDATE organization_memberships SET is_active = ? WHERE id = ?').run(val, String(member.id));
    }
    if (parsed.data.roleCode) {
      db.prepare('UPDATE organization_memberships SET role_id = ? WHERE id = ?').run(
        `role_${parsed.data.roleCode}`,
        String(member.id)
      );
    }
    if (parsed.data.customGrants !== undefined) {
      db.prepare('UPDATE organization_memberships SET custom_grants_json = ? WHERE id = ?').run(
        JSON.stringify(parsed.data.customGrants),
        String(member.id)
      );
    }
    if (parsed.data.customRevokes !== undefined) {
      db.prepare('UPDATE organization_memberships SET custom_revokes_json = ? WHERE id = ?').run(
        JSON.stringify(parsed.data.customRevokes),
        String(member.id)
      );
    }

    writeAuditLog(db, {
      organizationId: req.auth!.organizationId,
      actorUserId: req.auth!.id,
      action: 'STAFF_UPDATED',
      targetType: 'user',
      targetId: userId,
      after: parsed.data,
    });
    res.json({ ok: true });
  });

  // Events list (scoped by org & event_staff assignment)
  router.get('/events', requireAuth, (req: AuthedRequest, res) => {
    const auth = req.auth!;
    let events: Array<Record<string, unknown>>;

    if (auth.orgRoleCode === 'super_admin' || auth.orgRoleCode === 'org_admin') {
      events = db
        .prepare(`
          SELECT e.*, u.full_name as manager_name
          FROM events e
          LEFT JOIN users u ON u.id = e.manager_user_id
          WHERE e.organization_id = ?
          ORDER BY e.start_at ASC
        `)
        .all(auth.organizationId) as Array<Record<string, unknown>>;
    } else {
      events = db
        .prepare(`
          SELECT e.*, u.full_name as manager_name, r.code as assigned_role
          FROM events e
          JOIN event_staff es ON es.event_id = e.id AND es.user_id = ? AND es.is_active = 1
          JOIN roles r ON r.id = es.role_id
          LEFT JOIN users u ON u.id = e.manager_user_id
          WHERE e.organization_id = ?
          ORDER BY e.start_at ASC
        `)
        .all(auth.id, auth.organizationId) as Array<Record<string, unknown>>;
    }

    const enriched = events.map((ev) => {
      const stats = getEventLiveStats(db, String(ev.id));
      return {
        ...ev,
        stats: stats
          ? {
              totalIssuedPasses: stats.totalIssuedPasses,
              totalExpectedAttendees: stats.totalExpectedAttendees,
              totalPeopleAdmitted: stats.totalPeopleAdmitted,
              uniquePassesUsed: stats.uniquePassesUsed,
            }
          : null,
      };
    });

    res.json({ events: enriched });
  });

  router.post('/events', requireAuth, requireOrgPermission('event:create'), (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(160),
      description: z.string().max(2000).optional(),
      venueName: z.string().min(1).max(160),
      location: z.string().max(200).optional(),
      startAt: z.string().min(4),
      endAt: z.string().min(4),
      timezone: z.string().optional(),
      status: z.enum(['draft', 'published', 'active', 'completed', 'cancelled', 'archived']).optional(),
      totalCapacity: z.number().int().min(1),
      estimatedAttendees: z.number().int().min(0).optional(),
      coverImageUrl: z.string().max(2_000_000).optional(),
      autoAdmitOnScan: z.boolean().optional(),
      hasVip: z.boolean().optional(),
      generalQuantity: z.number().int().min(1).optional(),
      vipQuantity: z.number().int().min(0).optional(),
      generalPriceGel: z.number().min(0).optional(),
      vipPriceGel: z.number().min(0).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი ღონისძიების მონაცემები', details: parsed.error.flatten() });

    const d = parsed.data;
    const hasVip = d.hasVip !== false;
    const eventId = generateId('ev');

    runInTransaction(db, () => {
      db.prepare(`
        INSERT INTO events (
          id, organization_id, manager_user_id, name, description, cover_image_url,
          venue_name, location, start_at, end_at, timezone, status,
          total_capacity, estimated_attendees, auto_admit_on_scan, has_vip
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        eventId,
        req.auth!.organizationId,
        req.auth!.id,
        d.name,
        d.description || '',
        d.coverImageUrl || '/src/assets/images/event_summer_festival_1794512419707.jpg',
        d.venueName,
        d.location || 'Tbilisi, Georgia',
        d.startAt,
        d.endAt,
        d.timezone || 'Asia/Tbilisi',
        d.status || 'published',
        d.totalCapacity,
        d.estimatedAttendees ?? Math.round(d.totalCapacity * 0.8),
        d.autoAdmitOnScan ? 1 : 0,
        hasVip ? 1 : 0
      );

      bootstrapEventResources(db, {
        organizationId: req.auth!.organizationId,
        eventId,
        eventName: d.name,
        venueName: d.venueName,
        startAt: d.startAt,
        totalCapacity: d.totalCapacity,
        hasVip,
        generalQuantity: d.generalQuantity,
        vipQuantity: d.vipQuantity,
        generalPriceGel: d.generalPriceGel,
        vipPriceGel: d.vipPriceGel,
        createdBy: req.auth!.id,
      });

      writeAuditLog(db, {
        organizationId: req.auth!.organizationId,
        eventId,
        actorUserId: req.auth!.id,
        action: 'EVENT_CREATED',
        targetType: 'event',
        targetId: eventId,
        after: { name: d.name, totalCapacity: d.totalCapacity, hasVip },
      });
    });

    res.status(201).json({ event: db.prepare('SELECT * FROM events WHERE id = ?').get(eventId) });
  });

  router.get('/events/:eventId', requireAuth, createRequireEventPermission(db, 'event:view'), (req: AuthedRequest, res) => {
    const { eventId } = req.params;
    const event = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
    const gates = db.prepare('SELECT * FROM entry_gates WHERE event_id = ? ORDER BY name ASC').all(eventId);
    const zones = db.prepare('SELECT * FROM access_zones WHERE event_id = ? ORDER BY is_restricted ASC, name ASC').all(eventId);
    const stats = getEventLiveStats(db, eventId);
    res.json({ event, gates, zones, stats, eventRole: req.eventRole });
  });

  router.patch('/events/:eventId', requireAuth, createRequireEventPermission(db, 'event:edit'), (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(160).optional(),
      description: z.string().max(2000).optional(),
      venueName: z.string().min(1).max(160).optional(),
      location: z.string().max(200).optional(),
      startAt: z.string().optional(),
      endAt: z.string().optional(),
      status: z.enum(['draft', 'published', 'active', 'completed', 'cancelled', 'archived']).optional(),
      totalCapacity: z.number().int().min(1).optional(),
      estimatedAttendees: z.number().int().min(0).optional(),
      autoAdmitOnScan: z.boolean().optional(),
      hasVip: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი მონაცემები' });
    const d = parsed.data;
    const { eventId } = req.params;

    runInTransaction(db, () => {
      const map: Record<string, unknown> = {
        name: d.name,
        description: d.description,
        venue_name: d.venueName,
        location: d.location,
        start_at: d.startAt,
        end_at: d.endAt,
        status: d.status,
        total_capacity: d.totalCapacity,
        estimated_attendees: d.estimatedAttendees,
        auto_admit_on_scan: d.autoAdmitOnScan === undefined ? undefined : d.autoAdmitOnScan ? 1 : 0,
        has_vip: d.hasVip === undefined ? undefined : d.hasVip ? 1 : 0,
      };
      for (const [col, val] of Object.entries(map)) {
        if (val !== undefined) {
          db.prepare(`UPDATE events SET ${col} = ?, updated_at = datetime('now') WHERE id = ?`).run(val as string | number, eventId);
        }
      }
      if (d.hasVip === true) {
        ensureVipResourcesForEvent(db, eventId, req.auth!.id);
      }
    });
    broadcastEventUpdate(db, eventId);
    res.json({ event: db.prepare('SELECT * FROM events WHERE id = ?').get(eventId) });
  });

  router.delete('/events/:eventId', requireAuth, createRequireEventPermission(db, 'event:delete'), (req: AuthedRequest, res) => {
    const { eventId } = req.params;
    db.prepare('DELETE FROM events WHERE id = ?').run(eventId);
    writeAuditLog(db, {
      organizationId: req.auth!.organizationId,
      actorUserId: req.auth!.id,
      action: 'EVENT_DELETED',
      targetType: 'event',
      targetId: eventId,
    });
    res.json({ ok: true });
  });

  router.get('/events/:eventId/stats', requireAuth, createRequireEventPermission(db, 'event:view'), (req: AuthedRequest, res) => {
    res.json({ stats: getEventLiveStats(db, req.params.eventId) });
  });

  // Real-time SSE stream
  router.get('/events/:eventId/stream', requireAuth, createRequireEventPermission(db, 'event:view'), (req: AuthedRequest, res) => {
    const { eventId } = req.params;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let set = eventStreams.get(eventId);
    if (!set) {
      set = new Set();
      eventStreams.set(eventId, set);
    }
    set.add(res);

    const initial = getEventLiveStats(db, eventId);
    res.write(`data: ${JSON.stringify({ type: 'stats', stats: initial, timestamp: Date.now() })}\n\n`);

    const ping = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(ping);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(ping);
      set?.delete(res);
    });
  });

  // Gates & Zones
  router.post('/events/:eventId/zones', requireAuth, createRequireEventPermission(db, 'access:manage'), (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(100),
      code: z.string().min(2).max(32),
      description: z.string().max(300).optional(),
      capacity: z.number().int().min(0).optional(),
      isRestricted: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი ზონის მონაცემები' });
    const id = generateId('zone');
    db.prepare(`INSERT INTO access_zones (id, event_id, name, code, description, capacity, is_restricted) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      id,
      req.params.eventId,
      parsed.data.name,
      parsed.data.code.toUpperCase(),
      parsed.data.description || '',
      parsed.data.capacity || 0,
      parsed.data.isRestricted ? 1 : 0
    );
    res.status(201).json({ zone: db.prepare('SELECT * FROM access_zones WHERE id = ?').get(id) });
  });

  router.post('/events/:eventId/gates', requireAuth, createRequireEventPermission(db, 'access:manage'), (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(100),
      code: z.string().min(2).max(32),
      gateType: z.enum(['main', 'vip', 'backstage', 'staff', 'media']).optional(),
      zoneId: z.string().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი გეითის მონაცემები' });
    const id = generateId('gate');
    db.prepare(`INSERT INTO entry_gates (id, event_id, name, code, gate_type, zone_id, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)`).run(
      id,
      req.params.eventId,
      parsed.data.name,
      parsed.data.code.toUpperCase(),
      parsed.data.gateType || 'main',
      parsed.data.zoneId ?? null
    );
    res.status(201).json({ gate: db.prepare('SELECT * FROM entry_gates WHERE id = ?').get(id) });
  });

  // Event Staff assignment
  router.get('/events/:eventId/staff', requireAuth, createRequireEventPermission(db, 'staff:view'), (req: AuthedRequest, res) => {
    const rows = db
      .prepare(`
        SELECT es.*, u.full_name, u.email, r.code as role_code, r.name_ka as role_name_ka, eg.name as gate_name
        FROM event_staff es
        JOIN users u ON u.id = es.user_id
        JOIN roles r ON r.id = es.role_id
        LEFT JOIN entry_gates eg ON eg.id = es.assigned_gate_id
        WHERE es.event_id = ?
      `)
      .all(req.params.eventId);
    res.json({ staff: rows });
  });

  router.post('/events/:eventId/staff', requireAuth, createRequireEventPermission(db, 'staff:manage'), (req: AuthedRequest, res) => {
    const schema = z.object({
      userId: z.string(),
      roleCode: z.enum(['event_manager', 'ticket_manager', 'door_supervisor', 'door_staff', 'vip_staff', 'analyst']),
      assignedGateId: z.string().nullable().optional(),
      allowedZoneIds: z.array(z.string()).optional(),
      isActive: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი მონაცემები' });

    const d = parsed.data;
    const roleId = `role_${d.roleCode}`;
    const existing = db
      .prepare('SELECT id FROM event_staff WHERE event_id = ? AND user_id = ?')
      .get(req.params.eventId, d.userId) as { id: string } | undefined;

    if (existing) {
      db.prepare(`
        UPDATE event_staff SET role_id = ?, assigned_gate_id = ?, allowed_zone_ids_json = ?, is_active = ?
        WHERE id = ?
      `).run(roleId, d.assignedGateId ?? null, JSON.stringify(d.allowedZoneIds || []), d.isActive === false ? 0 : 1, existing.id);
    } else {
      db.prepare(`
        INSERT INTO event_staff (id, event_id, user_id, role_id, assigned_gate_id, allowed_zone_ids_json, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        generateId('stf'),
        req.params.eventId,
        d.userId,
        roleId,
        d.assignedGateId ?? null,
        JSON.stringify(d.allowedZoneIds || []),
        d.isActive === false ? 0 : 1
      );
    }

    writeAuditLog(db, {
      organizationId: req.auth!.organizationId,
      eventId: req.params.eventId,
      actorUserId: req.auth!.id,
      action: 'EVENT_STAFF_ASSIGNED',
      targetType: 'user',
      targetId: d.userId,
      after: d,
    });
    res.json({ ok: true });
  });

  // Ticket Categories
  router.get('/events/:eventId/categories', requireAuth, createRequireEventPermission(db, 'category:view'), (req: AuthedRequest, res) => {
    const rows = db
      .prepare(`
        SELECT tc.*,
          (SELECT COUNT(*) FROM passes p WHERE p.category_id = tc.id AND p.status = 'active') as active_issued,
          (SELECT COALESCE(SUM(p.used_admissions), 0) FROM passes p WHERE p.category_id = tc.id AND p.status = 'active') as checked_in_people
        FROM ticket_categories tc
        WHERE tc.event_id = ?
        ORDER BY tc.created_at ASC
      `)
      .all(req.params.eventId);
    res.json({ categories: rows });
  });

  router.post('/events/:eventId/categories', requireAuth, createRequireEventPermission(db, 'category:manage'), (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(1).max(100),
      color: z.string().min(3).max(20).optional(),
      description: z.string().max(500).optional(),
      totalQuantity: z.number().int().min(1),
      priceGel: z.number().min(0).optional(),
      maxAdmissionsPerPass: z.number().int().min(1).max(100).optional(),
      allowReentry: z.boolean().optional(),
      allowedGateIds: z.array(z.string()).optional(),
      allowedZoneIds: z.array(z.string()).optional(),
      templateId: z.string().nullable().optional(),
      validFrom: z.string().nullable().optional(),
      validUntil: z.string().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი კატეგორიის მონაცემები', details: parsed.error.flatten() });

    const d = parsed.data;
    const id = generateId('cat');
    db.prepare(`
      INSERT INTO ticket_categories (
        id, event_id, name, color, description, total_quantity, price_gel,
        max_admissions_per_pass, allow_reentry, valid_from, valid_until,
        allowed_gate_ids_json, allowed_zone_ids_json, template_id, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `).run(
      id,
      req.params.eventId,
      d.name,
      d.color || '#4F46E5',
      d.description || '',
      d.totalQuantity,
      d.priceGel ?? 0,
      d.maxAdmissionsPerPass ?? 1,
      d.allowReentry ? 1 : 0,
      d.validFrom ?? null,
      d.validUntil ?? null,
      JSON.stringify(d.allowedGateIds || []),
      JSON.stringify(d.allowedZoneIds || []),
      d.templateId ?? null
    );

    writeAuditLog(db, {
      organizationId: req.auth!.organizationId,
      eventId: req.params.eventId,
      actorUserId: req.auth!.id,
      action: 'CATEGORY_CREATED',
      targetType: 'ticket_category',
      targetId: id,
      after: d,
    });
    broadcastEventUpdate(db, req.params.eventId);
    res.status(201).json({ category: db.prepare('SELECT * FROM ticket_categories WHERE id = ?').get(id) });
  });

  router.patch('/events/:eventId/categories/:categoryId', requireAuth, createRequireEventPermission(db, 'category:manage'), (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(1).max(100).optional(),
      color: z.string().optional(),
      description: z.string().optional(),
      totalQuantity: z.number().int().min(1).optional(),
      priceGel: z.number().min(0).optional(),
      maxAdmissionsPerPass: z.number().int().min(1).max(100).optional(),
      allowReentry: z.boolean().optional(),
      allowedGateIds: z.array(z.string()).optional(),
      allowedZoneIds: z.array(z.string()).optional(),
      templateId: z.string().nullable().optional(),
      isActive: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი მონაცემები' });

    const { eventId, categoryId } = req.params;
    const before = db.prepare('SELECT * FROM ticket_categories WHERE id = ? AND event_id = ?').get(categoryId, eventId);
    if (!before) return res.status(404).json({ error: 'კატეგორია ვერ მოიძებნა' });

    const d = parsed.data;
    const updates: Array<[string, unknown]> = [
      ['name', d.name],
      ['color', d.color],
      ['description', d.description],
      ['total_quantity', d.totalQuantity],
      ['price_gel', d.priceGel],
      ['max_admissions_per_pass', d.maxAdmissionsPerPass],
      ['allow_reentry', d.allowReentry === undefined ? undefined : d.allowReentry ? 1 : 0],
      ['allowed_gate_ids_json', d.allowedGateIds ? JSON.stringify(d.allowedGateIds) : undefined],
      ['allowed_zone_ids_json', d.allowedZoneIds ? JSON.stringify(d.allowedZoneIds) : undefined],
      ['template_id', d.templateId],
      ['is_active', d.isActive === undefined ? undefined : d.isActive ? 1 : 0],
    ];
    for (const [col, val] of updates) {
      if (val !== undefined) {
        db.prepare(`UPDATE ticket_categories SET ${col} = ? WHERE id = ? AND event_id = ?`).run(val as string | number | null, categoryId, eventId);
      }
    }

    writeAuditLog(db, {
      organizationId: req.auth!.organizationId,
      eventId,
      actorUserId: req.auth!.id,
      action: 'CATEGORY_UPDATED',
      targetType: 'ticket_category',
      targetId: categoryId,
      before,
      after: d,
    });
    broadcastEventUpdate(db, eventId);
    res.json({ category: db.prepare('SELECT * FROM ticket_categories WHERE id = ?').get(categoryId) });
  });

  // Guest Lists & Guests (20k+ paginated + Georgian normalized search)
  router.get('/events/:eventId/guest-lists', requireAuth, createRequireEventPermission(db, 'guest:view'), (req: AuthedRequest, res) => {
    const lists = db
      .prepare(`
        SELECT gl.*, tc.name as default_category_name,
          (SELECT COUNT(*) FROM guest_list_memberships glm WHERE glm.guest_list_id = gl.id) as guest_count
        FROM guest_lists gl
        LEFT JOIN ticket_categories tc ON tc.id = gl.default_category_id
        WHERE gl.event_id = ?
        ORDER BY gl.created_at ASC
      `)
      .all(req.params.eventId);
    res.json({ guestLists: lists });
  });

  router.post('/events/:eventId/guest-lists', requireAuth, createRequireEventPermission(db, 'guest:create'), (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(120),
      description: z.string().max(400).optional(),
      defaultCategoryId: z.string().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი სიის მონაცემები' });
    const id = generateId('gl');
    db.prepare(`INSERT INTO guest_lists (id, event_id, name, description, default_category_id) VALUES (?, ?, ?, ?, ?)`).run(
      id,
      req.params.eventId,
      parsed.data.name,
      parsed.data.description || '',
      parsed.data.defaultCategoryId ?? null
    );
    res.status(201).json({ guestList: db.prepare('SELECT * FROM guest_lists WHERE id = ?').get(id) });
  });

  router.get('/events/:eventId/guests', requireAuth, createRequireEventPermission(db, 'guest:view'), (req: AuthedRequest, res) => {
    const { eventId } = req.params;
    const q = normalizeSearchText(String(req.query.q || ''));
    const listId = String(req.query.listId || '');
    const vipOnly = req.query.vipOnly === 'true';
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(200, Math.max(10, Number(req.query.pageSize || 50)));
    const offset = (page - 1) * pageSize;

    const canSeePii = hasPermission(
      req.eventRole!.roleCode,
      'guest:view_pii',
      req.eventRole!.customGrants,
      req.eventRole!.customRevokes
    );

    const whereParts: string[] = ['g.event_id = ?'];
    const params: Array<string | number> = [eventId];

    if (q) {
      whereParts.push(`(g.normalized_search LIKE ? OR EXISTS (SELECT 1 FROM passes px WHERE px.guest_id = g.id AND UPPER(px.ticket_number) LIKE ?))`);
      params.push(`%${q}%`, `%${q.toUpperCase()}%`);
    }
    if (listId) {
      whereParts.push(`glm.guest_list_id = ?`);
      params.push(listId);
    }
    if (vipOnly) {
      whereParts.push(`g.is_vip = 1`);
    }

    const whereClause = whereParts.join(' AND ');

    const countRow = db
      .prepare(`
        SELECT COUNT(DISTINCT g.id) as total
        FROM guests g
        LEFT JOIN guest_list_memberships glm ON glm.guest_id = g.id
        WHERE ${whereClause}
      `)
      .get(...params) as { total: number };

    const rows = db
      .prepare(`
        SELECT
          g.id, g.first_name, g.last_name, g.full_name,
          ${canSeePii ? 'g.phone, g.email,' : "'' as phone, '' as email,"}
          g.company, g.notes, g.is_vip, g.created_at,
          glm.guest_list_id,
          gl.name as guest_list_name,
          COALESCE(p.category_id, glm.category_id, gl.default_category_id) as category_id,
          tc.name as category_name,
          tc.color as category_color,
          p.id as pass_id,
          p.ticket_number,
          p.status as pass_status,
          COALESCE(p.allowed_admissions, glm.allowed_attendees, 1) as allowed_admissions,
          COALESCE(p.used_admissions, 0) as used_admissions,
          EXISTS(SELECT 1 FROM qr_credentials qc WHERE qc.pass_id = p.id AND qc.is_active = 1) as has_qr
        FROM guests g
        LEFT JOIN guest_list_memberships glm ON glm.guest_id = g.id
        LEFT JOIN guest_lists gl ON gl.id = glm.guest_list_id
        LEFT JOIN passes p ON p.guest_id = g.id AND p.event_id = g.event_id AND p.status != 'voided'
        LEFT JOIN ticket_categories tc ON tc.id = COALESCE(p.category_id, glm.category_id, gl.default_category_id)
        WHERE ${whereClause}
        GROUP BY g.id
        ORDER BY g.created_at DESC
        LIMIT ? OFFSET ?
      `)
      .all(...params, pageSize, offset);

    res.json({
      guests: rows,
      total: Number(countRow.total),
      page,
      pageSize,
    });
  });

  router.post('/events/:eventId/guests', requireAuth, createRequireEventPermission(db, 'guest:create'), (req: AuthedRequest, res) => {
    const schema = z.object({
      firstName: z.string().min(1).max(100),
      lastName: z.string().max(100).optional(),
      phone: z.string().max(40).optional(),
      email: z.string().max(160).optional(),
      company: z.string().max(160).optional(),
      notes: z.string().max(500).optional(),
      isVip: z.boolean().optional(),
      guestListId: z.string().nullable().optional(),
      categoryId: z.string().nullable().optional(),
      allowedAttendees: z.number().int().min(1).max(50).optional(),
      issueQrImmediately: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'სტუმრის სახელი აუცილებელია' });

    const d = parsed.data;
    const { eventId } = req.params;
    const fullName = `${d.firstName.trim()} ${(d.lastName || '').trim()}`.trim();
    const norm = normalizeSearchText(`${fullName} ${d.phone || ''} ${d.email || ''} ${d.company || ''}`);

    // Duplicate warning check
    const duplicate = db
      .prepare('SELECT id, full_name FROM guests WHERE event_id = ? AND LOWER(full_name) = LOWER(?) LIMIT 1')
      .get(eventId, fullName) as { id: string; full_name: string } | undefined;

    try {
      const result = runInTransaction(db, () => {
        const guestId = generateId('gst');
        db.prepare(`
          INSERT INTO guests (
            id, organization_id, event_id, first_name, last_name, full_name,
            normalized_search, phone, email, company, notes, is_vip
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          guestId,
          req.auth!.organizationId,
          eventId,
          d.firstName.trim(),
          (d.lastName || '').trim(),
          fullName,
          norm,
          d.phone || '',
          d.email || '',
          d.company || '',
          d.notes || '',
          d.isVip ? 1 : 0
        );

        let targetListId = d.guestListId || null;
        if (!targetListId) {
          const defaultList = db.prepare('SELECT id FROM guest_lists WHERE event_id = ? LIMIT 1').get(eventId) as { id: string } | undefined;
          targetListId = defaultList?.id ?? null;
        }
        if (targetListId) {
          db.prepare(`
            INSERT INTO guest_list_memberships (id, guest_list_id, guest_id, category_id, allowed_attendees, notes, added_by)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(
            generateId('glm'),
            targetListId,
            guestId,
            d.categoryId ?? null,
            d.allowedAttendees ?? 1,
            d.notes || '',
            req.auth!.id
          );
        }

        let issuedPass: { id: string; ticketNumber: string } | null = null;
        if (d.issueQrImmediately && d.categoryId) {
          // Verify inventory & issue pass inside same transaction
          const cat = db.prepare('SELECT * FROM ticket_categories WHERE id = ? AND event_id = ?').get(d.categoryId, eventId) as Record<string, unknown> | undefined;
          if (!cat) throw new CheckinError(404, 'CATEGORY_NOT_FOUND', 'ბილეთის კატეგორია ვერ მოიძებნა');
          const activeCnt = (db.prepare(`SELECT COUNT(*) as cnt FROM passes WHERE category_id = ? AND status = 'active'`).get(d.categoryId) as { cnt: number }).cnt;
          if (activeCnt + 1 > Number(cat.total_quantity)) {
            throw new CheckinError(409, 'INSUFFICIENT_INVENTORY', 'ამ კატეგორიაში თავისუფალი ბილეთები ამოწურულია');
          }
          const passId = generateId('pass');
          const ticketNo = `EF-${Date.now().toString(36).toUpperCase().slice(-4)}${Math.floor(1000 + Math.random() * 9000)}`;
          const allowed = d.allowedAttendees ?? Number(cat.max_admissions_per_pass || 1);
          db.prepare(`
            INSERT INTO passes (
              id, event_id, category_id, guest_id, guest_list_id, ticket_number,
              pass_type, status, allowed_admissions, used_admissions, allow_reentry,
              template_id, issued_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, 0, ?, ?, ?)
          `).run(
            passId,
            eventId,
            d.categoryId,
            guestId,
            targetListId,
            ticketNo,
            allowed > 1 ? 'group_invitation' : 'named_invitation',
            allowed,
            cat.allow_reentry === 1 ? 1 : 0,
            cat.template_id ? String(cat.template_id) : null,
            req.auth!.id
          );
          const qr = createQrCredentialPayload(eventId, passId);
          db.prepare(`
            INSERT INTO qr_credentials (id, pass_id, event_id, token_hash, token_ciphertext, token_prefix, is_active)
            VALUES (?, ?, ?, ?, ?, ?, 1)
          `).run(generateId('qr'), passId, eventId, qr.tokenHash, qr.tokenCiphertext, qr.tokenPrefix);

          db.prepare(`
            UPDATE ticket_categories
            SET issued_quantity = (SELECT COUNT(*) FROM passes WHERE category_id = ? AND status = 'active')
            WHERE id = ?
          `).run(d.categoryId, d.categoryId);

          issuedPass = { id: passId, ticketNumber: ticketNo };
        }

        writeAuditLog(db, {
          organizationId: req.auth!.organizationId,
          eventId,
          actorUserId: req.auth!.id,
          action: 'GUEST_CREATED',
          targetType: 'guest',
          targetId: guestId,
          after: { fullName, issuedPass },
        });

        return { guestId, issuedPass };
      });

      broadcastEventUpdate(db, eventId);
      res.status(201).json({
        ...result,
        duplicateWarning: duplicate ? `მსგავსი სახელით სტუმარი უკვე სიაშია: ${duplicate.full_name}` : null,
      });
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });

  router.patch('/events/:eventId/guests/:guestId', requireAuth, createRequireEventPermission(db, 'guest:edit'), (req: AuthedRequest, res) => {
    const schema = z.object({
      firstName: z.string().min(1).optional(),
      lastName: z.string().optional(),
      phone: z.string().optional(),
      email: z.string().optional(),
      company: z.string().optional(),
      notes: z.string().optional(),
      isVip: z.boolean().optional(),
      guestListId: z.string().optional(),
      allowedAttendees: z.number().int().min(1).max(50).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი მონაცემები' });

    const { eventId, guestId } = req.params;
    const existing = db.prepare('SELECT * FROM guests WHERE id = ? AND event_id = ?').get(guestId, eventId) as Record<string, unknown> | undefined;
    if (!existing) return res.status(404).json({ error: 'სტუმარი ვერ მოიძებნა' });

    const d = parsed.data;
    const first = d.firstName ?? String(existing.first_name);
    const last = d.lastName ?? String(existing.last_name);
    const fullName = `${first} ${last}`.trim();
    const phone = d.phone ?? String(existing.phone || '');
    const email = d.email ?? String(existing.email || '');
    const company = d.company ?? String(existing.company || '');
    const norm = normalizeSearchText(`${fullName} ${phone} ${email} ${company}`);

    db.prepare(`
      UPDATE guests
      SET first_name = ?, last_name = ?, full_name = ?, normalized_search = ?,
          phone = ?, email = ?, company = ?, notes = ?, is_vip = ?, updated_at = datetime('now')
      WHERE id = ? AND event_id = ?
    `).run(
      first,
      last,
      fullName,
      norm,
      phone,
      email,
      company,
      d.notes ?? String(existing.notes || ''),
      d.isVip === undefined ? Number(existing.is_vip) : d.isVip ? 1 : 0,
      guestId,
      eventId
    );

    if (d.guestListId) {
      db.prepare('DELETE FROM guest_list_memberships WHERE guest_id = ?').run(guestId);
      db.prepare(`INSERT INTO guest_list_memberships (id, guest_list_id, guest_id, allowed_attendees, added_by) VALUES (?, ?, ?, ?, ?)`).run(
        generateId('glm'),
        d.guestListId,
        guestId,
        d.allowedAttendees ?? 1,
        req.auth!.id
      );
    } else if (d.allowedAttendees) {
      db.prepare('UPDATE guest_list_memberships SET allowed_attendees = ? WHERE guest_id = ?').run(d.allowedAttendees, guestId);
    }

    res.json({ ok: true });
  });

  router.delete('/events/:eventId/guests/:guestId', requireAuth, createRequireEventPermission(db, 'guest:delete'), (req: AuthedRequest, res) => {
    const { eventId, guestId } = req.params;
    const existing = db.prepare('SELECT full_name FROM guests WHERE id = ? AND event_id = ?').get(guestId, eventId);
    if (!existing) return res.status(404).json({ error: 'სტუმარი ვერ მოიძებნა' });
    db.prepare('DELETE FROM guests WHERE id = ? AND event_id = ?').run(guestId, eventId);
    writeAuditLog(db, {
      organizationId: req.auth!.organizationId,
      eventId,
      actorUserId: req.auth!.id,
      action: 'GUEST_DELETED',
      targetType: 'guest',
      targetId: guestId,
      before: existing,
    });
    res.json({ ok: true });
  });

  router.post('/events/:eventId/guests/bulk-delete', requireAuth, createRequireEventPermission(db, 'guest:delete'), (req: AuthedRequest, res) => {
    const schema = z.object({ guestIds: z.array(z.string()).min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'აირჩიეთ სტუმრები' });
    const { eventId } = req.params;
    runInTransaction(db, () => {
      const del = db.prepare('DELETE FROM guests WHERE id = ? AND event_id = ?');
      for (const id of parsed.data.guestIds) {
        del.run(id, eventId);
      }
    });
    res.json({ ok: true, deletedCount: parsed.data.guestIds.length });
  });

  router.post('/events/:eventId/guests/import', requireAuth, createRequireEventPermission(db, 'guest:import'), (req: AuthedRequest, res) => {
    const schema = z.object({
      guestListId: z.string().nullable().optional(),
      defaultCategoryId: z.string().nullable().optional(),
      rows: z.array(
        z.object({
          firstName: z.string().min(1),
          lastName: z.string().optional(),
          phone: z.string().optional(),
          email: z.string().optional(),
          company: z.string().optional(),
          notes: z.string().optional(),
          isVip: z.boolean().optional(),
          allowedAttendees: z.number().int().min(1).max(50).optional(),
        })
      ).min(1).max(5000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'იმპორტის მონაცემები არასწორია' });

    const { eventId } = req.params;
    let targetListId = parsed.data.guestListId ?? null;
    if (!targetListId) {
      const def = db.prepare('SELECT id FROM guest_lists WHERE event_id = ? LIMIT 1').get(eventId) as { id: string } | undefined;
      targetListId = def?.id ?? null;
    }

    let imported = 0;
    runInTransaction(db, () => {
      const insGuest = db.prepare(`
        INSERT INTO guests (id, organization_id, event_id, first_name, last_name, full_name, normalized_search, phone, email, company, notes, is_vip)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insMem = db.prepare(`
        INSERT INTO guest_list_memberships (id, guest_list_id, guest_id, category_id, allowed_attendees, notes, added_by)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of parsed.data.rows) {
        const gid = generateId('gst');
        const full = `${r.firstName.trim()} ${(r.lastName || '').trim()}`.trim();
        insGuest.run(
          gid,
          req.auth!.organizationId,
          eventId,
          r.firstName.trim(),
          (r.lastName || '').trim(),
          full,
          normalizeSearchText(`${full} ${r.phone || ''} ${r.email || ''} ${r.company || ''}`),
          r.phone || '',
          r.email || '',
          r.company || '',
          r.notes || '',
          r.isVip ? 1 : 0
        );
        if (targetListId) {
          insMem.run(
            generateId('glm'),
            targetListId,
            gid,
            parsed.data.defaultCategoryId ?? null,
            r.allowedAttendees ?? 1,
            r.notes || '',
            req.auth!.id
          );
        }
        imported++;
      }
      writeAuditLog(db, {
        organizationId: req.auth!.organizationId,
        eventId,
        actorUserId: req.auth!.id,
        action: 'GUESTS_IMPORTED',
        targetType: 'event',
        targetId: eventId,
        after: { importedCount: imported },
      });
    });

    res.status(201).json({ importedCount: imported });
  });

  // Passes & Bulk Generation
  router.get('/events/:eventId/passes', requireAuth, createRequireEventPermission(db, 'pass:view'), (req: AuthedRequest, res) => {
    const passes = db
      .prepare(`
        SELECT p.*, tc.name as category_name, tc.color as category_color,
               g.full_name as guest_name, g.company as guest_company,
               it.name as template_name,
               EXISTS(SELECT 1 FROM qr_credentials qc WHERE qc.pass_id = p.id AND qc.is_active = 1) as has_qr
        FROM passes p
        JOIN ticket_categories tc ON tc.id = p.category_id
        LEFT JOIN guests g ON g.id = p.guest_id
        LEFT JOIN invitation_templates it ON it.id = p.template_id
        WHERE p.event_id = ?
        ORDER BY p.issued_at DESC
        LIMIT 500
      `)
      .all(req.params.eventId);
    res.json({ passes });
  });

  router.post('/events/:eventId/passes/batch', requireAuth, createRequireEventPermission(db, 'pass:issue'), (req: AuthedRequest, res) => {
    const schema = z.object({
      categoryId: z.string(),
      quantity: z.number().int().min(1).max(2000),
      allowedAdmissionsPerPass: z.number().int().min(1).max(50).default(1),
      passType: z.enum(['unnamed_ticket', 'named_invitation', 'group_invitation', 'staff_pass']).default('unnamed_ticket'),
      templateId: z.string().nullable().optional(),
      batchName: z.string().min(1).max(120).optional(),
      guestIds: z.array(z.string()).optional(),
      notes: z.string().max(400).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი ბილეთების პარტიის პარამეტრები' });

    try {
      const result = issuePassBatchTransaction(db, {
        organizationId: req.auth!.organizationId,
        eventId: req.params.eventId,
        categoryId: parsed.data.categoryId,
        quantity: parsed.data.quantity,
        allowedAdmissionsPerPass: parsed.data.allowedAdmissionsPerPass,
        passType: parsed.data.passType,
        templateId: parsed.data.templateId,
        batchName: parsed.data.batchName || `Batch ${new Date().toISOString().slice(0, 10)}`,
        actorUserId: req.auth!.id,
        guestIds: parsed.data.guestIds,
        notes: parsed.data.notes,
      });
      broadcastEventUpdate(db, req.params.eventId);
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });

  // Issue 1..100 passes for a specific recipient (or unnamed) and return full QR payloads ready for instant design download
  router.post('/events/:eventId/passes/issue-bundle', requireAuth, createRequireEventPermission(db, 'pass:issue'), async (req: AuthedRequest, res) => {
    const schema = z.object({
      categoryId: z.string().min(1),
      recipientName: z.string().max(160).optional(),
      recipientPhone: z.string().max(60).optional(),
      guestListId: z.string().nullable().optional(),
      quantity: z.number().int().min(1).max(100),
      issueMode: z.enum(['individual', 'group']).default('individual'),
      templateId: z.string().nullable().optional(),
      isVip: z.boolean().optional(),
      notes: z.string().max(400).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი ბილეთების პარამეტრები' });

    const { eventId } = req.params;
    const d = parsed.data;
    const trimmedName = (d.recipientName || '').trim();

    try {
      let guestId: string | null = null;
      let guestRecord: Record<string, unknown> | undefined;

      if (trimmedName) {
        const parts = trimmedName.split(/\s+/);
        const firstName = parts[0] || trimmedName;
        const lastName = parts.slice(1).join(' ');
        const phone = (d.recipientPhone || '').trim();

        const catRow = db
          .prepare('SELECT name FROM ticket_categories WHERE id = ? AND event_id = ?')
          .get(d.categoryId, eventId) as { name: string } | undefined;
        const isVipGuest = d.isVip ?? Boolean(catRow?.name.toLowerCase().includes('vip'));

        let listId = d.guestListId || null;
        if (!listId) {
          const matchedList = db
            .prepare(
              isVipGuest
                ? `SELECT id FROM guest_lists WHERE event_id = ? ORDER BY CASE WHEN LOWER(name) LIKE '%vip%' THEN 0 ELSE 1 END, created_at ASC LIMIT 1`
                : `SELECT id FROM guest_lists WHERE event_id = ? ORDER BY CASE WHEN LOWER(name) LIKE '%main%' THEN 0 ELSE 1 END, created_at ASC LIMIT 1`
            )
            .get(eventId) as { id: string } | undefined;
          listId = matchedList?.id || null;
          if (!listId) {
            listId = generateId('gl');
            db.prepare(
              `INSERT INTO guest_lists (id, event_id, name, description, default_category_id) VALUES (?, ?, 'Main Guest List', 'ძირითადი სია', ?)`
            ).run(listId, eventId, d.categoryId);
          }
        }

        guestId = generateId('gst');
        db.prepare(`
          INSERT INTO guests (
            id, organization_id, event_id, first_name, last_name, full_name,
            normalized_search, phone, email, company, notes, is_vip
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?)
        `).run(
          guestId,
          req.auth!.organizationId,
          eventId,
          firstName,
          lastName,
          trimmedName,
          normalizeSearchText(`${trimmedName} ${phone}`),
          phone,
          d.notes || '',
          isVipGuest ? 1 : 0
        );

        if (listId) {
          db.prepare(`
            INSERT INTO guest_list_memberships (
              id, guest_list_id, guest_id, category_id, allowed_attendees, notes, added_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(
            generateId('glm'),
            listId,
            guestId,
            d.categoryId,
            d.quantity,
            d.notes || '',
            req.auth!.id
          );
        }

        guestRecord = db.prepare('SELECT * FROM guests WHERE id = ?').get(guestId) as Record<string, unknown> | undefined;
      }

      const batchQty = d.issueMode === 'group' ? 1 : d.quantity;
      const admissionsPerPass = d.issueMode === 'group' ? d.quantity : 1;
      const passType =
        d.issueMode === 'group'
          ? 'group_invitation'
          : trimmedName
            ? 'named_invitation'
            : 'unnamed_ticket';

      const guestIds = guestId ? Array.from({ length: batchQty }, () => guestId!) : undefined;

      const batchResult = issuePassBatchTransaction(db, {
        organizationId: req.auth!.organizationId,
        eventId,
        categoryId: d.categoryId,
        quantity: batchQty,
        allowedAdmissionsPerPass: admissionsPerPass,
        passType,
        templateId: d.templateId,
        batchName: trimmedName ? `${trimmedName} (${d.quantity})` : `Bundle (${d.quantity})`,
        actorUserId: req.auth!.id,
        guestIds,
        notes: d.notes,
      });

      const items = [];
      for (const created of batchResult.passes) {
        const passRow = db
          .prepare(`
            SELECT p.*, tc.name as category_name, g.full_name as guest_name, e.name as event_name, e.start_at, e.venue_name
            FROM passes p
            JOIN ticket_categories tc ON tc.id = p.category_id
            JOIN events e ON e.id = p.event_id
            LEFT JOIN guests g ON g.id = p.guest_id
            WHERE p.id = ? AND p.event_id = ?
          `)
          .get(created.id, eventId) as Record<string, unknown> | undefined;
        if (!passRow) continue;
        const rawToken = getAuthorizedPassQrToken(db, created.id, eventId);
        if (!rawToken) continue;
        const qrDataUrl = await QRCode.toDataURL(rawToken, {
          errorCorrectionLevel: 'H',
          margin: 2,
          width: 440,
        });
        items.push({ pass: passRow, qrDataUrl, qrToken: rawToken });
      }

      broadcastEventUpdate(db, eventId);
      res.status(201).json({
        guest: guestRecord || null,
        issuedCount: items.length,
        items,
      });
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });

  router.post('/events/:eventId/passes/:passId/revoke', requireAuth, createRequireEventPermission(db, 'pass:revoke'), (req: AuthedRequest, res) => {
    const reason = String(req.body?.reason || 'გაუქმებულია');
    try {
      const result = revokePassTransaction(db, {
        organizationId: req.auth!.organizationId,
        eventId: req.params.eventId,
        passId: req.params.passId,
        actorUserId: req.auth!.id,
        reason,
      });
      broadcastEventUpdate(db, req.params.eventId);
      res.json(result);
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });

  router.post('/events/:eventId/passes/:passId/reissue', requireAuth, createRequireEventPermission(db, 'pass:issue'), (req: AuthedRequest, res) => {
    try {
      const result = reissuePassQrTransaction(db, {
        organizationId: req.auth!.organizationId,
        eventId: req.params.eventId,
        passId: req.params.passId,
        actorUserId: req.auth!.id,
      });
      broadcastEventUpdate(db, req.params.eventId);
      res.json(result);
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });

  router.post('/events/:eventId/passes/:passId/assign-guest', requireAuth, createRequireEventPermission(db, 'pass:issue'), (req: AuthedRequest, res) => {
    const schema = z.object({ guestId: z.string() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'მიუთითეთ სტუმარი' });
    const { eventId, passId } = req.params;
    const upd = db.prepare('UPDATE passes SET guest_id = ? WHERE id = ? AND event_id = ?').run(parsed.data.guestId, passId, eventId);
    if (upd.changes === 0) return res.status(404).json({ error: 'ბილეთი ვერ მოიძებნა' });
    writeAuditLog(db, {
      organizationId: req.auth!.organizationId,
      eventId,
      actorUserId: req.auth!.id,
      action: 'PASS_ASSIGNED_TO_GUEST',
      targetType: 'pass',
      targetId: passId,
      after: { guestId: parsed.data.guestId },
    });
    res.json({ ok: true });
  });

  router.post('/events/:eventId/passes/:passId/zone-exception', requireAuth, createRequireEventPermission(db, 'access:manage'), (req: AuthedRequest, res) => {
    const schema = z.object({ zoneId: z.string(), allowed: z.boolean() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი ზონის პარამეტრი' });
    db.prepare(`
      INSERT INTO pass_access_permissions (id, pass_id, zone_id, allowed)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(pass_id, zone_id) DO UPDATE SET allowed = excluded.allowed
    `).run(generateId('pap'), req.params.passId, parsed.data.zoneId, parsed.data.allowed ? 1 : 0);
    res.json({ ok: true });
  });

  // Authorized QR retrieval (only for ticket/event/org managers — never door_staff!)
  router.get('/events/:eventId/passes/:passId/qr', requireAuth, createRequireEventPermission(db, 'pass:issue'), async (req: AuthedRequest, res) => {
    const { eventId, passId } = req.params;
    const pass = db
      .prepare(`
        SELECT p.*, tc.name as category_name, g.full_name as guest_name, e.name as event_name, e.start_at, e.venue_name
        FROM passes p
        JOIN ticket_categories tc ON tc.id = p.category_id
        JOIN events e ON e.id = p.event_id
        LEFT JOIN guests g ON g.id = p.guest_id
        WHERE p.id = ? AND p.event_id = ?
      `)
      .get(passId, eventId) as Record<string, unknown> | undefined;

    if (!pass) return res.status(404).json({ error: 'ბილეთი ვერ მოიძებნა' });
    const rawToken = getAuthorizedPassQrToken(db, passId, eventId);
    if (!rawToken) return res.status(404).json({ error: 'აქტიური QR კოდი ვერ მოიძებნა' });

    const dataUrl = await QRCode.toDataURL(rawToken, {
      errorCorrectionLevel: 'H',
      margin: 2,
      width: 512,
      color: { dark: '#000000', light: '#FFFFFF' },
    });

    res.json({
      pass,
      qrToken: rawToken,
      qrDataUrl: dataUrl,
    });
  });

  router.post('/events/:eventId/passes/bulk-qr', requireAuth, createRequireEventPermission(db, 'pass:issue'), async (req: AuthedRequest, res) => {
    const schema = z.object({ passIds: z.array(z.string()).min(1).max(300) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'აირჩიეთ ბილეთები' });
    const { eventId } = req.params;

    const items = [];
    for (const passId of parsed.data.passIds) {
      const pass = db
        .prepare(`
          SELECT p.*, tc.name as category_name, g.full_name as guest_name, e.name as event_name, e.start_at, e.venue_name
          FROM passes p
          JOIN ticket_categories tc ON tc.id = p.category_id
          JOIN events e ON e.id = p.event_id
          LEFT JOIN guests g ON g.id = p.guest_id
          WHERE p.id = ? AND p.event_id = ?
        `)
        .get(passId, eventId) as Record<string, unknown> | undefined;
      if (!pass) continue;
      const rawToken = getAuthorizedPassQrToken(db, passId, eventId);
      if (!rawToken) continue;
      const qrDataUrl = await QRCode.toDataURL(rawToken, { errorCorrectionLevel: 'H', margin: 2, width: 420 });
      items.push({ pass, qrDataUrl });
    }
    res.json({ items });
  });

  // Invitation Templates & Design Studio
  router.get('/events/:eventId/templates', requireAuth, createRequireEventPermission(db, 'template:view'), (req: AuthedRequest, res) => {
    const templates = db
      .prepare('SELECT * FROM invitation_templates WHERE organization_id = ? AND (event_id = ? OR event_id IS NULL) ORDER BY created_at DESC')
      .all(req.auth!.organizationId, req.params.eventId) as Array<Record<string, unknown>>;

    const withElements = templates.map((t) => ({
      ...t,
      elements: db
        .prepare('SELECT * FROM template_elements WHERE template_id = ? ORDER BY z_index ASC')
        .all(String(t.id)),
    }));
    res.json({ templates: withElements });
  });

  router.post('/events/:eventId/templates/restore-defaults', requireAuth, createRequireEventPermission(db, 'template:manage'), (req: AuthedRequest, res) => {
    const ev = db
      .prepare('SELECT id, organization_id, name, venue_name, start_at, has_vip FROM events WHERE id = ?')
      .get(req.params.eventId) as
      | { id: string; organization_id: string; name: string; venue_name: string; start_at: string; has_vip: number }
      | undefined;
    if (!ev) return res.status(404).json({ error: 'ღონისძიება ვერ მოიძებნა' });

    runInTransaction(db, () => {
      insertPresetTemplatesForEvent(db, {
        organizationId: ev.organization_id,
        eventId: ev.id,
        eventName: ev.name,
        venueName: ev.venue_name,
        startAt: ev.start_at,
        hasVip: ev.has_vip !== 0,
        createdBy: req.auth!.id,
      });
    });

    const templates = db
      .prepare('SELECT * FROM invitation_templates WHERE organization_id = ? AND (event_id = ? OR event_id IS NULL) ORDER BY created_at DESC')
      .all(req.auth!.organizationId, req.params.eventId) as Array<Record<string, unknown>>;
    const withElements = templates.map((t) => ({
      ...t,
      elements: db
        .prepare('SELECT * FROM template_elements WHERE template_id = ? ORDER BY z_index ASC')
        .all(String(t.id)),
    }));
    res.status(201).json({ templates: withElements });
  });

  const elementSchema = z.object({
    id: z.string().optional(),
    elementType: z.enum(['qr', 'placeholder', 'text']),
    placeholderKey: z.string().max(64).optional(),
    textContent: z.string().max(300).optional(),
    x: z.number(),
    y: z.number(),
    width: z.number().min(20),
    height: z.number().min(20),
    fontFamily: z.string().optional(),
    fontSize: z.number().int().min(8).max(140).optional(),
    fontWeight: z.string().optional(),
    color: z.string().optional(),
    align: z.enum(['left', 'center', 'right']).optional(),
    zIndex: z.number().int().optional(),
  });

  router.post('/events/:eventId/templates', requireAuth, createRequireEventPermission(db, 'template:manage'), (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(1).max(120),
      orientation: z.enum(['portrait', 'landscape']).default('portrait'),
      width: z.number().int().min(300).max(4000).default(900),
      height: z.number().int().min(300).max(4000).default(1200),
      backgroundUrl: z.string().max(5_000_000).optional(),
      backgroundColor: z.string().optional(),
      elements: z.array(elementSchema).default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'შაბლონის მონაცემები არასწორია' });

    const d = parsed.data;
    const tplId = generateId('tpl');
    runInTransaction(db, () => {
      db.prepare(`
        INSERT INTO invitation_templates (
          id, organization_id, event_id, name, orientation, width, height, background_url, background_color, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        tplId,
        req.auth!.organizationId,
        req.params.eventId,
        d.name,
        d.orientation,
        d.width,
        d.height,
        d.backgroundUrl || '',
        d.backgroundColor || '#111827',
        req.auth!.id
      );

      const insEl = db.prepare(`
        INSERT INTO template_elements (
          id, template_id, element_type, placeholder_key, text_content,
          x, y, width, height, font_family, font_size, font_weight, color, align, z_index
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      d.elements.forEach((el, idx) => {
        insEl.run(
          generateId('el'),
          tplId,
          el.elementType,
          el.placeholderKey || '',
          el.textContent || '',
          el.x,
          el.y,
          el.width,
          el.height,
          el.fontFamily || 'Plus Jakarta Sans',
          el.fontSize || 28,
          el.fontWeight || '600',
          el.color || '#FFFFFF',
          el.align || 'center',
          el.zIndex ?? idx + 1
        );
      });
    });

    const created = db.prepare('SELECT * FROM invitation_templates WHERE id = ?').get(tplId);
    const elements = db.prepare('SELECT * FROM template_elements WHERE template_id = ? ORDER BY z_index ASC').all(tplId);
    res.status(201).json({ template: { ...created, elements } });
  });

  router.patch('/events/:eventId/templates/:templateId', requireAuth, createRequireEventPermission(db, 'template:manage'), (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(1).max(120).optional(),
      orientation: z.enum(['portrait', 'landscape']).optional(),
      width: z.number().int().min(300).max(4000).optional(),
      height: z.number().int().min(300).max(4000).optional(),
      backgroundUrl: z.string().max(5_000_000).optional(),
      backgroundColor: z.string().optional(),
      elements: z.array(elementSchema).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'შაბლონის მონაცემები არასწორია' });

    const { templateId } = req.params;
    const existing = db.prepare('SELECT * FROM invitation_templates WHERE id = ?').get(templateId);
    if (!existing) return res.status(404).json({ error: 'შაბლონი ვერ მოიძებნა' });

    const d = parsed.data;
    runInTransaction(db, () => {
      if (d.name !== undefined) db.prepare(`UPDATE invitation_templates SET name = ?, updated_at = datetime('now') WHERE id = ?`).run(d.name, templateId);
      if (d.orientation !== undefined) db.prepare(`UPDATE invitation_templates SET orientation = ?, updated_at = datetime('now') WHERE id = ?`).run(d.orientation, templateId);
      if (d.width !== undefined) db.prepare(`UPDATE invitation_templates SET width = ?, updated_at = datetime('now') WHERE id = ?`).run(d.width, templateId);
      if (d.height !== undefined) db.prepare(`UPDATE invitation_templates SET height = ?, updated_at = datetime('now') WHERE id = ?`).run(d.height, templateId);
      if (d.backgroundUrl !== undefined) db.prepare(`UPDATE invitation_templates SET background_url = ?, updated_at = datetime('now') WHERE id = ?`).run(d.backgroundUrl, templateId);
      if (d.backgroundColor !== undefined) db.prepare(`UPDATE invitation_templates SET background_color = ?, updated_at = datetime('now') WHERE id = ?`).run(d.backgroundColor, templateId);

      if (d.elements) {
        db.prepare('DELETE FROM template_elements WHERE template_id = ?').run(templateId);
        const insEl = db.prepare(`
          INSERT INTO template_elements (
            id, template_id, element_type, placeholder_key, text_content,
            x, y, width, height, font_family, font_size, font_weight, color, align, z_index
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        d.elements.forEach((el, idx) => {
          insEl.run(
            generateId('el'),
            templateId,
            el.elementType,
            el.placeholderKey || '',
            el.textContent || '',
            el.x,
            el.y,
            el.width,
            el.height,
            el.fontFamily || 'Plus Jakarta Sans',
            el.fontSize || 28,
            el.fontWeight || '600',
            el.color || '#FFFFFF',
            el.align || 'center',
            el.zIndex ?? idx + 1
          );
        });
      }
    });

    const updated = db.prepare('SELECT * FROM invitation_templates WHERE id = ?').get(templateId);
    const elements = db.prepare('SELECT * FROM template_elements WHERE template_id = ? ORDER BY z_index ASC').all(templateId);
    res.json({ template: { ...updated, elements } });
  });

  router.post('/events/:eventId/templates/:templateId/duplicate', requireAuth, createRequireEventPermission(db, 'template:manage'), (req: AuthedRequest, res) => {
    const src = db.prepare('SELECT * FROM invitation_templates WHERE id = ?').get(req.params.templateId) as Record<string, unknown> | undefined;
    if (!src) return res.status(404).json({ error: 'შაბლონი ვერ მოიძებნა' });
    const elements = db.prepare('SELECT * FROM template_elements WHERE template_id = ?').all(String(src.id)) as Array<Record<string, unknown>>;
    const newId = generateId('tpl');
    runInTransaction(db, () => {
      db.prepare(`
        INSERT INTO invitation_templates (
          id, organization_id, event_id, name, orientation, width, height, background_url, background_color, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        newId,
        req.auth!.organizationId,
        req.params.eventId,
        `${String(src.name)} (ასლი)`,
        String(src.orientation),
        Number(src.width),
        Number(src.height),
        src.background_url ? String(src.background_url) : null,
        String(src.background_color),
        req.auth!.id
      );
      const insEl = db.prepare(`
        INSERT INTO template_elements (
          id, template_id, element_type, placeholder_key, text_content,
          x, y, width, height, font_family, font_size, font_weight, color, align, z_index
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const el of elements) {
        insEl.run(
          generateId('el'),
          newId,
          String(el.element_type),
          el.placeholder_key ? String(el.placeholder_key) : null,
          el.text_content ? String(el.text_content) : null,
          Number(el.x),
          Number(el.y),
          Number(el.width),
          Number(el.height),
          String(el.font_family),
          Number(el.font_size),
          String(el.font_weight),
          String(el.color),
          String(el.align),
          Number(el.z_index)
        );
      }
    });
    res.status(201).json({ templateId: newId });
  });

  router.post('/events/:eventId/invitation-artifacts', requireAuth, createRequireEventPermission(db, 'pass:issue'), (req: AuthedRequest, res) => {
    const schema = z.object({
      passIds: z.array(z.string()).min(1),
      templateId: z.string().nullable().optional(),
      format: z.enum(['png', 'pdf', 'zip']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი მონაცემები' });
    runInTransaction(db, () => {
      const ins = db.prepare(`INSERT INTO invitation_artifacts (id, event_id, pass_id, template_id, format, generated_by) VALUES (?, ?, ?, ?, ?, ?)`);
      for (const pid of parsed.data.passIds) {
        ins.run(generateId('art'), req.params.eventId, pid, parsed.data.templateId ?? null, parsed.data.format, req.auth!.id);
      }
    });
    res.status(201).json({ ok: true, count: parsed.data.passIds.length });
  });

  // Door Check-in: Verify QR / Admit / Manual Search / Zone Scan / Reversal
  router.post('/events/:eventId/checkin/verify', requireAuth, (req: AuthedRequest, res, next) => {
    const isZone = Boolean(req.body?.isZoneCheckpoint);
    return createRequireEventPermission(db, isZone ? 'checkin:zone_scan' : 'checkin:scan')(req, res, next);
  }, (req: AuthedRequest, res) => {
    const schema = z.object({
      code: z.string().min(1),
      gateId: z.string().nullable().optional(),
      zoneId: z.string().nullable().optional(),
      isZoneCheckpoint: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'კოდი ცარიელია' });

    const result = verifyQrForEvent(db, {
      eventId: req.params.eventId,
      code: parsed.data.code,
      gateId: parsed.data.gateId ?? null,
      zoneId: parsed.data.zoneId ?? null,
      operatorUserId: req.auth!.id,
      isZoneCheckpoint: parsed.data.isZoneCheckpoint,
    });
    res.json(result);
  });

  router.post('/events/:eventId/checkin/admit', requireAuth, (req: AuthedRequest, res, next) => {
    const isZone = Boolean(req.body?.isZoneCheckpoint);
    return createRequireEventPermission(db, isZone ? 'checkin:zone_scan' : 'checkin:scan')(req, res, next);
  }, (req: AuthedRequest, res) => {
    const schema = z.object({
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
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი შესვლის მოთხოვნა' });

    try {
      const result = admitPassTransaction(db, {
        eventId: req.params.eventId,
        passId: parsed.data.passId,
        operatorUserId: req.auth!.id,
        gateId: parsed.data.gateId ?? null,
        zoneId: parsed.data.zoneId ?? null,
        method: parsed.data.method,
        peopleCount: parsed.data.peopleCount,
        idempotencyKey: parsed.data.idempotencyKey,
        isZoneCheckpoint: parsed.data.isZoneCheckpoint,
        isReentry: parsed.data.isReentry,
        zoneDirection: parsed.data.zoneDirection,
        notes: parsed.data.notes,
      });
      broadcastEventUpdate(db, req.params.eventId);
      res.json(result);
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });

  router.post('/events/:eventId/checkin/manual-guest', requireAuth, createRequireEventPermission(db, 'checkin:manual'), (req: AuthedRequest, res) => {
    const schema = z.object({
      guestId: z.string().min(1),
      gateId: z.string().nullable().optional(),
      zoneId: z.string().nullable().optional(),
      peopleCount: z.number().int().min(1).max(50).default(1),
      idempotencyKey: z.string().min(4).max(120),
      notes: z.string().max(400).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'არასწორი მონაცემები' });

    try {
      const result = admitGuestWithoutQrTransaction(db, {
        eventId: req.params.eventId,
        guestId: parsed.data.guestId,
        operatorUserId: req.auth!.id,
        gateId: parsed.data.gateId ?? null,
        zoneId: parsed.data.zoneId ?? null,
        peopleCount: parsed.data.peopleCount,
        idempotencyKey: parsed.data.idempotencyKey,
        notes: parsed.data.notes,
      });
      broadcastEventUpdate(db, req.params.eventId);
      res.json(result);
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });

  router.post('/events/:eventId/checkin/reverse', requireAuth, createRequireEventPermission(db, 'checkin:reverse'), (req: AuthedRequest, res) => {
    const schema = z.object({
      transactionId: z.string().min(1),
      reason: z.string().min(2).max(300),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'მიუთითეთ გაუქმების მიზეზი' });

    try {
      const result = reverseAdmissionTransaction(db, {
        organizationId: req.auth!.organizationId,
        eventId: req.params.eventId,
        transactionId: parsed.data.transactionId,
        operatorUserId: req.auth!.id,
        reason: parsed.data.reason,
      });
      broadcastEventUpdate(db, req.params.eventId);
      res.json(result);
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });

  router.get('/events/:eventId/checkin/logs', requireAuth, createRequireEventPermission(db, 'checkin:view_logs'), (req: AuthedRequest, res) => {
    const { eventId } = req.params;
    const isDoorOnly = req.eventRole!.roleCode === 'door_staff';

    const admissions = db
      .prepare(`
        SELECT at.*, p.ticket_number, tc.name as category_name,
               g.full_name as guest_name, eg.name as gate_name,
               az.name as zone_name, u.full_name as operator_name
        FROM admission_transactions at
        LEFT JOIN passes p ON p.id = at.pass_id
        LEFT JOIN ticket_categories tc ON tc.id = p.category_id
        LEFT JOIN guests g ON g.id = at.guest_id
        LEFT JOIN entry_gates eg ON eg.id = at.gate_id
        LEFT JOIN access_zones az ON az.id = at.zone_id
        LEFT JOIN users u ON u.id = at.operator_user_id
        WHERE at.event_id = ? ${isDoorOnly ? 'AND at.operator_user_id = ?' : ''}
        ORDER BY at.created_at DESC
        LIMIT 300
      `)
      .all(...(isDoorOnly ? [eventId, req.auth!.id] : [eventId]));

    const scanAttempts = db
      .prepare(`
        SELECT sa.*, eg.name as gate_name, az.name as zone_name, u.full_name as operator_name, p.ticket_number
        FROM scan_attempts sa
        LEFT JOIN entry_gates eg ON eg.id = sa.gate_id
        LEFT JOIN access_zones az ON az.id = sa.zone_id
        LEFT JOIN users u ON u.id = sa.operator_user_id
        LEFT JOIN passes p ON p.id = sa.pass_id
        WHERE sa.event_id = ? ${isDoorOnly ? 'AND sa.operator_user_id = ?' : ''}
        ORDER BY sa.created_at DESC
        LIMIT 200
      `)
      .all(...(isDoorOnly ? [eventId, req.auth!.id] : [eventId]));

    const zoneLogs = db
      .prepare(`
        SELECT azl.*, az.name as zone_name, eg.name as gate_name, g.full_name as guest_name, p.ticket_number, u.full_name as operator_name
        FROM access_zone_logs azl
        JOIN access_zones az ON az.id = azl.zone_id
        LEFT JOIN entry_gates eg ON eg.id = azl.gate_id
        LEFT JOIN guests g ON g.id = azl.guest_id
        LEFT JOIN passes p ON p.id = azl.pass_id
        LEFT JOIN users u ON u.id = azl.operator_user_id
        WHERE azl.event_id = ?
        ORDER BY azl.created_at DESC
        LIMIT 200
      `)
      .all(eventId);

    res.json({ admissions, scanAttempts, zoneLogs });
  });

  router.get('/events/:eventId/audit-logs', requireAuth, createRequireEventPermission(db, 'audit:view'), (req: AuthedRequest, res) => {
    const logs = db
      .prepare(`
        SELECT al.*, u.full_name as actor_name, u.email as actor_email
        FROM audit_logs al
        LEFT JOIN users u ON u.id = al.actor_user_id
        WHERE al.organization_id = ? AND (al.event_id = ? OR al.event_id IS NULL)
        ORDER BY al.created_at DESC
        LIMIT 300
      `)
      .all(req.auth!.organizationId, req.params.eventId);
    res.json({ auditLogs: logs });
  });

  router.get('/events/:eventId/reports', requireAuth, createRequireEventPermission(db, 'report:view'), (req: AuthedRequest, res) => {
    const { eventId } = req.params;
    const stats = getEventLiveStats(db, eventId);
    const unusedInvitations = db
      .prepare(`
        SELECT p.id, p.ticket_number, p.allowed_admissions, p.issued_at,
               tc.name as category_name, g.full_name as guest_name, g.company as guest_company
        FROM passes p
        JOIN ticket_categories tc ON tc.id = p.category_id
        LEFT JOIN guests g ON g.id = p.guest_id
        WHERE p.event_id = ? AND p.status = 'active' AND p.used_admissions = 0
        ORDER BY p.issued_at DESC
        LIMIT 500
      `)
      .all(eventId);

    const guestListAttendance = db
      .prepare(`
        SELECT gl.id, gl.name,
               COUNT(DISTINCT glm.guest_id) as total_guests,
               COUNT(DISTINCT CASE WHEN p.used_admissions > 0 THEN glm.guest_id END) as checked_in_guests
        FROM guest_lists gl
        LEFT JOIN guest_list_memberships glm ON glm.guest_list_id = gl.id
        LEFT JOIN passes p ON p.guest_id = glm.guest_id AND p.event_id = gl.event_id AND p.status = 'active'
        WHERE gl.event_id = ?
        GROUP BY gl.id
      `)
      .all(eventId);

    res.json({ stats, unusedInvitations, guestListAttendance });
  });

  // Public invitation registration (no login) + admin invitation management
  registerPublicInviteRoutes(router, db);
  registerAdminInviteRoutes(router, db, requireAuth, (eventId) => broadcastEventUpdate(db, eventId));
  // Universal scanner + event summary
  registerWorkspaceRoutes(router, db, requireAuth, (eventId) => broadcastEventUpdate(db, eventId));

  return router;
}
