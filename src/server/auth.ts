import { NextFunction, Request, Response } from 'express';
import { DatabaseSync } from 'node:sqlite';
import { PermissionCode, RoleCode, hasPermission, resolveEffectivePermissions } from '../lib/domain';
import { hashToken } from './crypto';

export interface AuthUserContext {
  id: string;
  email: string;
  fullName: string;
  phone: string;
  organizationId: string;
  organizationName: string;
  orgRoleCode: RoleCode;
  customGrants: string[];
  customRevokes: string[];
}

export interface AuthedRequest extends Request {
  auth?: AuthUserContext;
  eventRole?: {
    roleCode: RoleCode;
    assignedGateId: string | null;
    allowedZoneIds: string[];
    customGrants: string[];
    customRevokes: string[];
  };
}

export const SESSION_COOKIE_NAME = 'ef_session';

export function extractSessionToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) {
    return cookieToken;
  }
  return null;
}

export function loadAuthContext(db: DatabaseSync, rawToken: string): AuthUserContext | null {
  const tokenHash = hashToken(rawToken);
  const row = db
    .prepare(`
      SELECT
        u.id as user_id,
        u.email,
        u.full_name,
        u.phone,
        u.is_active as user_active,
        s.expires_at,
        om.organization_id,
        o.name as org_name,
        r.code as role_code,
        om.custom_grants_json,
        om.custom_revokes_json,
        om.is_active as member_active
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      JOIN organization_memberships om ON om.user_id = u.id
      JOIN organizations o ON o.id = om.organization_id
      JOIN roles r ON r.id = om.role_id
      WHERE s.token_hash = ?
      LIMIT 1
    `)
    .get(tokenHash) as Record<string, unknown> | undefined;

  if (!row) return null;
  if (row.user_active !== 1 || row.member_active !== 1) return null;
  if (new Date(String(row.expires_at)) < new Date()) return null;

  return {
    id: String(row.user_id),
    email: String(row.email),
    fullName: String(row.full_name),
    phone: String(row.phone || ''),
    organizationId: String(row.organization_id),
    organizationName: String(row.org_name),
    orgRoleCode: String(row.role_code) as RoleCode,
    customGrants: JSON.parse(String(row.custom_grants_json || '[]')),
    customRevokes: JSON.parse(String(row.custom_revokes_json || '[]')),
  };
}

export function createRequireAuth(db: DatabaseSync) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const token = extractSessionToken(req);
    if (!token) {
      return res.status(401).json({ error: 'ავტორიზაცია აუცილებელია' });
    }
    const ctx = loadAuthContext(db, token);
    if (!ctx) {
      return res.status(401).json({ error: 'სესია არავალიდურია ან ვადა გაუვიდა' });
    }
    req.auth = ctx;
    next();
  };
}

export function requireOrgPermission(permission: PermissionCode) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.auth) {
      return res.status(401).json({ error: 'ავტორიზაცია აუცილებელია' });
    }
    if (!hasPermission(req.auth.orgRoleCode, permission, req.auth.customGrants, req.auth.customRevokes)) {
      return res.status(403).json({
        error: 'არასაკმარისი უფლებები ამ ოპერაციისთვის',
        requiredPermission: permission,
      });
    }
    next();
  };
}

export function createRequireEventPermission(db: DatabaseSync, permission: PermissionCode) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.auth) {
      return res.status(401).json({ error: 'ავტორიზაცია აუცილებელია' });
    }
    const eventId = req.params.eventId || req.params.id || req.body?.eventId;
    if (!eventId) {
      return res.status(400).json({ error: 'ღონისძიების იდენტიფიკატორი აუცილებელია' });
    }

    const eventRow = db
      .prepare('SELECT id, organization_id FROM events WHERE id = ?')
      .get(eventId) as { id: string; organization_id: string } | undefined;

    if (!eventRow || eventRow.organization_id !== req.auth.organizationId) {
      return res.status(404).json({ error: 'ღონისძიება ვერ მოიძებნა' });
    }

    // Super Admin & Org Admin have org-wide event access
    if (req.auth.orgRoleCode === 'super_admin' || req.auth.orgRoleCode === 'org_admin') {
      if (hasPermission(req.auth.orgRoleCode, permission, req.auth.customGrants, req.auth.customRevokes)) {
        req.eventRole = {
          roleCode: req.auth.orgRoleCode,
          assignedGateId: null,
          allowedZoneIds: [],
          customGrants: req.auth.customGrants,
          customRevokes: req.auth.customRevokes,
        };
        return next();
      }
      return res.status(403).json({ error: 'არასაკმარისი უფლებები' });
    }

    // Other roles MUST be explicitly assigned to the event via event_staff
    const staffRow = db
      .prepare(`
        SELECT es.*, r.code as role_code
        FROM event_staff es
        JOIN roles r ON r.id = es.role_id
        WHERE es.event_id = ? AND es.user_id = ? AND es.is_active = 1
      `)
      .get(eventId, req.auth.id) as Record<string, unknown> | undefined;

    if (!staffRow) {
      return res.status(403).json({
        error: 'თქვენ არ გაქვთ წვდომა ამ ღონისძიებაზე',
      });
    }

    const roleCode = String(staffRow.role_code) as RoleCode;
    const grants: string[] = JSON.parse(String(staffRow.custom_grants_json || '[]'));
    const revokes: string[] = JSON.parse(String(staffRow.custom_revokes_json || '[]'));

    if (!hasPermission(roleCode, permission, grants, revokes)) {
      return res.status(403).json({
        error: 'არასაკმარისი უფლებები ამ ოპერაციისთვის',
        requiredPermission: permission,
      });
    }

    req.eventRole = {
      roleCode,
      assignedGateId: staffRow.assigned_gate_id ? String(staffRow.assigned_gate_id) : null,
      allowedZoneIds: JSON.parse(String(staffRow.allowed_zone_ids_json || '[]')),
      customGrants: grants,
      customRevokes: revokes,
    };
    next();
  };
}

export function getEffectivePermissionList(ctx: AuthUserContext): PermissionCode[] {
  return Array.from(resolveEffectivePermissions(ctx.orgRoleCode, ctx.customGrants, ctx.customRevokes));
}
