// server.ts
import cookieParser from "cookie-parser";
import dotenv from "dotenv";
import express2 from "express";
import fs2 from "node:fs";
import path2 from "node:path";

// src/server/db.ts
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
var dbInstance = null;
var currentDbPath = "";
function getDb(customPath) {
  const targetPath = customPath || process.env.SQLITE_DB_PATH || "./data/eventflow.db";
  if (dbInstance && currentDbPath === targetPath) {
    return dbInstance;
  }
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
  if (targetPath !== ":memory:") {
    const dir = path.dirname(path.resolve(targetPath));
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new DatabaseSync(targetPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  runMigrations(db);
  dbInstance = db;
  currentDbPath = targetPath;
  return db;
}
function runMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  const applied = db.prepare("SELECT id FROM schema_migrations WHERE id = ?").get("001_init");
  if (!applied) {
    const migrationPath = path.resolve(process.cwd(), "migrations/001_init.sql");
    const sql = fs.readFileSync(migrationPath, "utf8");
    db.exec(sql);
    db.prepare("INSERT INTO schema_migrations (id) VALUES (?)").run("001_init");
  }
  const appliedHasVip = db.prepare("SELECT id FROM schema_migrations WHERE id = ?").get("002_event_has_vip");
  if (!appliedHasVip) {
    const cols = db.prepare(`PRAGMA table_info(events)`).all();
    if (!cols.some((c) => c.name === "has_vip")) {
      db.exec("ALTER TABLE events ADD COLUMN has_vip INTEGER NOT NULL DEFAULT 1;");
    }
    db.prepare("INSERT INTO schema_migrations (id) VALUES (?)").run("002_event_has_vip");
  }
  const appliedPublicInvites = db.prepare("SELECT id FROM schema_migrations WHERE id = ?").get("003_public_invites");
  if (!appliedPublicInvites) {
    runInTransaction(db, () => {
      addColumnIfMissing(db, "events", "invite_enabled", "INTEGER NOT NULL DEFAULT 0");
      addColumnIfMissing(db, "events", "invite_token", "TEXT");
      addColumnIfMissing(db, "events", "invite_template_id", "TEXT");
      addColumnIfMissing(db, "events", "invite_category_id", "TEXT");
      addColumnIfMissing(db, "events", "invite_total_limit", "INTEGER NOT NULL DEFAULT 0");
      addColumnIfMissing(db, "events", "invite_max_per_phone", "INTEGER NOT NULL DEFAULT 4");
      addColumnIfMissing(db, "events", "invite_reg_start", "TEXT");
      addColumnIfMissing(db, "events", "invite_reg_deadline", "TEXT");
      addColumnIfMissing(db, "events", "invite_status", "TEXT NOT NULL DEFAULT 'active'");
      addColumnIfMissing(db, "events", "invite_sms_required", "INTEGER NOT NULL DEFAULT 1");
      addColumnIfMissing(db, "passes", "registration_id", "TEXT REFERENCES invitation_registrations(id) ON DELETE SET NULL");
      addColumnIfMissing(db, "passes", "issue_source", "TEXT NOT NULL DEFAULT 'admin'");
      addColumnIfMissing(db, "passes", "revoked_by", "TEXT");
      const sql = fs.readFileSync(path.resolve(process.cwd(), "migrations/003_public_invites.sql"), "utf8");
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (id) VALUES (?)").run("003_public_invites");
    });
  }
}
function addColumnIfMissing(db, table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}
function runInTransaction(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
    }
    throw err;
  }
}

// src/server/routes.ts
import express from "express";
import { GoogleGenAI } from "@google/genai";
import QRCode2 from "qrcode";
import { z as z3 } from "zod";

// src/lib/domain.ts
var ALL_PERMISSIONS = [
  "org:manage",
  "org:view",
  "event:create",
  "event:edit",
  "event:delete",
  "event:view",
  "category:manage",
  "category:view",
  "pass:issue",
  "pass:revoke",
  "pass:view",
  "guest:create",
  "guest:edit",
  "guest:delete",
  "guest:import",
  "guest:export",
  "guest:view",
  "guest:view_pii",
  "template:manage",
  "template:view",
  "checkin:scan",
  "checkin:manual",
  "checkin:reverse",
  "checkin:zone_scan",
  "checkin:view_logs",
  "access:manage",
  "staff:manage",
  "staff:view",
  "report:view",
  "report:export",
  "audit:view",
  "settings:manage"
];
var ROLE_DEFAULT_PERMISSIONS = {
  super_admin: [...ALL_PERMISSIONS],
  org_admin: [
    "org:manage",
    "org:view",
    "event:create",
    "event:edit",
    "event:delete",
    "event:view",
    "category:manage",
    "category:view",
    "pass:issue",
    "pass:revoke",
    "pass:view",
    "guest:create",
    "guest:edit",
    "guest:delete",
    "guest:import",
    "guest:export",
    "guest:view",
    "guest:view_pii",
    "template:manage",
    "template:view",
    "checkin:scan",
    "checkin:manual",
    "checkin:reverse",
    "checkin:zone_scan",
    "checkin:view_logs",
    "access:manage",
    "staff:manage",
    "staff:view",
    "report:view",
    "report:export",
    "audit:view",
    "settings:manage"
  ],
  event_manager: [
    "org:view",
    "event:edit",
    "event:view",
    "category:manage",
    "category:view",
    "pass:issue",
    "pass:revoke",
    "pass:view",
    "guest:create",
    "guest:edit",
    "guest:delete",
    "guest:import",
    "guest:export",
    "guest:view",
    "guest:view_pii",
    "template:manage",
    "template:view",
    "checkin:scan",
    "checkin:manual",
    "checkin:reverse",
    "checkin:zone_scan",
    "checkin:view_logs",
    "access:manage",
    "staff:manage",
    "staff:view",
    "report:view",
    "report:export",
    "audit:view"
  ],
  ticket_manager: [
    "org:view",
    "event:view",
    "category:view",
    "pass:issue",
    "pass:revoke",
    "pass:view",
    "guest:create",
    "guest:edit",
    "guest:import",
    "guest:export",
    "guest:view",
    "guest:view_pii",
    "template:view",
    "report:view"
  ],
  door_supervisor: [
    "event:view",
    "category:view",
    "pass:view",
    "guest:view",
    "guest:view_pii",
    "checkin:scan",
    "checkin:manual",
    "checkin:reverse",
    "checkin:zone_scan",
    "checkin:view_logs",
    "report:view"
  ],
  door_staff: [
    "event:view",
    "category:view",
    "pass:view",
    "guest:view",
    "checkin:scan",
    "checkin:manual",
    "checkin:view_logs"
  ],
  vip_staff: [
    "event:view",
    "category:view",
    "pass:view",
    "guest:view",
    "checkin:zone_scan",
    "checkin:view_logs"
  ],
  analyst: [
    "org:view",
    "event:view",
    "category:view",
    "pass:view",
    "guest:view",
    "checkin:view_logs",
    "report:view",
    "report:export"
  ]
};
function resolveEffectivePermissions(roleCode, customGrants = [], customRevokes = []) {
  const base = new Set(ROLE_DEFAULT_PERMISSIONS[roleCode] ?? []);
  for (const grant of customGrants) {
    if (ALL_PERMISSIONS.includes(grant)) {
      base.add(grant);
    }
  }
  for (const revoke of customRevokes) {
    base.delete(revoke);
  }
  return base;
}
function hasPermission(roleCode, required, customGrants = [], customRevokes = []) {
  if (roleCode === "super_admin") return true;
  return resolveEffectivePermissions(roleCode, customGrants, customRevokes).has(required);
}
function normalizeSearchText(input) {
  return input.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}
function computeRemainingAdmissions(allowed, used) {
  return Math.max(0, allowed - used);
}
function validateInventoryAllocation(totalQuantity, issuedQuantity, requestedQuantity) {
  const remaining = Math.max(0, totalQuantity - issuedQuantity);
  if (requestedQuantity <= 0 || !Number.isInteger(requestedQuantity)) {
    return { ok: false, remaining, errorCode: "INVALID_QUANTITY" };
  }
  if (requestedQuantity > remaining) {
    return { ok: false, remaining, errorCode: "INSUFFICIENT_INVENTORY" };
  }
  return { ok: true, remaining: remaining - requestedQuantity };
}
function evaluateScanAccess(input) {
  if (input.passExists && input.passEventId === input.selectedEventId && (input.passStatus === "revoked" || input.passStatus === "voided")) {
    return {
      status: "REVOKED",
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: 0,
      usedAdmissions: input.usedAdmissions ?? 0,
      allowedAdmissions: input.allowedAdmissions ?? 1
    };
  }
  if (!input.passExists || input.credentialActive === false) {
    return {
      status: "INVALID",
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: 0,
      usedAdmissions: 0,
      allowedAdmissions: 0
    };
  }
  const allowed = input.allowedAdmissions ?? 1;
  const used = input.usedAdmissions ?? 0;
  const remaining = computeRemainingAdmissions(allowed, used);
  if (input.passEventId !== input.selectedEventId) {
    return {
      status: "WRONG_EVENT",
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed
    };
  }
  if (input.passStatus === "revoked" || input.passStatus === "voided") {
    return {
      status: "REVOKED",
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed
    };
  }
  const now = input.now ?? /* @__PURE__ */ new Date();
  if (input.passStatus === "expired") {
    return {
      status: "EXPIRED",
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed
    };
  }
  if (input.validFrom && new Date(input.validFrom) > now) {
    return {
      status: "EXPIRED",
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed
    };
  }
  if (input.validUntil && new Date(input.validUntil) < now) {
    return {
      status: "EXPIRED",
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed
    };
  }
  if (input.selectedZoneId && input.allowedZoneIds && input.allowedZoneIds.length > 0 && !input.allowedZoneIds.includes(input.selectedZoneId)) {
    return {
      status: "WRONG_ZONE",
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed
    };
  }
  if (input.selectedGateId && input.allowedGateIds && input.allowedGateIds.length > 0 && !input.allowedGateIds.includes(input.selectedGateId)) {
    return {
      status: "WRONG_GATE",
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed
    };
  }
  if (input.isZoneCheckpoint) {
    return {
      status: "VALID",
      canAdmit: true,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed
    };
  }
  if (remaining <= 0) {
    return {
      status: "ALREADY_USED",
      canAdmit: false,
      canReenter: Boolean(input.allowReentry),
      remainingAdmissions: 0,
      usedAdmissions: used,
      allowedAdmissions: allowed
    };
  }
  if (used > 0 && remaining > 0) {
    return {
      status: "PARTIALLY_USED",
      canAdmit: true,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed
    };
  }
  return {
    status: "VALID",
    canAdmit: true,
    canReenter: false,
    remainingAdmissions: remaining,
    usedAdmissions: used,
    allowedAdmissions: allowed
  };
}

// src/server/crypto.ts
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
var SESSION_SECRET = process.env.SESSION_SECRET || "eventflow-dev-session-secret-change-in-prod";
var QR_HMAC_SECRET = process.env.QR_HMAC_SECRET || "eventflow-dev-qr-hmac-secret-change-in-prod";
var QR_ENC_KEY_RAW = process.env.QR_ENCRYPTION_KEY || "eventflow-dev-32byte-aes-enc-key";
function getAesKey() {
  return crypto.createHash("sha256").update(QR_ENC_KEY_RAW).digest();
}
function generateId(prefix = "") {
  const id = crypto.randomUUID();
  return prefix ? `${prefix}_${id}` : id;
}
async function hashPassword(password) {
  return bcrypt.hash(password, 10);
}
async function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}
function hashToken(token) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(token).digest("hex");
}
function generateSessionToken() {
  const raw = crypto.randomBytes(32).toString("base64url");
  return { raw, hash: hashToken(raw) };
}
function hashQrToken(rawToken) {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}
function encryptQrToken(rawToken) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getAesKey(), iv);
  const encrypted = Buffer.concat([cipher.update(rawToken, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}
function decryptQrToken(ciphertext) {
  const [ivStr, tagStr, encStr] = ciphertext.split(".");
  if (!ivStr || !tagStr || !encStr) {
    throw new Error("Malformed encrypted token");
  }
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getAesKey(),
    Buffer.from(ivStr, "base64url")
  );
  decipher.setAuthTag(Buffer.from(tagStr, "base64url"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encStr, "base64url")),
    decipher.final()
  ]);
  return decrypted.toString("utf8");
}
function createQrCredentialPayload(eventId, passId) {
  const nonce = crypto.randomBytes(16).toString("base64url");
  const body = `EF1.${nonce}`;
  const sig = crypto.createHmac("sha256", QR_HMAC_SECRET).update(`${body}:${eventId}:${passId}`).digest("base64url").slice(0, 16);
  const rawToken = `${body}.${sig}`;
  return {
    rawToken,
    tokenHash: hashQrToken(rawToken),
    tokenCiphertext: encryptQrToken(rawToken),
    tokenPrefix: rawToken.slice(0, 12)
  };
}
function verifyQrTokenHmac(rawToken, eventId, passId) {
  const parts = rawToken.split(".");
  if (parts.length !== 3 || parts[0] !== "EF1") return false;
  const body = `${parts[0]}.${parts[1]}`;
  const expectedSig = crypto.createHmac("sha256", QR_HMAC_SECRET).update(`${body}:${eventId}:${passId}`).digest("base64url").slice(0, 16);
  const a = Buffer.from(parts[2]);
  const b = Buffer.from(expectedSig);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// src/server/audit.ts
function writeAuditLog(db, entry) {
  db.prepare(`
    INSERT INTO audit_logs (
      id, organization_id, event_id, actor_user_id,
      action, target_type, target_id, before_json, after_json, ip_address
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    generateId("aud"),
    entry.organizationId,
    entry.eventId ?? null,
    entry.actorUserId ?? null,
    entry.action,
    entry.targetType,
    entry.targetId,
    entry.before !== void 0 ? JSON.stringify(entry.before) : null,
    entry.after !== void 0 ? JSON.stringify(entry.after) : null,
    entry.ipAddress ?? ""
  );
}

// src/server/auth.ts
var SESSION_COOKIE_NAME = "ef_session";
function extractSessionToken(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === "string" && cookieToken.length > 0) {
    return cookieToken;
  }
  return null;
}
function loadAuthContext(db, rawToken) {
  const tokenHash = hashToken(rawToken);
  const row = db.prepare(`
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
    `).get(tokenHash);
  if (!row) return null;
  if (row.user_active !== 1 || row.member_active !== 1) return null;
  if (new Date(String(row.expires_at)) < /* @__PURE__ */ new Date()) return null;
  return {
    id: String(row.user_id),
    email: String(row.email),
    fullName: String(row.full_name),
    phone: String(row.phone || ""),
    organizationId: String(row.organization_id),
    organizationName: String(row.org_name),
    orgRoleCode: String(row.role_code),
    customGrants: JSON.parse(String(row.custom_grants_json || "[]")),
    customRevokes: JSON.parse(String(row.custom_revokes_json || "[]"))
  };
}
function createRequireAuth(db) {
  return (req, res, next) => {
    const token = extractSessionToken(req);
    if (!token) {
      return res.status(401).json({ error: "\u10D0\u10D5\u10E2\u10DD\u10E0\u10D8\u10D6\u10D0\u10EA\u10D8\u10D0 \u10D0\u10E3\u10EA\u10D8\u10DA\u10D4\u10D1\u10D4\u10DA\u10D8\u10D0" });
    }
    const ctx = loadAuthContext(db, token);
    if (!ctx) {
      return res.status(401).json({ error: "\u10E1\u10D4\u10E1\u10D8\u10D0 \u10D0\u10E0\u10D0\u10D5\u10D0\u10DA\u10D8\u10D3\u10E3\u10E0\u10D8\u10D0 \u10D0\u10DC \u10D5\u10D0\u10D3\u10D0 \u10D2\u10D0\u10E3\u10D5\u10D8\u10D3\u10D0" });
    }
    req.auth = ctx;
    next();
  };
}
function requireOrgPermission(permission) {
  return (req, res, next) => {
    if (!req.auth) {
      return res.status(401).json({ error: "\u10D0\u10D5\u10E2\u10DD\u10E0\u10D8\u10D6\u10D0\u10EA\u10D8\u10D0 \u10D0\u10E3\u10EA\u10D8\u10DA\u10D4\u10D1\u10D4\u10DA\u10D8\u10D0" });
    }
    if (!hasPermission(req.auth.orgRoleCode, permission, req.auth.customGrants, req.auth.customRevokes)) {
      return res.status(403).json({
        error: "\u10D0\u10E0\u10D0\u10E1\u10D0\u10D9\u10DB\u10D0\u10E0\u10D8\u10E1\u10D8 \u10E3\u10E4\u10DA\u10D4\u10D1\u10D4\u10D1\u10D8 \u10D0\u10DB \u10DD\u10DE\u10D4\u10E0\u10D0\u10EA\u10D8\u10D8\u10E1\u10D7\u10D5\u10D8\u10E1",
        requiredPermission: permission
      });
    }
    next();
  };
}
function createRequireEventPermission(db, permission) {
  return (req, res, next) => {
    if (!req.auth) {
      return res.status(401).json({ error: "\u10D0\u10D5\u10E2\u10DD\u10E0\u10D8\u10D6\u10D0\u10EA\u10D8\u10D0 \u10D0\u10E3\u10EA\u10D8\u10DA\u10D4\u10D1\u10D4\u10DA\u10D8\u10D0" });
    }
    const eventId = req.params.eventId || req.params.id || req.body?.eventId;
    if (!eventId) {
      return res.status(400).json({ error: "\u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D8\u10E1 \u10D8\u10D3\u10D4\u10DC\u10E2\u10D8\u10E4\u10D8\u10D9\u10D0\u10E2\u10DD\u10E0\u10D8 \u10D0\u10E3\u10EA\u10D8\u10DA\u10D4\u10D1\u10D4\u10DA\u10D8\u10D0" });
    }
    const eventRow = db.prepare("SELECT id, organization_id FROM events WHERE id = ?").get(eventId);
    if (!eventRow || eventRow.organization_id !== req.auth.organizationId) {
      return res.status(404).json({ error: "\u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D0 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0" });
    }
    if (req.auth.orgRoleCode === "super_admin" || req.auth.orgRoleCode === "org_admin") {
      if (hasPermission(req.auth.orgRoleCode, permission, req.auth.customGrants, req.auth.customRevokes)) {
        req.eventRole = {
          roleCode: req.auth.orgRoleCode,
          assignedGateId: null,
          allowedZoneIds: [],
          customGrants: req.auth.customGrants,
          customRevokes: req.auth.customRevokes
        };
        return next();
      }
      return res.status(403).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10D0\u10D9\u10DB\u10D0\u10E0\u10D8\u10E1\u10D8 \u10E3\u10E4\u10DA\u10D4\u10D1\u10D4\u10D1\u10D8" });
    }
    const staffRow = db.prepare(`
        SELECT es.*, r.code as role_code
        FROM event_staff es
        JOIN roles r ON r.id = es.role_id
        WHERE es.event_id = ? AND es.user_id = ? AND es.is_active = 1
      `).get(eventId, req.auth.id);
    if (!staffRow) {
      return res.status(403).json({
        error: "\u10D7\u10E5\u10D5\u10D4\u10DC \u10D0\u10E0 \u10D2\u10D0\u10E5\u10D5\u10D7 \u10EC\u10D5\u10D3\u10DD\u10DB\u10D0 \u10D0\u10DB \u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D0\u10D6\u10D4"
      });
    }
    const roleCode = String(staffRow.role_code);
    const grants = JSON.parse(String(staffRow.custom_grants_json || "[]"));
    const revokes = JSON.parse(String(staffRow.custom_revokes_json || "[]"));
    if (!hasPermission(roleCode, permission, grants, revokes)) {
      return res.status(403).json({
        error: "\u10D0\u10E0\u10D0\u10E1\u10D0\u10D9\u10DB\u10D0\u10E0\u10D8\u10E1\u10D8 \u10E3\u10E4\u10DA\u10D4\u10D1\u10D4\u10D1\u10D8 \u10D0\u10DB \u10DD\u10DE\u10D4\u10E0\u10D0\u10EA\u10D8\u10D8\u10E1\u10D7\u10D5\u10D8\u10E1",
        requiredPermission: permission
      });
    }
    req.eventRole = {
      roleCode,
      assignedGateId: staffRow.assigned_gate_id ? String(staffRow.assigned_gate_id) : null,
      allowedZoneIds: JSON.parse(String(staffRow.allowed_zone_ids_json || "[]")),
      customGrants: grants,
      customRevokes: revokes
    };
    next();
  };
}
function getEffectivePermissionList(ctx) {
  return Array.from(resolveEffectivePermissions(ctx.orgRoleCode, ctx.customGrants, ctx.customRevokes));
}

// src/server/inviteRoutes.ts
import QRCode from "qrcode";
import { z } from "zod";

// src/lib/phone.ts
var DEFAULT_COUNTRY_CODE = "995";
function normalizePhone(input, defaultCountryCode = DEFAULT_COUNTRY_CODE) {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith("+");
  let digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;
  if (hasPlus) {
  } else if (digits.startsWith("00")) {
    digits = digits.slice(2);
  } else if (digits.startsWith(defaultCountryCode) && digits.length === defaultCountryCode.length + 9) {
  } else if (defaultCountryCode === "995" && digits.length === 10 && digits.startsWith("0")) {
    digits = defaultCountryCode + digits.slice(1);
  } else if (defaultCountryCode === "995" && digits.length === 9) {
    digits = defaultCountryCode + digits;
  } else {
    return null;
  }
  if (digits.startsWith("995")) {
    if (digits.length !== 12) return null;
  } else if (digits.length < 8 || digits.length > 15) {
    return null;
  }
  return `+${digits}`;
}
function maskPhone(e164) {
  if (!e164) return "";
  if (e164.startsWith("+995") && e164.length === 13) {
    return `+995 ${e164.slice(4, 7)} *** ${e164.slice(10)}`;
  }
  if (e164.length <= 6) return e164;
  return `${e164.slice(0, 4)} *** ${e164.slice(-3)}`;
}

// src/server/sms.ts
function getSmsProviderName() {
  return (process.env.SMS_PROVIDER || "test").toLowerCase();
}
async function sendOtpSms(phoneE164, code, eventName) {
  const provider = getSmsProviderName();
  const text = `${code} \u2014 ${eventName} \u10DB\u10DD\u10E1\u10D0\u10EC\u10D5\u10D4\u10D5\u10D8\u10E1 \u10D9\u10DD\u10D3\u10D8 / invitation code. 5 \u10EC\u10D7.`;
  if (provider === "twilio") {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const from = process.env.TWILIO_FROM_NUMBER;
    if (!sid || !token || !from) throw new Error("SMS provider is not configured (TWILIO_*)");
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({ To: phoneE164, From: from, Body: text }).toString(),
      signal: AbortSignal.timeout(1e4)
    });
    if (!res.ok) throw new Error(`SMS delivery failed (${res.status})`);
    return { delivered: true, provider };
  }
  if (provider === "smsoffice") {
    const key = process.env.SMSOFFICE_API_KEY;
    const sender = process.env.SMSOFFICE_SENDER || "EventFlow";
    if (!key) throw new Error("SMS provider is not configured (SMSOFFICE_API_KEY)");
    const params = new URLSearchParams({
      key,
      destination: phoneE164.replace("+", ""),
      sender,
      content: text,
      urgent: "true"
    });
    const res = await fetch(`https://smsoffice.ge/api/v2/send/?${params.toString()}`, {
      signal: AbortSignal.timeout(1e4)
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.Success === false) throw new Error("SMS delivery failed");
    return { delivered: true, provider };
  }
  console.log(`[sms:test] OTP for ${phoneE164.slice(0, 7)}***: ${code}`);
  return {
    delivered: false,
    provider: "test",
    devCode: process.env.NODE_ENV === "production" ? void 0 : code
  };
}

// src/server/services/checkinService.ts
function statusMessages(status) {
  switch (status) {
    case "VALID":
      return { ka: "\u10D1\u10D8\u10DA\u10D4\u10D7\u10D8 \u10D5\u10D0\u10DA\u10D8\u10D3\u10E3\u10E0\u10D8\u10D0", en: "Pass is valid" };
    case "PARTIALLY_USED":
      return { ka: "\u10DC\u10D0\u10EC\u10D8\u10DA\u10DD\u10D1\u10E0\u10D8\u10D5 \u10D2\u10D0\u10DB\u10DD\u10E7\u10D4\u10DC\u10D4\u10D1\u10E3\u10DA\u10D8 \u10EF\u10D2\u10E3\u10E4\u10E3\u10E0\u10D8 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D8", en: "Partially used group pass" };
    case "ALREADY_USED":
      return { ka: "\u10D4\u10E1 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D8 / \u10DB\u10DD\u10E1\u10D0\u10EC\u10D5\u10D4\u10D5\u10D8 \u10E3\u10D9\u10D5\u10D4 \u10D2\u10D0\u10DB\u10DD\u10E7\u10D4\u10DC\u10D4\u10D1\u10E3\u10DA\u10D8\u10D0", en: "This invitation has already been used." };
    case "REVOKED":
      return { ka: "\u10D2\u10D0\u10E3\u10E5\u10DB\u10D4\u10D1\u10E3\u10DA\u10D8\u10D0 \u10DD\u10E0\u10D2\u10D0\u10DC\u10D8\u10D6\u10D0\u10E2\u10DD\u10E0\u10D8\u10E1 \u10DB\u10D8\u10D4\u10E0", en: "This invitation has been cancelled by the organizer." };
    case "WRONG_EVENT":
      return { ka: "\u10D4\u10E1 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D8 \u10D4\u10D9\u10E3\u10D7\u10D5\u10DC\u10D8\u10E1 \u10E1\u10EE\u10D5\u10D0 \u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D0\u10E1", en: "This ticket belongs to another event" };
    case "WRONG_ZONE":
      return { ka: "\u10EC\u10D5\u10D3\u10DD\u10DB\u10D0 \u10D0\u10D9\u10E0\u10EB\u10D0\u10DA\u10E3\u10DA\u10D8\u10D0 \u10D0\u10DB \u10D6\u10DD\u10DC\u10D0\u10E8\u10D8", en: "Ticket is not permitted in this zone" };
    case "WRONG_GATE":
      return { ka: "\u10D4\u10E1 \u10E8\u10D4\u10E1\u10D0\u10E1\u10D5\u10DA\u10D4\u10DA\u10D8 \u10D0\u10E0 \u10D0\u10E0\u10D8\u10E1 \u10D3\u10D0\u10E8\u10D5\u10D4\u10D1\u10E3\u10DA\u10D8 \u10D0\u10DB \u10D9\u10D0\u10E2\u10D4\u10D2\u10DD\u10E0\u10D8\u10D8\u10E1\u10D7\u10D5\u10D8\u10E1", en: "Gate not permitted for this category" };
    case "EXPIRED":
      return { ka: "\u10D1\u10D8\u10DA\u10D4\u10D7\u10D8\u10E1 \u10DB\u10DD\u10E5\u10DB\u10D4\u10D3\u10D4\u10D1\u10D8\u10E1 \u10D5\u10D0\u10D3\u10D0 \u10D0\u10DB\u10DD\u10D8\u10EC\u10E3\u10E0\u10D0", en: "Ticket validity expired" };
    default:
      return { ka: "\u10D0\u10E0\u10D0\u10D5\u10D0\u10DA\u10D8\u10D3\u10E3\u10E0\u10D8 QR \u10D9\u10DD\u10D3\u10D8", en: "Invalid QR code" };
  }
}
function getAllowedZonesForPass(db, passRow, categoryAllowedZonesJson) {
  let zoneIds = [];
  if (passRow.custom_zone_ids_json) {
    zoneIds = JSON.parse(String(passRow.custom_zone_ids_json));
  } else {
    zoneIds = JSON.parse(String(categoryAllowedZonesJson || "[]"));
  }
  const exceptions = db.prepare("SELECT zone_id, allowed FROM pass_access_permissions WHERE pass_id = ?").all(String(passRow.id));
  const zoneSet = new Set(zoneIds);
  for (const ex of exceptions) {
    if (ex.allowed === 1) zoneSet.add(ex.zone_id);
    else zoneSet.delete(ex.zone_id);
  }
  return Array.from(zoneSet);
}
function verifyQrForEvent(db, input) {
  const raw = input.code.trim();
  const tokenHash = hashQrToken(raw);
  let qrRow = db.prepare(`
      SELECT
        qc.id as qr_id,
        qc.is_active as qr_active,
        p.*,
        tc.name as category_name,
        tc.color as category_color,
        tc.valid_from,
        tc.valid_until,
        tc.allowed_gate_ids_json,
        tc.allowed_zone_ids_json,
        g.full_name as guest_name,
        g.company as guest_company
      FROM qr_credentials qc
      JOIN passes p ON p.id = qc.pass_id
      JOIN ticket_categories tc ON tc.id = p.category_id
      LEFT JOIN guests g ON g.id = p.guest_id
      WHERE qc.token_hash = ?
      LIMIT 1
    `).get(tokenHash);
  let verifiedByTicketNo = false;
  if (!qrRow) {
    qrRow = db.prepare(`
        SELECT
          NULL as qr_id,
          1 as qr_active,
          p.*,
          tc.name as category_name,
          tc.color as category_color,
          tc.valid_from,
          tc.valid_until,
          tc.allowed_gate_ids_json,
          tc.allowed_zone_ids_json,
          g.full_name as guest_name,
          g.company as guest_company
        FROM passes p
        JOIN ticket_categories tc ON tc.id = p.category_id
        LEFT JOIN guests g ON g.id = p.guest_id
        WHERE p.ticket_number = ?
        LIMIT 1
      `).get(raw.toUpperCase());
    verifiedByTicketNo = Boolean(qrRow);
  }
  if (qrRow && !verifiedByTicketNo && raw.startsWith("EF1.")) {
    const hmacOk = verifyQrTokenHmac(raw, String(qrRow.event_id), String(qrRow.id));
    if (!hmacOk) {
      qrRow = void 0;
    }
  }
  if (!qrRow) {
    db.prepare(`
      INSERT INTO scan_attempts (id, event_id, gate_id, zone_id, operator_user_id, raw_token_prefix, result_code, message)
      VALUES (?, ?, ?, ?, ?, ?, 'INVALID', '\u10D0\u10E0\u10D0\u10D5\u10D0\u10DA\u10D8\u10D3\u10E3\u10E0\u10D8 QR \u10D9\u10DD\u10D3\u10D8')
    `).run(generateId("scn"), input.eventId, input.gateId ?? null, input.zoneId ?? null, input.operatorUserId, raw.slice(0, 12));
    const msg2 = statusMessages("INVALID");
    return {
      status: "INVALID",
      canAdmit: false,
      canReenter: false,
      messageKa: msg2.ka,
      messageEn: msg2.en
    };
  }
  const allowedGates = JSON.parse(String(qrRow.allowed_gate_ids_json || "[]"));
  const allowedZones = getAllowedZonesForPass(db, qrRow, String(qrRow.allowed_zone_ids_json || "[]"));
  let targetZoneId = input.zoneId ?? null;
  if (!targetZoneId && input.gateId) {
    const gateRow = db.prepare("SELECT zone_id FROM entry_gates WHERE id = ?").get(input.gateId);
    targetZoneId = gateRow?.zone_id ?? null;
  }
  const evaluation = evaluateScanAccess({
    passExists: true,
    passEventId: String(qrRow.event_id),
    selectedEventId: input.eventId,
    passStatus: String(qrRow.status),
    credentialActive: qrRow.qr_active === 1,
    allowedAdmissions: Number(qrRow.allowed_admissions),
    usedAdmissions: Number(qrRow.used_admissions),
    allowReentry: qrRow.allow_reentry === 1,
    validFrom: qrRow.valid_from ? String(qrRow.valid_from) : null,
    validUntil: qrRow.valid_until ? String(qrRow.valid_until) : null,
    allowedGateIds: input.isZoneCheckpoint ? null : allowedGates,
    selectedGateId: input.isZoneCheckpoint ? null : input.gateId ?? null,
    allowedZoneIds: allowedZones,
    selectedZoneId: targetZoneId,
    isZoneCheckpoint: Boolean(input.isZoneCheckpoint)
  });
  const lastEntry = db.prepare(`
      SELECT at.created_at, eg.name as gate_name
      FROM admission_transactions at
      LEFT JOIN entry_gates eg ON eg.id = at.gate_id
      WHERE at.pass_id = ? AND at.action_type = 'admit' AND at.status = 'committed'
      ORDER BY at.created_at DESC
      LIMIT 1
    `).get(String(qrRow.id));
  const zoneNames = allowedZones.length > 0 ? db.prepare(
    `SELECT name FROM access_zones WHERE id IN (${allowedZones.map(() => "?").join(",")})`
  ).all(...allowedZones).map((z4) => z4.name) : [];
  const msg = statusMessages(evaluation.status);
  if (!evaluation.canAdmit) {
    db.prepare(`
      INSERT INTO scan_attempts (id, event_id, gate_id, zone_id, operator_user_id, raw_token_prefix, pass_id, result_code, message)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      generateId("scn"),
      input.eventId,
      input.gateId ?? null,
      targetZoneId,
      input.operatorUserId,
      raw.slice(0, 12),
      String(qrRow.id),
      evaluation.status,
      msg.ka
    );
  }
  return {
    status: evaluation.status,
    canAdmit: evaluation.canAdmit,
    canReenter: evaluation.canReenter,
    messageKa: msg.ka,
    messageEn: msg.en,
    pass: {
      id: String(qrRow.id),
      ticketNumber: String(qrRow.ticket_number),
      categoryId: String(qrRow.category_id),
      categoryName: String(qrRow.category_name),
      categoryColor: String(qrRow.category_color),
      guestName: qrRow.guest_name ? String(qrRow.guest_name) : null,
      guestCompany: qrRow.guest_company ? String(qrRow.guest_company) : null,
      allowedAdmissions: evaluation.allowedAdmissions,
      usedAdmissions: evaluation.usedAdmissions,
      remainingAdmissions: evaluation.remainingAdmissions,
      allowReentry: qrRow.allow_reentry === 1,
      allowedZoneNames: zoneNames,
      lastEntryAt: lastEntry?.created_at ?? null,
      lastEntryGate: lastEntry?.gate_name ?? null
    }
  };
}
var CheckinError = class extends Error {
  constructor(statusCode, code, message, details) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
};
function admitPassTransaction(db, params) {
  return runInTransaction(db, () => {
    const existing = db.prepare(`
        SELECT * FROM admission_transactions
        WHERE event_id = ? AND idempotency_key = ?
      `).get(params.eventId, params.idempotencyKey);
    if (existing) {
      return {
        idempotentReplay: true,
        transaction: existing,
        zoneOnly: false
      };
    }
    const pass = db.prepare(`
        SELECT p.*, tc.allowed_gate_ids_json, tc.allowed_zone_ids_json
        FROM passes p
        JOIN ticket_categories tc ON tc.id = p.category_id
        WHERE p.id = ?
      `).get(params.passId);
    if (!pass) {
      throw new CheckinError(404, "INVALID", "\u10D1\u10D8\u10DA\u10D4\u10D7\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0");
    }
    if (String(pass.event_id) !== params.eventId) {
      throw new CheckinError(409, "WRONG_EVENT", "\u10D1\u10D8\u10DA\u10D4\u10D7\u10D8 \u10D4\u10D9\u10E3\u10D7\u10D5\u10DC\u10D8\u10E1 \u10E1\u10EE\u10D5\u10D0 \u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D0\u10E1");
    }
    if (String(pass.status) !== "active") {
      throw new CheckinError(409, "REVOKED", "\u10D1\u10D8\u10DA\u10D4\u10D7\u10D8 \u10D2\u10D0\u10E3\u10E5\u10DB\u10D4\u10D1\u10E3\u10DA\u10D8\u10D0 \u10D0\u10DC \u10D0\u10E0\u10D0\u10D0\u10E5\u10E2\u10D8\u10E3\u10E0\u10D8\u10D0");
    }
    let targetZoneId = params.zoneId ?? null;
    if (!targetZoneId && params.gateId) {
      const gateRow = db.prepare("SELECT zone_id FROM entry_gates WHERE id = ?").get(params.gateId);
      targetZoneId = gateRow?.zone_id ?? null;
    }
    const allowedZones = getAllowedZonesForPass(db, pass, String(pass.allowed_zone_ids_json || "[]"));
    if (targetZoneId && allowedZones.length > 0 && !allowedZones.includes(targetZoneId)) {
      db.prepare(`
        INSERT INTO scan_attempts (id, event_id, gate_id, zone_id, operator_user_id, pass_id, result_code, message)
        VALUES (?, ?, ?, ?, ?, ?, 'WRONG_ZONE', '\u10D6\u10DD\u10DC\u10D0\u10E8\u10D8 \u10EC\u10D5\u10D3\u10DD\u10DB\u10D0 \u10D0\u10D9\u10E0\u10EB\u10D0\u10DA\u10E3\u10DA\u10D8\u10D0')
      `).run(generateId("scn"), params.eventId, params.gateId ?? null, targetZoneId, params.operatorUserId, params.passId);
      if (params.isZoneCheckpoint) {
        db.prepare(`
          INSERT INTO access_zone_logs (id, event_id, pass_id, guest_id, zone_id, gate_id, operator_user_id, direction, result, reason)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'denied', '\u10D0\u10E0\u10D0\u10E1\u10D0\u10D9\u10DB\u10D0\u10E0\u10D8\u10E1\u10D8 \u10D6\u10DD\u10DC\u10D8\u10E1 \u10E3\u10E4\u10DA\u10D4\u10D1\u10D0')
        `).run(
          generateId("zlog"),
          params.eventId,
          params.passId,
          pass.guest_id ? String(pass.guest_id) : null,
          targetZoneId,
          params.gateId ?? null,
          params.operatorUserId,
          params.zoneDirection ?? "entry"
        );
      }
      throw new CheckinError(403, "WRONG_ZONE", "\u10EC\u10D5\u10D3\u10DD\u10DB\u10D0 \u10D0\u10D9\u10E0\u10EB\u10D0\u10DA\u10E3\u10DA\u10D8\u10D0 \u10D0\u10DB \u10D6\u10DD\u10DC\u10D0\u10E8\u10D8");
    }
    if (params.isZoneCheckpoint && targetZoneId) {
      const zLogId = generateId("zlog");
      db.prepare(`
        INSERT INTO access_zone_logs (id, event_id, pass_id, guest_id, zone_id, gate_id, operator_user_id, direction, result, reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'granted', ?)
      `).run(
        zLogId,
        params.eventId,
        params.passId,
        pass.guest_id ? String(pass.guest_id) : null,
        targetZoneId,
        params.gateId ?? null,
        params.operatorUserId,
        params.zoneDirection ?? "entry",
        params.notes ?? "Zone access granted"
      );
      return {
        idempotentReplay: false,
        zoneOnly: true,
        zoneLogId: zLogId
      };
    }
    const allowedGates = JSON.parse(String(pass.allowed_gate_ids_json || "[]"));
    if (params.gateId && allowedGates.length > 0 && !allowedGates.includes(params.gateId)) {
      throw new CheckinError(403, "WRONG_GATE", "\u10D4\u10E1 \u10E8\u10D4\u10E1\u10D0\u10E1\u10D5\u10DA\u10D4\u10DA\u10D8 \u10D0\u10E0 \u10D0\u10E0\u10D8\u10E1 \u10D3\u10D0\u10E8\u10D5\u10D4\u10D1\u10E3\u10DA\u10D8 \u10D0\u10DB \u10D1\u10D8\u10DA\u10D4\u10D7\u10D8\u10E1\u10D7\u10D5\u10D8\u10E1");
    }
    const count = Math.max(1, Math.floor(params.peopleCount));
    const allowReentry = pass.allow_reentry === 1;
    const remaining = computeRemainingAdmissions(Number(pass.allowed_admissions), Number(pass.used_admissions));
    let effectiveIncrement = count;
    if (remaining === 0 && allowReentry && params.isReentry) {
      effectiveIncrement = 0;
    } else {
      const updateResult = db.prepare(`
          UPDATE passes
          SET used_admissions = used_admissions + ?
          WHERE id = ? AND event_id = ? AND status = 'active' AND (used_admissions + ?) <= allowed_admissions
        `).run(count, params.passId, params.eventId, count);
      if (updateResult.changes === 0) {
        db.prepare(`
          INSERT INTO scan_attempts (id, event_id, gate_id, zone_id, operator_user_id, pass_id, result_code, message)
          VALUES (?, ?, ?, ?, ?, ?, 'ALREADY_USED', '\u10D3\u10D0\u10E8\u10D5\u10D4\u10D1\u10D8\u10E1 \u10DA\u10D8\u10DB\u10D8\u10E2\u10D8 \u10D0\u10DB\u10DD\u10EC\u10E3\u10E0\u10E3\u10DA\u10D8\u10D0')
        `).run(generateId("scn"), params.eventId, params.gateId ?? null, targetZoneId, params.operatorUserId, params.passId);
        throw new CheckinError(409, "ALREADY_USED", "\u10D1\u10D8\u10DA\u10D4\u10D7\u10D8 \u10E3\u10D9\u10D5\u10D4 \u10D2\u10D0\u10DB\u10DD\u10E7\u10D4\u10DC\u10D4\u10D1\u10E3\u10DA\u10D8\u10D0 \u10D0\u10DC \u10D3\u10D0\u10E0\u10E9\u10D4\u10DC\u10D8\u10DA\u10D8 \u10E0\u10D0\u10DD\u10D3\u10D4\u10DC\u10DD\u10D1\u10D0 \u10D0\u10E0\u10D0\u10E1\u10D0\u10D9\u10DB\u10D0\u10E0\u10D8\u10E1\u10D8\u10D0");
      }
    }
    const txId = generateId("adm");
    const peopleCountRecorded = effectiveIncrement === 0 ? 0 : count;
    db.prepare(`
      INSERT INTO admission_transactions (
        id, event_id, pass_id, guest_id, operator_user_id, gate_id, zone_id,
        method, action_type, people_count, idempotency_key, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'admit', ?, ?, 'committed', ?)
    `).run(
      txId,
      params.eventId,
      params.passId,
      pass.guest_id ? String(pass.guest_id) : null,
      params.operatorUserId,
      params.gateId ?? null,
      targetZoneId,
      params.method,
      peopleCountRecorded,
      params.idempotencyKey,
      params.notes ?? (effectiveIncrement === 0 ? "Re-entry permitted" : "")
    );
    const txRow = db.prepare("SELECT * FROM admission_transactions WHERE id = ?").get(txId);
    const updatedPass = db.prepare("SELECT * FROM passes WHERE id = ?").get(params.passId);
    return {
      idempotentReplay: false,
      zoneOnly: false,
      transaction: txRow,
      pass: updatedPass
    };
  });
}
function admitGuestWithoutQrTransaction(db, params) {
  return runInTransaction(db, () => {
    const existing = db.prepare("SELECT * FROM admission_transactions WHERE event_id = ? AND idempotency_key = ?").get(params.eventId, params.idempotencyKey);
    if (existing) {
      return { idempotentReplay: true, transaction: existing };
    }
    const guest = db.prepare("SELECT * FROM guests WHERE id = ? AND event_id = ?").get(params.guestId, params.eventId);
    if (!guest) {
      throw new CheckinError(404, "GUEST_NOT_FOUND", "\u10E1\u10E2\u10E3\u10DB\u10D0\u10E0\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0");
    }
    let pass = db.prepare(`
        SELECT * FROM passes
        WHERE event_id = ? AND guest_id = ? AND status = 'active'
        ORDER BY (allowed_admissions - used_admissions) DESC, issued_at ASC
        LIMIT 1
      `).get(params.eventId, params.guestId);
    if (!pass) {
      const membership = db.prepare(`
          SELECT glm.*, gl.default_category_id
          FROM guest_list_memberships glm
          JOIN guest_lists gl ON gl.id = glm.guest_list_id
          WHERE glm.guest_id = ? AND gl.event_id = ?
          ORDER BY glm.created_at DESC
          LIMIT 1
        `).get(params.guestId, params.eventId);
      let categoryId = membership?.category_id || membership?.default_category_id;
      if (!categoryId) {
        const fallbackCat = db.prepare("SELECT id FROM ticket_categories WHERE event_id = ? AND is_active = 1 LIMIT 1").get(params.eventId);
        categoryId = fallbackCat?.id;
      }
      if (!categoryId) {
        throw new CheckinError(400, "NO_CATEGORY", "\u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D0\u10E1 \u10D0\u10E0 \u10D0\u10E5\u10D5\u10E1 \u10D0\u10E5\u10E2\u10D8\u10E3\u10E0\u10D8 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D8\u10E1 \u10D9\u10D0\u10E2\u10D4\u10D2\u10DD\u10E0\u10D8\u10D0");
      }
      const allowed = Number(membership?.allowed_attendees ?? 1);
      const newPassId = generateId("pass");
      const ticketNo = `EF-MAN-${Date.now().toString(36).toUpperCase().slice(-6)}`;
      db.prepare(`
        INSERT INTO passes (
          id, event_id, category_id, guest_id, guest_list_id, ticket_number,
          pass_type, status, allowed_admissions, used_admissions, allow_reentry, issued_by
        ) VALUES (?, ?, ?, ?, ?, ?, 'manual_list_entry', 'active', ?, 0, 0, ?)
      `).run(
        newPassId,
        params.eventId,
        String(categoryId),
        params.guestId,
        membership?.guest_list_id ? String(membership.guest_list_id) : null,
        ticketNo,
        allowed,
        params.operatorUserId
      );
      pass = db.prepare("SELECT * FROM passes WHERE id = ?").get(newPassId);
    }
    const count = Math.max(1, Math.floor(params.peopleCount));
    const upd = db.prepare(`
        UPDATE passes
        SET used_admissions = used_admissions + ?
        WHERE id = ? AND event_id = ? AND status = 'active' AND (used_admissions + ?) <= allowed_admissions
      `).run(count, String(pass.id), params.eventId, count);
    if (upd.changes === 0) {
      throw new CheckinError(409, "ALREADY_USED", "\u10E1\u10E2\u10E3\u10DB\u10E0\u10D8\u10E1 \u10D3\u10D0\u10E8\u10D5\u10D4\u10D1\u10D8\u10E1 \u10DA\u10D8\u10DB\u10D8\u10E2\u10D8 \u10E3\u10D9\u10D5\u10D4 \u10D0\u10DB\u10DD\u10EC\u10E3\u10E0\u10E3\u10DA\u10D8\u10D0");
    }
    const txId = generateId("adm");
    db.prepare(`
      INSERT INTO admission_transactions (
        id, event_id, pass_id, guest_id, operator_user_id, gate_id, zone_id,
        method, action_type, people_count, idempotency_key, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', 'admit', ?, ?, 'committed', ?)
    `).run(
      txId,
      params.eventId,
      String(pass.id),
      params.guestId,
      params.operatorUserId,
      params.gateId ?? null,
      params.zoneId ?? null,
      count,
      params.idempotencyKey,
      params.notes ?? "Manual guest-list admission"
    );
    const txRow = db.prepare("SELECT * FROM admission_transactions WHERE id = ?").get(txId);
    const updatedPass = db.prepare("SELECT * FROM passes WHERE id = ?").get(String(pass.id));
    return { idempotentReplay: false, transaction: txRow, pass: updatedPass };
  });
}
function reverseAdmissionTransaction(db, params) {
  return runInTransaction(db, () => {
    const original = db.prepare(`
        SELECT * FROM admission_transactions
        WHERE id = ? AND event_id = ?
      `).get(params.transactionId, params.eventId);
    if (!original) {
      throw new CheckinError(404, "TX_NOT_FOUND", "\u10E8\u10D4\u10E1\u10D5\u10DA\u10D8\u10E1 \u10E9\u10D0\u10DC\u10D0\u10EC\u10D4\u10E0\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0");
    }
    if (String(original.action_type) !== "admit" || String(original.status) !== "committed") {
      throw new CheckinError(409, "ALREADY_REVERSED", "\u10D4\u10E1 \u10E8\u10D4\u10E1\u10D5\u10DA\u10D0 \u10E3\u10D9\u10D5\u10D4 \u10D2\u10D0\u10E3\u10E5\u10DB\u10D4\u10D1\u10E3\u10DA\u10D8\u10D0");
    }
    const peopleCount = Number(original.people_count);
    db.prepare(`UPDATE admission_transactions SET status = 'reversed' WHERE id = ?`).run(params.transactionId);
    if (peopleCount > 0) {
      db.prepare(`
        UPDATE passes
        SET used_admissions = MAX(0, used_admissions - ?)
        WHERE id = ?
      `).run(peopleCount, String(original.pass_id));
    }
    const reversalId = generateId("rev");
    db.prepare(`
      INSERT INTO admission_transactions (
        id, event_id, pass_id, guest_id, operator_user_id, gate_id, zone_id,
        method, action_type, people_count, idempotency_key, status, reversed_transaction_id, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reversal', ?, ?, 'committed', ?, ?)
    `).run(
      reversalId,
      params.eventId,
      String(original.pass_id),
      original.guest_id ? String(original.guest_id) : null,
      params.operatorUserId,
      original.gate_id ? String(original.gate_id) : null,
      original.zone_id ? String(original.zone_id) : null,
      String(original.method),
      -peopleCount,
      `rev_${params.transactionId}`,
      params.transactionId,
      params.reason || "\u10E1\u10E3\u10DE\u10D4\u10E0\u10D5\u10D0\u10D8\u10D6\u10D4\u10E0\u10D8\u10E1 \u10DB\u10D8\u10D4\u10E0 \u10D2\u10D0\u10E3\u10E5\u10DB\u10D4\u10D1\u10E3\u10DA\u10D8 \u10E8\u10D4\u10EA\u10D3\u10DD\u10DB\u10D0"
    );
    writeAuditLog(db, {
      organizationId: params.organizationId,
      eventId: params.eventId,
      actorUserId: params.operatorUserId,
      action: "ADMISSION_REVERSED",
      targetType: "admission_transaction",
      targetId: params.transactionId,
      before: { status: "committed", peopleCount },
      after: { status: "reversed", reversalId, reason: params.reason }
    });
    return {
      reversalId,
      reversedTransactionId: params.transactionId,
      restoredCount: peopleCount
    };
  });
}

// src/server/services/publicInviteService.ts
import crypto2 from "node:crypto";
var OTP_TTL_MS = 5 * 6e4;
var OTP_MAX_ATTEMPTS = 5;
var GUEST_SESSION_TTL_MS = 30 * 24 * 60 * 6e4;
function newInviteToken() {
  return crypto2.randomBytes(9).toString("base64url");
}
function getEventByInviteToken(db, token) {
  if (!token || token.length > 64) return void 0;
  return db.prepare("SELECT * FROM events WHERE invite_token = ?").get(token);
}
function getEventInviteRow(db, eventId) {
  return db.prepare("SELECT * FROM events WHERE id = ?").get(eventId);
}
function countAllocated(db, ev) {
  if (!ev.invite_category_id) return 0;
  const row = db.prepare(`SELECT COUNT(*) as cnt FROM passes WHERE category_id = ? AND status = 'active'`).get(ev.invite_category_id);
  return Number(row.cnt);
}
function getInviteStats(db, ev) {
  const regRow = db.prepare(`
      SELECT COUNT(*) as registrations,
             COUNT(CASE WHEN status = 'blocked' THEN 1 END) as blocked,
             COUNT(CASE WHEN phone_verified_at IS NOT NULL THEN 1 END) as verified
      FROM invitation_registrations WHERE event_id = ?
    `).get(ev.id);
  const passRow = db.prepare(`
      SELECT
        COUNT(CASE WHEN status = 'active' THEN 1 END) as issued,
        COUNT(CASE WHEN status = 'active' AND used_admissions >= allowed_admissions THEN 1 END) as used,
        COUNT(CASE WHEN status = 'active' AND used_admissions < allowed_admissions THEN 1 END) as active,
        COUNT(CASE WHEN status = 'revoked' THEN 1 END) as revoked
      FROM passes WHERE event_id = ? AND registration_id IS NOT NULL
    `).get(ev.id);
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
    allocatedPercent: total > 0 ? Math.round(allocated / total * 1e3) / 10 : 0
  };
}
function computeAvailability(db, ev, now = /* @__PURE__ */ new Date()) {
  if (ev.invite_enabled !== 1 || !ev.invite_token) return "disabled";
  if (ev.invite_status === "closed") return "closed";
  if (ev.invite_status === "paused") return "paused";
  if (ev.invite_reg_start && new Date(ev.invite_reg_start) > now) return "not_started";
  if (ev.invite_reg_deadline && new Date(ev.invite_reg_deadline) < now) return "ended";
  if (countAllocated(db, ev) >= Number(ev.invite_total_limit || 0)) return "full";
  return "open";
}
function ensureInviteCategory(db, ev, templateId, totalLimit) {
  if (ev.invite_category_id) {
    const exists = db.prepare("SELECT id FROM ticket_categories WHERE id = ?").get(ev.invite_category_id);
    if (exists) {
      db.prepare("UPDATE ticket_categories SET total_quantity = ?, template_id = COALESCE(?, template_id), is_active = 1 WHERE id = ?").run(totalLimit, templateId, ev.invite_category_id);
      return ev.invite_category_id;
    }
  }
  const base = db.prepare(`
      SELECT allowed_gate_ids_json, allowed_zone_ids_json FROM ticket_categories
      WHERE event_id = ? AND LOWER(name) NOT LIKE '%vip%' AND LOWER(name) NOT LIKE '%backstage%'
      ORDER BY CASE WHEN LOWER(name) LIKE '%invitation%' THEN 0 ELSE 1 END, created_at
      LIMIT 1
    `).get(ev.id);
  const catId = generateId("cat");
  db.prepare(`
    INSERT INTO ticket_categories (
      id, event_id, name, color, description, total_quantity, issued_quantity,
      price_gel, max_admissions_per_pass, allow_reentry, allowed_gate_ids_json,
      allowed_zone_ids_json, template_id, is_active
    ) VALUES (?, ?, 'Public Invitation', '#7C3AED', '\u10E1\u10D0\u10EF\u10D0\u10E0\u10DD \u10DA\u10D8\u10DC\u10D9\u10D8\u10D7 \u10E0\u10D4\u10D2\u10D8\u10E1\u10E2\u10E0\u10D8\u10E0\u10D4\u10D1\u10E3\u10DA\u10D8 \u10DB\u10DD\u10E1\u10D0\u10EC\u10D5\u10D4\u10D5\u10D4\u10D1\u10D8', ?, 0, 0, 1, 0, ?, ?, ?, 1)
  `).run(
    catId,
    ev.id,
    totalLimit,
    base?.allowed_gate_ids_json || "[]",
    base?.allowed_zone_ids_json || "[]",
    templateId
  );
  return catId;
}
function issueInvitationPasses(db, ev, reg, quantity, source, actorUserId) {
  if (!ev.invite_category_id) throw new CheckinError(409, "NOT_CONFIGURED", "Invitation registration is not configured");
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
  const ids = [];
  for (let i = 0; i < quantity; i++) {
    const passId = generateId("pass");
    const ticketNumber = `INV-${crypto2.randomBytes(4).toString("hex").toUpperCase()}`;
    insertPass.run(passId, ev.id, ev.invite_category_id, reg.guest_id, ticketNumber, ev.invite_template_id, actorUserId, reg.id, source);
    const qr = createQrCredentialPayload(ev.id, passId);
    insertQr.run(generateId("qr"), passId, ev.id, qr.tokenHash, qr.tokenCiphertext, qr.tokenPrefix);
    ids.push(passId);
  }
  syncCategoryIssued(db, ev.invite_category_id);
  return ids;
}
function syncCategoryIssued(db, categoryId) {
  db.prepare(`
    UPDATE ticket_categories
    SET issued_quantity = (SELECT COUNT(*) FROM passes WHERE category_id = ? AND status = 'active')
    WHERE id = ?
  `).run(categoryId, categoryId);
}
function createGuestRow(db, ev, firstName, lastName, phone) {
  const guestId = generateId("gst");
  const fullName = `${firstName} ${lastName}`.trim();
  db.prepare(`
    INSERT INTO guests (id, organization_id, event_id, first_name, last_name, full_name, normalized_search, phone, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Public invitation')
  `).run(guestId, ev.organization_id, ev.id, firstName, lastName, fullName, normalizeSearchText(`${fullName} ${phone}`), phone);
  return guestId;
}
function ensureCapacity(db, ev, quantity) {
  const allocated = countAllocated(db, ev);
  const available = Math.max(0, Number(ev.invite_total_limit || 0) - allocated);
  if (available <= 0) {
    throw new CheckinError(409, "CAPACITY_FULL", "Registration is now closed. All available invitations have been claimed.", { available: 0 });
  }
  if (quantity > available) {
    throw new CheckinError(409, "QUANTITY_UNAVAILABLE", `Only ${available} invitation(s) are still available.`, { available });
  }
}
function claimInvitations(db, ev, input) {
  return runInTransaction(db, () => {
    const fresh = getEventInviteRow(db, ev.id);
    const existing = db.prepare("SELECT * FROM invitation_registrations WHERE event_id = ? AND phone_normalized = ?").get(fresh.id, input.phone);
    if (existing) {
      const preassigned = existing.source === "admin" && !existing.phone_verified_at;
      if (input.verified && !existing.phone_verified_at) {
        db.prepare(`UPDATE invitation_registrations SET phone_verified_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).run(String(existing.id));
      }
      return { registrationId: String(existing.id), alreadyRegistered: !preassigned, preassigned, created: 0 };
    }
    if (input.lookupOnly) {
      throw new CheckinError(404, "NOT_REGISTERED", "No invitations are registered for this number.");
    }
    const availability = computeAvailability(db, fresh);
    if (availability === "full") {
      throw new CheckinError(409, "CAPACITY_FULL", "Registration is now closed. All available invitations have been claimed.", { available: 0 });
    }
    if (availability !== "open") {
      throw new CheckinError(403, `REGISTRATION_${availability.toUpperCase()}`, "Registration is not open for new guests.");
    }
    const maxPer = Math.max(1, Number(fresh.invite_max_per_phone || 1));
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > maxPer) {
      throw new CheckinError(400, "INVALID_QUANTITY", `Choose between 1 and ${maxPer} invitations.`);
    }
    ensureCapacity(db, fresh, input.quantity);
    const guestId = createGuestRow(db, fresh, input.firstName, input.lastName, input.phone);
    const regId = generateId("ireg");
    db.prepare(`
      INSERT INTO invitation_registrations (
        id, event_id, guest_id, first_name, last_name, phone_normalized, phone_verified_at,
        initial_requested_quantity, status, source
      ) VALUES (?, ?, ?, ?, ?, ?, ${input.verified ? "datetime('now')" : "NULL"}, ?, 'active', 'public')
    `).run(regId, fresh.id, guestId, input.firstName, input.lastName, input.phone, input.quantity);
    issueInvitationPasses(db, fresh, { id: regId, guest_id: guestId }, input.quantity, "automatic", null);
    writeAuditLog(db, {
      organizationId: fresh.organization_id,
      eventId: fresh.id,
      action: "INVITE_REGISTERED",
      targetType: "invitation_registration",
      targetId: regId,
      after: { quantity: input.quantity, verified: input.verified }
    });
    return { registrationId: regId, alreadyRegistered: false, preassigned: false, created: input.quantity };
  });
}
function hashOtp(verificationId, code) {
  return hashToken(`otp:${verificationId}:${code}`);
}
function createPhoneVerification(db, params) {
  const id = generateId("pv");
  const code = String(crypto2.randomInt(0, 1e6)).padStart(6, "0");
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
function checkPhoneVerification(db, eventId, verificationId, code) {
  return runInTransaction(db, () => {
    const row = db.prepare("SELECT * FROM phone_verifications WHERE id = ? AND event_id = ?").get(verificationId, eventId);
    if (!row) throw new CheckinError(404, "OTP_NOT_FOUND", "Verification request not found. Request a new code.");
    if (row.verified_at) throw new CheckinError(409, "OTP_USED", "This code was already used. Request a new code.");
    if (new Date(String(row.expires_at)) < /* @__PURE__ */ new Date()) throw new CheckinError(410, "OTP_EXPIRED", "The code has expired. Request a new code.");
    if (Number(row.attempts) >= Number(row.max_attempts)) {
      throw new CheckinError(429, "OTP_LOCKED", "Too many wrong attempts. Request a new code.");
    }
    const expected = Buffer.from(String(row.code_hash));
    const actual = Buffer.from(hashOtp(verificationId, String(code).trim()));
    const ok = expected.length === actual.length && crypto2.timingSafeEqual(expected, actual);
    if (!ok) {
      db.prepare("UPDATE phone_verifications SET attempts = attempts + 1 WHERE id = ?").run(verificationId);
      const left = Number(row.max_attempts) - Number(row.attempts) - 1;
      throw new CheckinError(400, "OTP_INVALID", `Incorrect code. ${Math.max(0, left)} attempt(s) left.`, { attemptsLeft: Math.max(0, left) });
    }
    db.prepare(`UPDATE phone_verifications SET verified_at = datetime('now') WHERE id = ?`).run(verificationId);
    return {
      phone: String(row.phone_normalized),
      payload: JSON.parse(String(row.payload_json || "{}"))
    };
  });
}
function createGuestSession(db, eventId, registrationId) {
  const raw = crypto2.randomBytes(32).toString("base64url");
  db.prepare(`INSERT INTO invite_guest_sessions (id, event_id, registration_id, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)`).run(generateId("igs"), eventId, registrationId, hashToken(`igs:${raw}`), new Date(Date.now() + GUEST_SESSION_TTL_MS).toISOString());
  return raw;
}
function resolveGuestSession(db, eventId, raw) {
  if (!raw) return null;
  const row = db.prepare("SELECT registration_id, expires_at FROM invite_guest_sessions WHERE token_hash = ? AND event_id = ?").get(hashToken(`igs:${raw}`), eventId);
  if (!row || new Date(row.expires_at) < /* @__PURE__ */ new Date()) return null;
  return row.registration_id;
}
function passDisplayStatus(p, eventEnd) {
  if (p.status === "revoked" || p.status === "voided") return "revoked";
  if (Number(p.used_admissions) >= Number(p.allowed_admissions)) return "used";
  if (p.status === "expired" || eventEnd && new Date(eventEnd) < /* @__PURE__ */ new Date()) return "expired";
  return "active";
}
function listRegistrationPasses(db, ev, registrationId, withQr) {
  const rows = db.prepare(`
      SELECT p.id, p.ticket_number, p.status, p.allowed_admissions, p.used_admissions, p.issued_at,
             p.revoked_at, p.revoked_reason, p.issue_source, p.template_id, u.full_name as revoked_by_name,
             (SELECT MAX(created_at) FROM admission_transactions at WHERE at.pass_id = p.id AND at.action_type = 'admit' AND at.status = 'committed') as used_at,
             (SELECT token_ciphertext FROM qr_credentials qc WHERE qc.pass_id = p.id AND qc.is_active = 1 ORDER BY created_at DESC LIMIT 1) as token_ciphertext
      FROM passes p
      LEFT JOIN users u ON u.id = p.revoked_by
      WHERE p.registration_id = ? AND p.event_id = ?
      ORDER BY p.issued_at, p.ticket_number
    `).all(registrationId, ev.id);
  return rows.map((r, index) => {
    const status = passDisplayStatus(r, ev.end_at);
    let qrToken = null;
    if (withQr && status !== "revoked" && r.token_ciphertext) {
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
      source: String(r.issue_source || "automatic"),
      issuedAt: String(r.issued_at),
      usedAt: r.used_at ? String(r.used_at) : null,
      revokedAt: r.revoked_at ? String(r.revoked_at) : null,
      revokedReason: r.revoked_reason ? String(r.revoked_reason) : null,
      revokedBy: r.revoked_by_name ? String(r.revoked_by_name) : null,
      templateId: r.template_id ? String(r.template_id) : null,
      qrToken
    };
  });
}
function loadRegistration(db, eventId, regId) {
  const reg = db.prepare("SELECT * FROM invitation_registrations WHERE id = ? AND event_id = ?").get(regId, eventId);
  if (!reg) throw new CheckinError(404, "REGISTRATION_NOT_FOUND", "Registration not found");
  return reg;
}
function adminCreateRegistration(db, eventId, actor, input) {
  return runInTransaction(db, () => {
    const ev = getEventInviteRow(db, eventId);
    if (!ev.invite_category_id) throw new CheckinError(409, "NOT_CONFIGURED", "Enable public invitations first");
    const dup = db.prepare("SELECT id FROM invitation_registrations WHERE event_id = ? AND phone_normalized = ?").get(eventId, input.phone);
    if (dup) throw new CheckinError(409, "PHONE_EXISTS", "This phone number is already registered for this event");
    ensureCapacity(db, ev, input.quantity);
    const guestId = createGuestRow(db, ev, input.firstName, input.lastName, input.phone);
    const regId = generateId("ireg");
    db.prepare(`
      INSERT INTO invitation_registrations (id, event_id, guest_id, first_name, last_name, phone_normalized,
        initial_requested_quantity, status, source, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 'admin', ?)
    `).run(regId, eventId, guestId, input.firstName, input.lastName, input.phone, input.quantity, actor.userId);
    issueInvitationPasses(db, ev, { id: regId, guest_id: guestId }, input.quantity, "admin", actor.userId);
    writeAuditLog(db, {
      organizationId: actor.organizationId,
      eventId,
      actorUserId: actor.userId,
      action: "INVITE_PREASSIGNED",
      targetType: "invitation_registration",
      targetId: regId,
      after: { quantity: input.quantity }
    });
    return { registrationId: regId };
  });
}
function adminAddInvitations(db, eventId, regId, actor, quantity) {
  return runInTransaction(db, () => {
    const ev = getEventInviteRow(db, eventId);
    const reg = loadRegistration(db, eventId, regId);
    ensureCapacity(db, ev, quantity);
    const before = activeCount(db, regId);
    issueInvitationPasses(db, ev, { id: regId, guest_id: reg.guest_id }, quantity, "admin", actor.userId);
    db.prepare(`UPDATE invitation_registrations SET updated_at = datetime('now') WHERE id = ?`).run(regId);
    writeAuditLog(db, {
      organizationId: actor.organizationId,
      eventId,
      actorUserId: actor.userId,
      action: "INVITES_ADDED",
      targetType: "invitation_registration",
      targetId: regId,
      before: { active: before },
      after: { active: before + quantity, added: quantity }
    });
    return { added: quantity };
  });
}
function activeCount(db, regId) {
  return Number(db.prepare(`SELECT COUNT(*) as c FROM passes WHERE registration_id = ? AND status = 'active'`).get(regId).c);
}
function revokePassRow(db, passId, actorUserId, reason) {
  db.prepare(`UPDATE passes SET status = 'revoked', revoked_at = datetime('now'), revoked_reason = ?, revoked_by = ? WHERE id = ?`).run(reason, actorUserId, passId);
  db.prepare("UPDATE qr_credentials SET is_active = 0 WHERE pass_id = ?").run(passId);
}
function adminRevokeInvitation(db, eventId, passId, actor, reason) {
  return runInTransaction(db, () => {
    const pass = db.prepare("SELECT * FROM passes WHERE id = ? AND event_id = ?").get(passId, eventId);
    if (!pass) throw new CheckinError(404, "PASS_NOT_FOUND", "Invitation not found");
    if (pass.status === "revoked") return { ok: true };
    revokePassRow(db, passId, actor.userId, reason || "Cancelled by the organizer");
    syncCategoryIssued(db, String(pass.category_id));
    writeAuditLog(db, {
      organizationId: actor.organizationId,
      eventId,
      actorUserId: actor.userId,
      action: "INVITE_REVOKED",
      targetType: "pass",
      targetId: passId,
      before: { status: pass.status, registrationId: pass.registration_id },
      after: { status: "revoked", reason }
    });
    return { ok: true };
  });
}
function adminReactivateInvitation(db, eventId, passId, actor) {
  return runInTransaction(db, () => {
    const ev = getEventInviteRow(db, eventId);
    const pass = db.prepare("SELECT * FROM passes WHERE id = ? AND event_id = ?").get(passId, eventId);
    if (!pass) throw new CheckinError(404, "PASS_NOT_FOUND", "Invitation not found");
    if (pass.status !== "revoked") return { ok: true };
    if (Number(pass.used_admissions) > 0) throw new CheckinError(409, "PASS_USED", "A used invitation cannot be re-activated");
    if (String(pass.category_id) === ev.invite_category_id) ensureCapacity(db, ev, 1);
    db.prepare(`UPDATE passes SET status = 'active', revoked_at = NULL, revoked_reason = NULL, revoked_by = NULL WHERE id = ?`).run(passId);
    const latest = db.prepare("SELECT id FROM qr_credentials WHERE pass_id = ? ORDER BY created_at DESC LIMIT 1").get(passId);
    if (latest) db.prepare("UPDATE qr_credentials SET is_active = 1 WHERE id = ?").run(latest.id);
    syncCategoryIssued(db, String(pass.category_id));
    writeAuditLog(db, {
      organizationId: actor.organizationId,
      eventId,
      actorUserId: actor.userId,
      action: "INVITE_REACTIVATED",
      targetType: "pass",
      targetId: passId,
      before: { status: "revoked" },
      after: { status: "active", registrationId: pass.registration_id }
    });
    return { ok: true };
  });
}
function adminRevokeAll(db, eventId, regId, actor, reason) {
  return runInTransaction(db, () => {
    loadRegistration(db, eventId, regId);
    const passes = db.prepare(`SELECT id, category_id FROM passes WHERE registration_id = ? AND status = 'active'`).all(regId);
    for (const p of passes) revokePassRow(db, p.id, actor.userId, reason || "Cancelled by the organizer");
    for (const cat of new Set(passes.map((p) => p.category_id))) syncCategoryIssued(db, cat);
    writeAuditLog(db, {
      organizationId: actor.organizationId,
      eventId,
      actorUserId: actor.userId,
      action: "INVITES_REVOKED_ALL",
      targetType: "invitation_registration",
      targetId: regId,
      before: { active: passes.length },
      after: { active: 0, reason }
    });
    return { revoked: passes.length };
  });
}
function adminSetQuantity(db, eventId, regId, actor, target) {
  const current = activeCount(db, regId);
  if (target > current) return adminAddInvitations(db, eventId, regId, actor, target - current);
  if (target === current) return { ok: true };
  return runInTransaction(db, () => {
    loadRegistration(db, eventId, regId);
    const unused = db.prepare(`SELECT id, category_id FROM passes WHERE registration_id = ? AND status = 'active' AND used_admissions = 0 ORDER BY issued_at DESC, ticket_number DESC`).all(regId);
    const toRevoke = current - target;
    if (unused.length < toRevoke) {
      throw new CheckinError(409, "TOO_MANY_USED", `Only ${unused.length} unused invitation(s) can be cancelled`);
    }
    const chosen = unused.slice(0, toRevoke);
    for (const p of chosen) revokePassRow(db, p.id, actor.userId, "Quantity reduced by the organizer");
    for (const cat of new Set(chosen.map((p) => p.category_id))) syncCategoryIssued(db, cat);
    writeAuditLog(db, {
      organizationId: actor.organizationId,
      eventId,
      actorUserId: actor.userId,
      action: "INVITES_QUANTITY_REDUCED",
      targetType: "invitation_registration",
      targetId: regId,
      before: { active: current },
      after: { active: target }
    });
    return { ok: true };
  });
}
function adminSetBlocked(db, eventId, regId, actor, blocked) {
  return runInTransaction(db, () => {
    const reg = loadRegistration(db, eventId, regId);
    const status = blocked ? "blocked" : "active";
    db.prepare(`UPDATE invitation_registrations SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(status, regId);
    writeAuditLog(db, {
      organizationId: actor.organizationId,
      eventId,
      actorUserId: actor.userId,
      action: blocked ? "INVITE_GUEST_BLOCKED" : "INVITE_GUEST_UNBLOCKED",
      targetType: "invitation_registration",
      targetId: regId,
      before: { status: reg.status },
      after: { status }
    });
    return { ok: true };
  });
}
function adminEditRegistration(db, eventId, regId, actor, input) {
  return runInTransaction(db, () => {
    const reg = loadRegistration(db, eventId, regId);
    if (input.phone !== reg.phone_normalized) {
      const dup = db.prepare("SELECT id FROM invitation_registrations WHERE event_id = ? AND phone_normalized = ? AND id != ?").get(eventId, input.phone, regId);
      if (dup) throw new CheckinError(409, "PHONE_EXISTS", "This phone number is already registered for this event");
    }
    const phoneChanged = input.phone !== reg.phone_normalized;
    db.prepare(`
      UPDATE invitation_registrations
      SET first_name = ?, last_name = ?, phone_normalized = ?,
          phone_verified_at = ${phoneChanged ? "NULL" : "phone_verified_at"}, updated_at = datetime('now')
      WHERE id = ?
    `).run(input.firstName, input.lastName, input.phone, regId);
    if (phoneChanged) db.prepare("DELETE FROM invite_guest_sessions WHERE registration_id = ?").run(regId);
    if (reg.guest_id) {
      const fullName = `${input.firstName} ${input.lastName}`.trim();
      db.prepare(`UPDATE guests SET first_name = ?, last_name = ?, full_name = ?, phone = ?, normalized_search = ?, updated_at = datetime('now') WHERE id = ?`).run(input.firstName, input.lastName, fullName, input.phone, normalizeSearchText(`${fullName} ${input.phone}`), reg.guest_id);
    }
    writeAuditLog(db, {
      organizationId: actor.organizationId,
      eventId,
      actorUserId: actor.userId,
      action: "INVITE_GUEST_EDITED",
      targetType: "invitation_registration",
      targetId: regId,
      before: { firstName: reg.first_name, lastName: reg.last_name, phoneChanged: false },
      after: { firstName: input.firstName, lastName: input.lastName, phoneChanged }
    });
    return { ok: true };
  });
}
function getRegistrationHistory(db, eventId, regId) {
  return db.prepare(`
      SELECT a.id, a.action, a.before_json, a.after_json, a.created_at, u.full_name as actor_name
      FROM audit_logs a
      LEFT JOIN users u ON u.id = a.actor_user_id
      WHERE a.event_id = ? AND (
        a.target_id = ? OR a.target_id IN (SELECT id FROM passes WHERE registration_id = ?)
      )
      ORDER BY a.created_at DESC
      LIMIT 200
    `).all(eventId, regId, regId);
}

// src/server/inviteRoutes.ts
var hits = /* @__PURE__ */ new Map();
function allow(key, max, windowMs) {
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
function clientIp(req) {
  return String(req.ip || req.socket.remoteAddress || "unknown");
}
function sendError(res, err) {
  if (err instanceof CheckinError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code, ...err.details || {} });
  }
  throw err;
}
var nameField = z.string().trim().min(1).max(80);
function publicEventView(db, ev) {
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
    registrationStart: ev.invite_reg_start
  };
}
function loadTemplate(db, templateId) {
  if (!templateId) return null;
  const tpl = db.prepare("SELECT * FROM invitation_templates WHERE id = ?").get(templateId);
  if (!tpl) return null;
  return {
    ...tpl,
    elements: db.prepare("SELECT * FROM template_elements WHERE template_id = ? ORDER BY z_index ASC").all(templateId)
  };
}
async function guestPassesPayload(db, ev, registrationId) {
  const reg = db.prepare("SELECT * FROM invitation_registrations WHERE id = ?").get(registrationId);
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
      qrDataUrl: p.qrToken ? await QRCode.toDataURL(p.qrToken, { errorCorrectionLevel: "H", margin: 2, width: 512 }) : null
    }))
  );
  const templateIds = Array.from(new Set([ev.invite_template_id, ...withQr.map((p) => p.templateId)].filter(Boolean)));
  return {
    guest: {
      firstName: String(reg.first_name),
      lastName: String(reg.last_name),
      phoneMasked: maskPhone(String(reg.phone_normalized)),
      blocked: reg.status === "blocked"
    },
    passes: withQr,
    templates: templateIds.map((id) => loadTemplate(db, id)).filter(Boolean),
    defaultTemplateId: ev.invite_template_id
  };
}
function guestBearer(req) {
  const h = req.headers.authorization || "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
}
function registerPublicInviteRoutes(router, db) {
  router.get("/public/invite/:token", (req, res) => {
    if (!allow(`inv-view:${clientIp(req)}`, 120, 6e4)) return res.status(429).json({ error: "Too many requests", code: "RATE_LIMITED" });
    const ev = getEventByInviteToken(db, req.params.token);
    if (!ev || ev.invite_enabled !== 1) return res.status(404).json({ error: "Invitation link not found", code: "LINK_NOT_FOUND" });
    res.json({ event: publicEventView(db, ev) });
  });
  router.post("/public/invite/:token/start", async (req, res) => {
    const ip = clientIp(req);
    const ev = getEventByInviteToken(db, req.params.token);
    if (!ev || ev.invite_enabled !== 1) return res.status(404).json({ error: "Invitation link not found", code: "LINK_NOT_FOUND" });
    const lookup = req.body?.lookup === true;
    const schema = z.object({
      firstName: lookup ? z.string().trim().max(80).optional().default("") : nameField,
      lastName: lookup ? z.string().trim().max(80).optional().default("") : nameField,
      phone: z.string().trim().min(5).max(30),
      quantity: lookup ? z.number().int().min(1).max(100).optional().default(1) : z.number().int().min(1).max(100),
      website: z.string().max(0).optional(),
      // honeypot: real users never fill it
      lookup: z.boolean().optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Please fill in all fields correctly", code: "VALIDATION" });
    const phone = normalizePhone(parsed.data.phone);
    if (!phone) return res.status(400).json({ error: "Invalid phone number", code: "INVALID_PHONE" });
    const maxPer = Math.max(1, Number(ev.invite_max_per_phone || 1));
    if (parsed.data.quantity > maxPer) {
      return res.status(400).json({ error: `Choose between 1 and ${maxPer} invitations.`, code: "INVALID_QUANTITY" });
    }
    if (!allow(`inv-start-ip:${ip}`, 10, 10 * 6e4) || !allow(`inv-start-phone:${ev.id}:${phone}`, 3, 10 * 6e4) || !allow(`inv-start-event:${ev.id}`, 600, 6e4)) {
      return res.status(429).json({ error: "Too many attempts. Please try again in a few minutes.", code: "RATE_LIMITED" });
    }
    const payload = { firstName: parsed.data.firstName, lastName: parsed.data.lastName, quantity: parsed.data.quantity, lookupOnly: lookup };
    if (ev.invite_sms_required !== 1) {
      if (lookup) {
        return res.status(409).json({
          error: "Open the link on the device you registered with, or contact the organizer.",
          code: "ALREADY_REGISTERED_UNVERIFIED"
        });
      }
      const exists = db.prepare("SELECT id FROM invitation_registrations WHERE event_id = ? AND phone_normalized = ?").get(ev.id, phone);
      if (exists) {
        return res.status(409).json({
          error: "This number is already registered. Open the link on the device you registered with, or contact the organizer.",
          code: "ALREADY_REGISTERED_UNVERIFIED"
        });
      }
      try {
        const result = claimInvitations(db, ev, { ...payload, phone, verified: false });
        const sessionToken = createGuestSession(db, ev.id, result.registrationId);
        return res.status(201).json({ step: "done", sessionToken, result });
      } catch (err) {
        return sendError(res, err);
      }
    }
    const { id, code } = createPhoneVerification(db, { eventId: ev.id, phone, payload, ip });
    try {
      const sms = await sendOtpSms(phone, code, ev.name);
      res.json({
        step: "verify",
        verificationId: id,
        phoneMasked: maskPhone(phone),
        expiresInSeconds: 300,
        testMode: !sms.delivered,
        ...sms.devCode ? { devCode: sms.devCode } : {}
      });
    } catch (err) {
      console.error("OTP SMS failed:", err instanceof Error ? err.message : err);
      res.status(502).json({ error: "Could not send the SMS code. Please try again.", code: "SMS_FAILED" });
    }
  });
  router.post("/public/invite/:token/verify", (req, res) => {
    const ev = getEventByInviteToken(db, req.params.token);
    if (!ev || ev.invite_enabled !== 1) return res.status(404).json({ error: "Invitation link not found", code: "LINK_NOT_FOUND" });
    const schema = z.object({ verificationId: z.string().min(4).max(80), code: z.string().trim().regex(/^\d{6}$/) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter the 6-digit code", code: "VALIDATION" });
    if (!allow(`inv-verify-ip:${clientIp(req)}`, 30, 10 * 6e4)) {
      return res.status(429).json({ error: "Too many attempts. Please try again later.", code: "RATE_LIMITED" });
    }
    try {
      const verified = checkPhoneVerification(db, ev.id, parsed.data.verificationId, parsed.data.code);
      const result = claimInvitations(db, ev, {
        firstName: verified.payload.firstName,
        lastName: verified.payload.lastName,
        quantity: verified.payload.quantity,
        phone: verified.phone,
        verified: true,
        lookupOnly: Boolean(verified.payload.lookupOnly)
      });
      const sessionToken = createGuestSession(db, ev.id, result.registrationId);
      res.json({ step: "done", sessionToken, result });
    } catch (err) {
      sendError(res, err);
    }
  });
  router.get("/public/invite/:token/passes", async (req, res) => {
    const ev = getEventByInviteToken(db, req.params.token);
    if (!ev || ev.invite_enabled !== 1) return res.status(404).json({ error: "Invitation link not found", code: "LINK_NOT_FOUND" });
    const regId = resolveGuestSession(db, ev.id, guestBearer(req));
    if (!regId) return res.status(401).json({ error: "Please verify your phone number again", code: "SESSION_EXPIRED" });
    res.json(await guestPassesPayload(db, ev, regId));
  });
}
function registerAdminInviteRoutes(router, db, requireAuth, onChange) {
  const canView = createRequireEventPermission(db, "pass:view");
  const canIssue = createRequireEventPermission(db, "pass:issue");
  const canRevoke = createRequireEventPermission(db, "pass:revoke");
  const canEdit = createRequireEventPermission(db, "event:edit");
  const actorOf = (req) => ({ organizationId: req.auth.organizationId, userId: req.auth.id });
  const overview = (eventId) => {
    const ev = getEventInviteRow(db, eventId);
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
        smsRequired: ev.invite_sms_required === 1
      },
      availability: computeAvailability(db, ev),
      stats: getInviteStats(db, ev)
    };
  };
  router.get("/events/:eventId/invites", requireAuth, canView, (req, res) => {
    res.json(overview(req.params.eventId));
  });
  router.put("/events/:eventId/invites/settings", requireAuth, canEdit, (req, res) => {
    const schema = z.object({
      enabled: z.boolean(),
      templateId: z.string().nullable().optional(),
      totalLimit: z.number().int().min(0).max(1e6),
      maxPerPhone: z.number().int().min(1).max(100),
      registrationStart: z.string().max(40).nullable().optional(),
      registrationDeadline: z.string().max(40).nullable().optional(),
      smsRequired: z.boolean()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10DE\u10D0\u10E0\u10D0\u10DB\u10D4\u10E2\u10E0\u10D4\u10D1\u10D8", code: "VALIDATION" });
    const d = parsed.data;
    const { eventId } = req.params;
    if (d.registrationStart && d.registrationDeadline && new Date(d.registrationStart) > new Date(d.registrationDeadline)) {
      return res.status(400).json({ error: "\u10E0\u10D4\u10D2\u10D8\u10E1\u10E2\u10E0\u10D0\u10EA\u10D8\u10D8\u10E1 \u10D3\u10D0\u10E1\u10E0\u10E3\u10DA\u10D4\u10D1\u10D0 \u10D3\u10D0\u10EC\u10E7\u10D4\u10D1\u10D0\u10DB\u10D3\u10D4 \u10D5\u10D4\u10E0 \u10D8\u10E5\u10DC\u10D4\u10D1\u10D0", code: "VALIDATION" });
    }
    if (d.templateId) {
      const tpl = db.prepare("SELECT id FROM invitation_templates WHERE id = ? AND organization_id = ? AND (event_id = ? OR event_id IS NULL)").get(d.templateId, req.auth.organizationId, eventId);
      if (!tpl) return res.status(400).json({ error: "\u10D3\u10D8\u10D6\u10D0\u10D8\u10DC\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0", code: "TEMPLATE_NOT_FOUND" });
    }
    runInTransaction(db, () => {
      const ev = getEventInviteRow(db, eventId);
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
        organizationId: req.auth.organizationId,
        eventId,
        actorUserId: req.auth.id,
        action: "INVITE_SETTINGS_UPDATED",
        targetType: "event",
        targetId: eventId,
        before,
        after: d
      });
    });
    onChange(eventId);
    res.json(overview(eventId));
  });
  router.post("/events/:eventId/invites/status", requireAuth, canEdit, (req, res) => {
    const parsed = z.object({ status: z.enum(["active", "paused", "closed"]) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10E1\u10E2\u10D0\u10E2\u10E3\u10E1\u10D8" });
    const { eventId } = req.params;
    const ev = getEventInviteRow(db, eventId);
    db.prepare(`UPDATE events SET invite_status = ?, updated_at = datetime('now') WHERE id = ?`).run(parsed.data.status, eventId);
    writeAuditLog(db, {
      organizationId: req.auth.organizationId,
      eventId,
      actorUserId: req.auth.id,
      action: "INVITE_LINK_STATUS",
      targetType: "event",
      targetId: eventId,
      before: { status: ev.invite_status },
      after: { status: parsed.data.status }
    });
    res.json(overview(eventId));
  });
  router.post("/events/:eventId/invites/regenerate-link", requireAuth, canEdit, (req, res) => {
    const { eventId } = req.params;
    db.prepare(`UPDATE events SET invite_token = ?, updated_at = datetime('now') WHERE id = ?`).run(newInviteToken(), eventId);
    writeAuditLog(db, {
      organizationId: req.auth.organizationId,
      eventId,
      actorUserId: req.auth.id,
      action: "INVITE_LINK_REGENERATED",
      targetType: "event",
      targetId: eventId
    });
    res.json(overview(eventId));
  });
  router.get("/events/:eventId/invites/registrations", requireAuth, canView, (req, res) => {
    const { eventId } = req.params;
    const q = String(req.query.q || "").trim().toLowerCase();
    const status = String(req.query.status || "all");
    const from = String(req.query.from || "");
    const to = String(req.query.to || "");
    const rows = db.prepare(`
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
      `).all(eventId);
    const digits = q.replace(/\D/g, "");
    const filtered = rows.filter((r) => {
      if (q) {
        const name = `${r.first_name} ${r.last_name}`.toLowerCase();
        const phoneHit = digits.length >= 3 && String(r.phone_normalized).includes(digits);
        if (!name.includes(q) && !phoneHit) return false;
      }
      if (from && String(r.created_at).slice(0, 10) < from) return false;
      if (to && String(r.created_at).slice(0, 10) > to) return false;
      if (status === "active" && Number(r.active_count) === 0) return false;
      if (status === "used" && Number(r.used_count) === 0) return false;
      if (status === "revoked" && Number(r.revoked_count) === 0) return false;
      if (status === "blocked" && r.status !== "blocked") return false;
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
        createdAt: r.created_at
      }))
    });
  });
  router.get("/events/:eventId/invites/registrations/:regId", requireAuth, canView, (req, res) => {
    const { eventId, regId } = req.params;
    const ev = getEventInviteRow(db, eventId);
    const reg = db.prepare("SELECT * FROM invitation_registrations WHERE id = ? AND event_id = ?").get(regId, eventId);
    if (!reg) return res.status(404).json({ error: "\u10E9\u10D0\u10DC\u10D0\u10EC\u10D4\u10E0\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0" });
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
        createdAt: reg.created_at
      },
      passes: listRegistrationPasses(db, ev, regId, false),
      history: getRegistrationHistory(db, eventId, regId)
    });
  });
  const phoneBody = z.object({
    firstName: nameField,
    lastName: nameField,
    phone: z.string().trim().min(5).max(30)
  });
  router.post("/events/:eventId/invites/registrations", requireAuth, canIssue, (req, res) => {
    const parsed = phoneBody.extend({ quantity: z.number().int().min(1).max(500) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10E8\u10D4\u10D0\u10D5\u10E1\u10D4\u10D7 \u10E1\u10D0\u10EE\u10D4\u10DA\u10D8, \u10D2\u10D5\u10D0\u10E0\u10D8, \u10E2\u10D4\u10DA\u10D4\u10E4\u10DD\u10DC\u10D8 \u10D3\u10D0 \u10E0\u10D0\u10DD\u10D3\u10D4\u10DC\u10DD\u10D1\u10D0", code: "VALIDATION" });
    const phone = normalizePhone(parsed.data.phone);
    if (!phone) return res.status(400).json({ error: "\u10E2\u10D4\u10DA\u10D4\u10E4\u10DD\u10DC\u10D8\u10E1 \u10DC\u10DD\u10DB\u10D4\u10E0\u10D8 \u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8\u10D0", code: "INVALID_PHONE" });
    try {
      const result = adminCreateRegistration(db, req.params.eventId, actorOf(req), { ...parsed.data, phone });
      onChange(req.params.eventId);
      res.status(201).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });
  router.patch("/events/:eventId/invites/registrations/:regId", requireAuth, canIssue, (req, res) => {
    const parsed = phoneBody.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10E8\u10D4\u10D0\u10D5\u10E1\u10D4\u10D7 \u10E7\u10D5\u10D4\u10DA\u10D0 \u10D5\u10D4\u10DA\u10D8", code: "VALIDATION" });
    const phone = normalizePhone(parsed.data.phone);
    if (!phone) return res.status(400).json({ error: "\u10E2\u10D4\u10DA\u10D4\u10E4\u10DD\u10DC\u10D8\u10E1 \u10DC\u10DD\u10DB\u10D4\u10E0\u10D8 \u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8\u10D0", code: "INVALID_PHONE" });
    try {
      res.json(adminEditRegistration(db, req.params.eventId, req.params.regId, actorOf(req), { ...parsed.data, phone }));
    } catch (err) {
      sendError(res, err);
    }
  });
  router.post("/events/:eventId/invites/registrations/:regId/add", requireAuth, canIssue, (req, res) => {
    const parsed = z.object({ quantity: z.number().int().min(1).max(500) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10DB\u10D8\u10E3\u10D7\u10D8\u10D7\u10D4\u10D7 \u10E0\u10D0\u10DD\u10D3\u10D4\u10DC\u10DD\u10D1\u10D0" });
    try {
      const result = adminAddInvitations(db, req.params.eventId, req.params.regId, actorOf(req), parsed.data.quantity);
      onChange(req.params.eventId);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });
  router.post("/events/:eventId/invites/registrations/:regId/quantity", requireAuth, canRevoke, (req, res) => {
    const parsed = z.object({ total: z.number().int().min(0).max(1e3) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10DB\u10D8\u10E3\u10D7\u10D8\u10D7\u10D4\u10D7 \u10E0\u10D0\u10DD\u10D3\u10D4\u10DC\u10DD\u10D1\u10D0" });
    try {
      const result = adminSetQuantity(db, req.params.eventId, req.params.regId, actorOf(req), parsed.data.total);
      onChange(req.params.eventId);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });
  router.post("/events/:eventId/invites/registrations/:regId/revoke-all", requireAuth, canRevoke, (req, res) => {
    const reason = String(req.body?.reason || "").slice(0, 300);
    try {
      const result = adminRevokeAll(db, req.params.eventId, req.params.regId, actorOf(req), reason);
      onChange(req.params.eventId);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });
  router.post("/events/:eventId/invites/registrations/:regId/block", requireAuth, canRevoke, (req, res) => {
    const parsed = z.object({ blocked: z.boolean() }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10DB\u10DD\u10D7\u10EE\u10DD\u10D5\u10DC\u10D0" });
    try {
      res.json(adminSetBlocked(db, req.params.eventId, req.params.regId, actorOf(req), parsed.data.blocked));
    } catch (err) {
      sendError(res, err);
    }
  });
  router.post("/events/:eventId/invites/passes/:passId/revoke", requireAuth, canRevoke, (req, res) => {
    const reason = String(req.body?.reason || "").slice(0, 300);
    try {
      const result = adminRevokeInvitation(db, req.params.eventId, req.params.passId, actorOf(req), reason);
      onChange(req.params.eventId);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });
  router.post("/events/:eventId/invites/passes/:passId/reactivate", requireAuth, canIssue, (req, res) => {
    try {
      const result = adminReactivateInvitation(db, req.params.eventId, req.params.passId, actorOf(req));
      onChange(req.params.eventId);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });
}

// src/server/workspaceRoutes.ts
import { z as z2 } from "zod";

// src/server/services/analyticsService.ts
function getEventLiveStats(db, eventId) {
  const event = db.prepare("SELECT id, name, total_capacity, estimated_attendees, status, auto_admit_on_scan FROM events WHERE id = ?").get(eventId);
  if (!event) return null;
  const passAgg = db.prepare(`
      SELECT
        COUNT(CASE WHEN status = 'active' THEN 1 END) as active_passes,
        COUNT(CASE WHEN status = 'revoked' THEN 1 END) as revoked_passes,
        COALESCE(SUM(CASE WHEN status = 'active' THEN allowed_admissions ELSE 0 END), 0) as expected_attendees,
        COUNT(CASE WHEN status = 'active' AND used_admissions > 0 THEN 1 END) as unique_passes_used
      FROM passes
      WHERE event_id = ?
    `).get(eventId);
  const admAgg = db.prepare(`
      SELECT
        COALESCE(SUM(people_count), 0) as total_people_admitted,
        COALESCE(SUM(CASE WHEN method = 'qr' THEN people_count ELSE 0 END), 0) as qr_admissions,
        COALESCE(SUM(CASE WHEN method = 'manual' THEN people_count ELSE 0 END), 0) as manual_admissions
      FROM admission_transactions
      WHERE event_id = ?
    `).get(eventId);
  const totalExpected = Number(passAgg.expected_attendees || 0);
  const totalAdmitted = Math.max(0, Number(admAgg.total_people_admitted || 0));
  const categoryRows = db.prepare(`
      SELECT
        tc.id,
        tc.name,
        tc.color,
        tc.total_quantity,
        tc.price_gel,
        tc.max_admissions_per_pass,
        COUNT(CASE WHEN p.status = 'active' THEN 1 END) as issued_count,
        COUNT(CASE WHEN p.status = 'revoked' THEN 1 END) as revoked_count,
        COUNT(CASE WHEN p.status = 'active' AND p.used_admissions > 0 THEN 1 END) as unique_used_count,
        COALESCE(SUM(CASE WHEN p.status = 'active' THEN p.used_admissions ELSE 0 END), 0) as checked_in_people,
        COALESCE(SUM(CASE WHEN p.status = 'active' THEN p.allowed_admissions ELSE 0 END), 0) as expected_people
      FROM ticket_categories tc
      LEFT JOIN passes p ON p.category_id = tc.id
      WHERE tc.event_id = ?
      GROUP BY tc.id
      ORDER BY tc.total_quantity DESC
    `).all(eventId);
  const totalAllocated = categoryRows.reduce((s, r) => s + Number(r.total_quantity || 0), 0);
  const byGate = db.prepare(`
      SELECT
        COALESCE(eg.id, 'unassigned') as gate_id,
        COALESCE(eg.name, '\u10E1\u10E2\u10D0\u10DC\u10D3\u10D0\u10E0\u10E2\u10E3\u10DA\u10D8 \u10E8\u10D4\u10E1\u10D0\u10E1\u10D5\u10DA\u10D4\u10DA\u10D8') as gate_name,
        COALESCE(SUM(at.people_count), 0) as people_admitted,
        COUNT(CASE WHEN at.action_type = 'admit' AND at.status = 'committed' THEN 1 END) as scan_count
      FROM admission_transactions at
      LEFT JOIN entry_gates eg ON eg.id = at.gate_id
      WHERE at.event_id = ?
      GROUP BY gate_id, gate_name
      ORDER BY people_admitted DESC
    `).all(eventId);
  const byOperator = db.prepare(`
      SELECT
        COALESCE(u.id, 'system') as operator_id,
        COALESCE(u.full_name, 'System') as operator_name,
        COALESCE(SUM(at.people_count), 0) as people_admitted,
        COUNT(CASE WHEN at.action_type = 'admit' AND at.status = 'committed' THEN 1 END) as checkins_count
      FROM admission_transactions at
      LEFT JOIN users u ON u.id = at.operator_user_id
      WHERE at.event_id = ?
      GROUP BY operator_id, operator_name
      ORDER BY people_admitted DESC
    `).all(eventId);
  const byHour = db.prepare(`
      SELECT
        substr(created_at, 1, 13) || ':00' as hour_bucket,
        COALESCE(SUM(people_count), 0) as people_admitted
      FROM admission_transactions
      WHERE event_id = ?
      GROUP BY hour_bucket
      ORDER BY hour_bucket ASC
    `).all(eventId);
  const scanAttemptCounts = db.prepare(`
      SELECT
        COUNT(CASE WHEN result_code = 'INVALID' THEN 1 END) as invalid_attempts,
        COUNT(CASE WHEN result_code = 'REVOKED' THEN 1 END) as revoked_attempts,
        COUNT(CASE WHEN result_code IN ('ALREADY_USED', 'WRONG_ZONE', 'WRONG_GATE', 'WRONG_EVENT', 'EXPIRED') THEN 1 END) as denied_attempts
      FROM scan_attempts
      WHERE event_id = ?
    `).get(eventId);
  const zoneActivity = db.prepare(`
      SELECT
        az.id as zone_id,
        az.name as zone_name,
        az.capacity as zone_capacity,
        az.is_restricted,
        COUNT(CASE WHEN azl.direction = 'entry' AND azl.result = 'granted' THEN 1 END) as entries,
        COUNT(CASE WHEN azl.direction = 'exit' AND azl.result = 'granted' THEN 1 END) as exits,
        COUNT(CASE WHEN azl.result = 'denied' THEN 1 END) as denied
      FROM access_zones az
      LEFT JOIN access_zone_logs azl ON azl.zone_id = az.id
      WHERE az.event_id = ?
      GROUP BY az.id
      ORDER BY az.is_restricted ASC, az.name ASC
    `).all(eventId);
  return {
    eventId: String(event.id),
    eventName: String(event.name),
    status: String(event.status),
    autoAdmitOnScan: event.auto_admit_on_scan === 1,
    totalCapacity: Number(event.total_capacity || 0),
    totalAllocated,
    totalIssuedPasses: Number(passAgg.active_passes || 0),
    totalRevokedPasses: Number(passAgg.revoked_passes || 0),
    totalExpectedAttendees: totalExpected,
    uniquePassesUsed: Number(passAgg.unique_passes_used || 0),
    totalPeopleAdmitted: totalAdmitted,
    remainingAdmissionAllowances: Math.max(0, totalExpected - totalAdmitted),
    remainingCapacity: Math.max(0, Number(event.total_capacity || 0) - totalAdmitted),
    qrAdmissions: Math.max(0, Number(admAgg.qr_admissions || 0)),
    manualAdmissions: Math.max(0, Number(admAgg.manual_admissions || 0)),
    invalidScanAttempts: Number(scanAttemptCounts.invalid_attempts || 0),
    revokedPassAttempts: Number(scanAttemptCounts.revoked_attempts || 0),
    deniedEntries: Number(scanAttemptCounts.denied_attempts || 0),
    byCategory: categoryRows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      color: String(r.color),
      totalQuantity: Number(r.total_quantity),
      issuedCount: Number(r.issued_count),
      remainingCount: Math.max(0, Number(r.total_quantity) - Number(r.issued_count)),
      revokedCount: Number(r.revoked_count),
      uniqueUsedCount: Number(r.unique_used_count),
      checkedInPeople: Number(r.checked_in_people),
      expectedPeople: Number(r.expected_people),
      priceGel: Number(r.price_gel || 0)
    })),
    byGate,
    byOperator,
    byHour,
    zoneActivity: zoneActivity.map((z4) => ({
      zoneId: String(z4.zone_id),
      zoneName: String(z4.zone_name),
      capacity: Number(z4.zone_capacity),
      isRestricted: z4.is_restricted === 1,
      entries: Number(z4.entries),
      exits: Number(z4.exits),
      currentOccupancy: Math.max(0, Number(z4.entries) - Number(z4.exits)),
      denied: Number(z4.denied)
    }))
  };
}

// src/server/workspaceRoutes.ts
function registerWorkspaceRoutes(router, db, requireAuth, onChange) {
  function resolvePassEvent(code, organizationId) {
    const raw = code.trim();
    const byToken = db.prepare(`
        SELECT p.id as pass_id, p.event_id FROM qr_credentials qc
        JOIN passes p ON p.id = qc.pass_id
        JOIN events e ON e.id = p.event_id
        WHERE qc.token_hash = ? AND e.organization_id = ?
        LIMIT 1
      `).get(hashQrToken(raw), organizationId);
    if (byToken) return { eventId: byToken.event_id, passId: byToken.pass_id };
    const byNumber = db.prepare(`
        SELECT p.id as pass_id, p.event_id FROM passes p
        JOIN events e ON e.id = p.event_id
        WHERE p.ticket_number = ? AND e.organization_id = ?
        LIMIT 1
      `).get(raw.toUpperCase(), organizationId);
    return byNumber ? { eventId: byNumber.event_id, passId: byNumber.pass_id } : null;
  }
  function resolveEventIdForPass(passId, organizationId) {
    const row = db.prepare("SELECT p.event_id FROM passes p JOIN events e ON e.id = p.event_id WHERE p.id = ? AND e.organization_id = ?").get(passId, organizationId);
    return row?.event_id ?? null;
  }
  function scopedGateZone(eventId, gateId, zoneId) {
    const gate = gateId ? db.prepare("SELECT id FROM entry_gates WHERE id = ? AND event_id = ?").get(gateId, eventId) : void 0;
    const zone = zoneId ? db.prepare("SELECT id FROM access_zones WHERE id = ? AND event_id = ?").get(zoneId, eventId) : void 0;
    return { gateId: gate?.id ?? null, zoneId: zone?.id ?? null, zoneMismatch: Boolean(zoneId) && !zone };
  }
  function withEventPermission(req, res, eventId, permission, fn) {
    req.body = { ...req.body || {}, eventId };
    createRequireEventPermission(db, permission)(req, res, fn);
  }
  const eventMeta = (eventId) => db.prepare("SELECT id, name, venue_name, start_at FROM events WHERE id = ?").get(eventId);
  router.post("/checkin/verify", requireAuth, (req, res) => {
    const parsed = z2.object({
      code: z2.string().min(1).max(500),
      gateId: z2.string().nullable().optional(),
      zoneId: z2.string().nullable().optional(),
      isZoneCheckpoint: z2.boolean().optional(),
      hintEventId: z2.string().nullable().optional()
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D9\u10DD\u10D3\u10D8 \u10EA\u10D0\u10E0\u10D8\u10D4\u10DA\u10D8\u10D0" });
    const d = parsed.data;
    const found = resolvePassEvent(d.code, req.auth.organizationId);
    if (!found) {
      if (d.hintEventId) {
        const hint = db.prepare("SELECT id FROM events WHERE id = ? AND organization_id = ?").get(d.hintEventId, req.auth.organizationId);
        if (hint) {
          db.prepare(`
            INSERT INTO scan_attempts (id, event_id, operator_user_id, raw_token_prefix, result_code, message)
            VALUES (?, ?, ?, ?, 'INVALID', '\u10D0\u10E0\u10D0\u10D5\u10D0\u10DA\u10D8\u10D3\u10E3\u10E0\u10D8 QR \u10D9\u10DD\u10D3\u10D8')
          `).run(generateId("scn"), d.hintEventId, req.auth.id, d.code.trim().slice(0, 12));
        }
      }
      return res.json({ status: "INVALID", canAdmit: false, canReenter: false, messageKa: "\u10D0\u10E0\u10D0\u10D5\u10D0\u10DA\u10D8\u10D3\u10E3\u10E0\u10D8 QR \u10D9\u10DD\u10D3\u10D8", messageEn: "Invalid QR code" });
    }
    const permission = d.isZoneCheckpoint ? "checkin:zone_scan" : "checkin:scan";
    withEventPermission(req, res, found.eventId, permission, () => {
      const scoped = scopedGateZone(found.eventId, d.gateId, d.zoneId);
      if (d.isZoneCheckpoint && scoped.zoneMismatch) {
        return res.json({
          status: "WRONG_EVENT",
          canAdmit: false,
          canReenter: false,
          messageKa: "\u10D4\u10E1 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D8 \u10E1\u10EE\u10D5\u10D0 \u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D8\u10E1\u10D0\u10D0 \u2014 \u10D0\u10DB \u10D6\u10DD\u10DC\u10D0\u10E8\u10D8 \u10E8\u10D4\u10E1\u10D5\u10DA\u10D0 \u10D0\u10E0 \u10E8\u10D4\u10D8\u10EB\u10DA\u10D4\u10D1\u10D0",
          messageEn: "This pass belongs to another event \u2014 not valid in this zone",
          event: eventMeta(found.eventId)
        });
      }
      const result = verifyQrForEvent(db, {
        eventId: found.eventId,
        code: d.code,
        gateId: scoped.gateId,
        zoneId: scoped.zoneId,
        operatorUserId: req.auth.id,
        isZoneCheckpoint: d.isZoneCheckpoint
      });
      res.json({ ...result, event: eventMeta(found.eventId), gateId: scoped.gateId });
    });
  });
  router.post("/checkin/admit", requireAuth, (req, res) => {
    const parsed = z2.object({
      passId: z2.string().min(1),
      gateId: z2.string().nullable().optional(),
      zoneId: z2.string().nullable().optional(),
      method: z2.enum(["qr", "manual"]).default("qr"),
      peopleCount: z2.number().int().min(1).max(50).default(1),
      idempotencyKey: z2.string().min(4).max(120),
      isZoneCheckpoint: z2.boolean().optional(),
      isReentry: z2.boolean().optional(),
      zoneDirection: z2.enum(["entry", "exit"]).optional(),
      notes: z2.string().max(400).optional()
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10E8\u10D4\u10E1\u10D5\u10DA\u10D8\u10E1 \u10DB\u10DD\u10D7\u10EE\u10DD\u10D5\u10DC\u10D0" });
    const d = parsed.data;
    const eventId = resolveEventIdForPass(d.passId, req.auth.organizationId);
    if (!eventId) return res.status(404).json({ error: "\u10D1\u10D8\u10DA\u10D4\u10D7\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0", code: "PASS_NOT_FOUND" });
    withEventPermission(req, res, eventId, d.isZoneCheckpoint ? "checkin:zone_scan" : "checkin:scan", () => {
      const scoped = scopedGateZone(eventId, d.gateId, d.zoneId);
      try {
        const result = admitPassTransaction(db, {
          eventId,
          passId: d.passId,
          operatorUserId: req.auth.id,
          gateId: scoped.gateId,
          zoneId: scoped.zoneId,
          method: d.method,
          peopleCount: d.peopleCount,
          idempotencyKey: d.idempotencyKey,
          isZoneCheckpoint: d.isZoneCheckpoint,
          isReentry: d.isReentry,
          zoneDirection: d.zoneDirection,
          notes: d.notes
        });
        onChange(eventId);
        res.json({ ...result, eventId });
      } catch (err) {
        if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
        throw err;
      }
    });
  });
  router.get("/events/:eventId/summary", requireAuth, createRequireEventPermission(db, "event:view"), (req, res) => {
    const { eventId } = req.params;
    const stats = getEventLiveStats(db, eventId);
    const ev = getEventInviteRow(db, eventId);
    const guests = db.prepare(`
        SELECT COUNT(*) as total,
          COUNT(CASE WHEN EXISTS (
            SELECT 1 FROM passes p WHERE p.guest_id = g.id AND p.used_admissions > 0
          ) THEN 1 END) as checked_in,
          COUNT(CASE WHEN g.is_vip = 1 THEN 1 END) as vip
        FROM guests g
        WHERE g.event_id = ? AND NOT EXISTS (SELECT 1 FROM invitation_registrations r WHERE r.guest_id = g.id)
      `).get(eventId);
    const scans = db.prepare(`
        SELECT result_code, COUNT(*) as cnt FROM scan_attempts WHERE event_id = ? GROUP BY result_code
      `).all(eventId);
    const lastEntries = db.prepare(`
        SELECT at.created_at, at.people_count, at.method, g.full_name as guest_name, tc.name as category_name, p.ticket_number
        FROM admission_transactions at
        JOIN passes p ON p.id = at.pass_id
        JOIN ticket_categories tc ON tc.id = p.category_id
        LEFT JOIN guests g ON g.id = p.guest_id
        WHERE at.event_id = ? AND at.action_type = 'admit' AND at.status = 'committed'
        ORDER BY at.created_at DESC LIMIT 15
      `).all(eventId);
    res.json({
      stats,
      invites: { ...getInviteStats(db, ev), enabled: ev.invite_enabled === 1 },
      guests: { total: Number(guests.total || 0), checkedIn: Number(guests.checked_in || 0), vip: Number(guests.vip || 0) },
      deniedScans: Object.fromEntries(scans.map((s) => [s.result_code, Number(s.cnt)])),
      lastEntries
    });
  });
}

// src/server/services/passService.ts
function nextTicketNumber(prefix = "EF") {
  const rand = Math.floor(1e5 + Math.random() * 9e5);
  const ts = Date.now().toString(36).toUpperCase().slice(-4);
  return `${prefix}-${ts}${rand}`;
}
function issuePassBatchTransaction(db, params) {
  return runInTransaction(db, () => {
    const category = db.prepare("SELECT * FROM ticket_categories WHERE id = ? AND event_id = ?").get(params.categoryId, params.eventId);
    if (!category) {
      throw new CheckinError(404, "CATEGORY_NOT_FOUND", "\u10D1\u10D8\u10DA\u10D4\u10D7\u10D8\u10E1 \u10D9\u10D0\u10E2\u10D4\u10D2\u10DD\u10E0\u10D8\u10D0 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0");
    }
    if (category.is_active !== 1) {
      throw new CheckinError(400, "CATEGORY_INACTIVE", "\u10D4\u10E1 \u10D9\u10D0\u10E2\u10D4\u10D2\u10DD\u10E0\u10D8\u10D0 \u10D2\u10D0\u10DB\u10DD\u10E0\u10D7\u10E3\u10DA\u10D8\u10D0");
    }
    const activeRow = db.prepare(`SELECT COUNT(*) as cnt FROM passes WHERE category_id = ? AND status = 'active'`).get(params.categoryId);
    const activeIssued = Number(activeRow.cnt);
    const totalQty = Number(category.total_quantity);
    const check = validateInventoryAllocation(totalQty, activeIssued, params.quantity);
    if (!check.ok) {
      throw new CheckinError(
        409,
        check.errorCode || "INSUFFICIENT_INVENTORY",
        `\u10D8\u10DC\u10D5\u10D4\u10DC\u10E2\u10D0\u10E0\u10D8 \u10D0\u10E0\u10D0\u10E1\u10D0\u10D9\u10DB\u10D0\u10E0\u10D8\u10E1\u10D8\u10D0. \u10EE\u10D4\u10DA\u10DB\u10D8\u10E1\u10D0\u10EC\u10D5\u10D3\u10DD\u10DB\u10D8\u10D0: ${check.remaining}, \u10DB\u10DD\u10D7\u10EE\u10DD\u10D5\u10DC\u10D8\u10DA\u10D8\u10D0: ${params.quantity}`
      );
    }
    const effectiveTemplateId = params.templateId !== void 0 ? params.templateId : category.template_id ? String(category.template_id) : null;
    const allocId = generateId("alloc");
    db.prepare(`
      INSERT INTO ticket_inventory_allocations (
        id, event_id, category_id, batch_name, quantity, allocated_by, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      allocId,
      params.eventId,
      params.categoryId,
      params.batchName || `Batch ${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}`,
      params.quantity,
      params.actorUserId,
      params.notes ?? ""
    );
    const insertPass = db.prepare(`
      INSERT INTO passes (
        id, event_id, category_id, guest_id, guest_list_id, ticket_number,
        pass_type, status, allowed_admissions, used_admissions, allow_reentry,
        template_id, issued_by, notes
      ) VALUES (?, ?, ?, ?, NULL, ?, ?, 'active', ?, 0, ?, ?, ?, ?)
    `);
    const insertQr = db.prepare(`
      INSERT INTO qr_credentials (id, pass_id, event_id, token_hash, token_ciphertext, token_prefix, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `);
    const createdPasses = [];
    for (let i = 0; i < params.quantity; i++) {
      const passId = generateId("pass");
      const guestId = params.guestIds && params.guestIds[i] ? params.guestIds[i] : null;
      const ticketNumber = nextTicketNumber("EF");
      insertPass.run(
        passId,
        params.eventId,
        params.categoryId,
        guestId,
        ticketNumber,
        params.passType,
        params.allowedAdmissionsPerPass,
        category.allow_reentry === 1 ? 1 : 0,
        effectiveTemplateId,
        params.actorUserId,
        params.notes ?? ""
      );
      const qr = createQrCredentialPayload(params.eventId, passId);
      insertQr.run(generateId("qr"), passId, params.eventId, qr.tokenHash, qr.tokenCiphertext, qr.tokenPrefix);
      createdPasses.push({ id: passId, ticketNumber, guestId });
    }
    db.prepare(`
      UPDATE ticket_categories
      SET issued_quantity = (SELECT COUNT(*) FROM passes WHERE category_id = ? AND status = 'active')
      WHERE id = ?
    `).run(params.categoryId, params.categoryId);
    writeAuditLog(db, {
      organizationId: params.organizationId,
      eventId: params.eventId,
      actorUserId: params.actorUserId,
      action: "PASS_BATCH_ISSUED",
      targetType: "ticket_category",
      targetId: params.categoryId,
      after: {
        allocationId: allocId,
        quantity: params.quantity,
        passType: params.passType
      }
    });
    return {
      allocationId: allocId,
      issuedCount: createdPasses.length,
      passes: createdPasses
    };
  });
}
function revokePassTransaction(db, params) {
  return runInTransaction(db, () => {
    const pass = db.prepare("SELECT * FROM passes WHERE id = ? AND event_id = ?").get(params.passId, params.eventId);
    if (!pass) {
      throw new CheckinError(404, "PASS_NOT_FOUND", "\u10D1\u10D8\u10DA\u10D4\u10D7\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0");
    }
    db.prepare(`
      UPDATE passes
      SET status = 'revoked', revoked_at = datetime('now'), revoked_reason = ?, revoked_by = ?
      WHERE id = ?
    `).run(params.reason || "\u10D2\u10D0\u10E3\u10E5\u10DB\u10D4\u10D1\u10E3\u10DA\u10D8\u10D0 \u10D0\u10D3\u10DB\u10D8\u10DC\u10D8\u10E1\u10E2\u10E0\u10D0\u10E2\u10DD\u10E0\u10D8\u10E1 \u10DB\u10D8\u10D4\u10E0", params.actorUserId, params.passId);
    db.prepare("UPDATE qr_credentials SET is_active = 0 WHERE pass_id = ?").run(params.passId);
    db.prepare(`
      UPDATE ticket_categories
      SET issued_quantity = (SELECT COUNT(*) FROM passes WHERE category_id = ? AND status = 'active')
      WHERE id = ?
    `).run(String(pass.category_id), String(pass.category_id));
    writeAuditLog(db, {
      organizationId: params.organizationId,
      eventId: params.eventId,
      actorUserId: params.actorUserId,
      action: "PASS_REVOKED",
      targetType: "pass",
      targetId: params.passId,
      before: { status: pass.status },
      after: { status: "revoked", reason: params.reason }
    });
    return { ok: true };
  });
}
function reissuePassQrTransaction(db, params) {
  return runInTransaction(db, () => {
    const pass = db.prepare("SELECT * FROM passes WHERE id = ? AND event_id = ?").get(params.passId, params.eventId);
    if (!pass) {
      throw new CheckinError(404, "PASS_NOT_FOUND", "\u10D1\u10D8\u10DA\u10D4\u10D7\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0");
    }
    db.prepare(`
      UPDATE passes
      SET status = 'active', revoked_at = NULL, revoked_reason = NULL
      WHERE id = ?
    `).run(params.passId);
    db.prepare(`UPDATE qr_credentials SET is_active = 0, rotated_at = datetime('now') WHERE pass_id = ?`).run(params.passId);
    const qr = createQrCredentialPayload(params.eventId, params.passId);
    db.prepare(`
      INSERT INTO qr_credentials (id, pass_id, event_id, token_hash, token_ciphertext, token_prefix, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `).run(generateId("qr"), params.passId, params.eventId, qr.tokenHash, qr.tokenCiphertext, qr.tokenPrefix);
    db.prepare(`
      UPDATE ticket_categories
      SET issued_quantity = (SELECT COUNT(*) FROM passes WHERE category_id = ? AND status = 'active')
      WHERE id = ?
    `).run(String(pass.category_id), String(pass.category_id));
    writeAuditLog(db, {
      organizationId: params.organizationId,
      eventId: params.eventId,
      actorUserId: params.actorUserId,
      action: "PASS_QR_REISSUED",
      targetType: "pass",
      targetId: params.passId,
      after: { tokenPrefix: qr.tokenPrefix }
    });
    return { ok: true, ticketNumber: String(pass.ticket_number) };
  });
}
function getAuthorizedPassQrToken(db, passId, eventId) {
  const row = db.prepare(`
      SELECT token_ciphertext
      FROM qr_credentials
      WHERE pass_id = ? AND event_id = ? AND is_active = 1
      ORDER BY created_at DESC
      LIMIT 1
    `).get(passId, eventId);
  if (!row) return null;
  return decryptQrToken(row.token_ciphertext);
}

// src/server/services/eventBootstrapService.ts
function buildRefinedDesignPresets(params) {
  const dateShort = params.startAt ? new Date(params.startAt).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric"
  }) : "2027";
  const dateVenue = `${dateShort} \xB7 ${params.venueName || "Main Arena"}`;
  return [
    {
      key: "obsidian_gold",
      name: params.hasVip ? "Obsidian Gold VIP" : "Obsidian Gold Edition",
      orientation: "portrait",
      width: 900,
      height: 1200,
      backgroundUrl: "/src/assets/images/design_obsidian_gold_1794513993310.jpg",
      backgroundColor: "#0D111A",
      elements: [
        { elementType: "text", placeholderKey: "", textContent: "OFFICIAL PASS", x: 180, y: 204, width: 540, height: 28, fontFamily: "Plus Jakarta Sans", fontSize: 15, fontWeight: "700", color: "#D4AF37", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{event_name}}", textContent: params.eventName, x: 150, y: 244, width: 600, height: 62, fontFamily: "Plus Jakarta Sans", fontSize: 34, fontWeight: "800", color: "#F5D08A", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{ticket_type}}", textContent: params.hasVip ? "VIP Invitation" : "Official Pass", x: 180, y: 314, width: 540, height: 38, fontFamily: "Plus Jakarta Sans", fontSize: 21, fontWeight: "600", color: "#E2E8F0", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{guest_name}}", textContent: "\u10E1\u10E2\u10E3\u10DB\u10D0\u10E0\u10D8", x: 140, y: 396, width: 620, height: 64, fontFamily: "Noto Sans Georgian", fontSize: 38, fontWeight: "700", color: "#FFFFFF", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{event_date}}", textContent: dateVenue, x: 150, y: 472, width: 600, height: 36, fontFamily: "Plus Jakarta Sans", fontSize: 19, fontWeight: "500", color: "#CBD5E1", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{admission_count}}", textContent: "\u10D3\u10D0\u10E8\u10D5\u10D4\u10D1\u10D0: 1 \u10DE\u10D4\u10E0\u10E1\u10DD\u10DC\u10D0", x: 200, y: 520, width: 500, height: 34, fontFamily: "Noto Sans Georgian", fontSize: 19, fontWeight: "600", color: "#FCD34D", align: "center" },
        { elementType: "qr", placeholderKey: "{{qr_code}}", textContent: "", x: 315, y: 608, width: 270, height: 270, fontFamily: "Plus Jakarta Sans", fontSize: 16, fontWeight: "400", color: "#000000", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{ticket_number}}", textContent: "EF-0001", x: 250, y: 916, width: 400, height: 36, fontFamily: "JetBrains Mono", fontSize: 19, fontWeight: "600", color: "#D4AF37", align: "center" }
      ]
    },
    {
      key: "aurora_ticket",
      name: "Aurora Festival Ticket",
      orientation: "landscape",
      width: 1280,
      height: 640,
      backgroundUrl: "/src/assets/images/design_festival_sunset_1794513994117.jpg",
      backgroundColor: "#0B0F1F",
      elements: [
        { elementType: "placeholder", placeholderKey: "{{ticket_type}}", textContent: "General Admission", x: 80, y: 76, width: 720, height: 40, fontFamily: "Plus Jakarta Sans", fontSize: 20, fontWeight: "700", color: "#38BDF8", align: "left" },
        { elementType: "placeholder", placeholderKey: "{{event_name}}", textContent: params.eventName, x: 80, y: 132, width: 740, height: 76, fontFamily: "Plus Jakarta Sans", fontSize: 44, fontWeight: "800", color: "#FFFFFF", align: "left" },
        { elementType: "placeholder", placeholderKey: "{{guest_name}}", textContent: "\u10E1\u10E2\u10E3\u10DB\u10D0\u10E0\u10D8", x: 80, y: 268, width: 740, height: 66, fontFamily: "Noto Sans Georgian", fontSize: 38, fontWeight: "700", color: "#FDE68A", align: "left" },
        { elementType: "placeholder", placeholderKey: "{{event_date}}", textContent: dateVenue, x: 80, y: 368, width: 740, height: 42, fontFamily: "Plus Jakarta Sans", fontSize: 22, fontWeight: "500", color: "#E2E8F0", align: "left" },
        { elementType: "placeholder", placeholderKey: "{{admission_count}}", textContent: "\u10D3\u10D0\u10E8\u10D5\u10D4\u10D1\u10D0: 1 \u10DE\u10D4\u10E0\u10E1\u10DD\u10DC\u10D0", x: 80, y: 446, width: 480, height: 40, fontFamily: "Noto Sans Georgian", fontSize: 20, fontWeight: "600", color: "#A5B4FC", align: "left" },
        { elementType: "qr", placeholderKey: "{{qr_code}}", textContent: "", x: 940, y: 118, width: 280, height: 280, fontFamily: "Plus Jakarta Sans", fontSize: 16, fontWeight: "400", color: "#000000", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{ticket_number}}", textContent: "EF-0001", x: 920, y: 440, width: 320, height: 40, fontFamily: "JetBrains Mono", fontSize: 21, fontWeight: "700", color: "#FFFFFF", align: "center" },
        { elementType: "text", placeholderKey: "", textContent: "ADMIT \xB7 SCAN AT GATE", x: 920, y: 500, width: 320, height: 30, fontFamily: "Plus Jakarta Sans", fontSize: 13, fontWeight: "600", color: "#94A3B8", align: "center" }
      ]
    },
    {
      key: "emerald_atelier",
      name: params.hasVip ? "Emerald Atelier VIP" : "Emerald Atelier Edition",
      orientation: "portrait",
      width: 900,
      height: 1200,
      backgroundUrl: "/src/assets/images/design_emerald_atelier_1794513994510.jpg",
      backgroundColor: "#071F1A",
      elements: [
        { elementType: "placeholder", placeholderKey: "{{event_name}}", textContent: params.eventName, x: 150, y: 244, width: 600, height: 62, fontFamily: "Plus Jakarta Sans", fontSize: 34, fontWeight: "800", color: "#F3D1B0", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{ticket_type}}", textContent: params.hasVip ? "VIP Lounge" : "Invitation", x: 180, y: 314, width: 540, height: 38, fontFamily: "Plus Jakarta Sans", fontSize: 21, fontWeight: "600", color: "#A7F3D0", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{guest_name}}", textContent: "\u10E1\u10E2\u10E3\u10DB\u10D0\u10E0\u10D8", x: 140, y: 396, width: 620, height: 64, fontFamily: "Noto Sans Georgian", fontSize: 38, fontWeight: "700", color: "#FFFFFF", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{event_date}}", textContent: dateVenue, x: 150, y: 472, width: 600, height: 36, fontFamily: "Plus Jakarta Sans", fontSize: 19, fontWeight: "500", color: "#CBD5E1", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{admission_count}}", textContent: "\u10D3\u10D0\u10E8\u10D5\u10D4\u10D1\u10D0: 1 \u10DE\u10D4\u10E0\u10E1\u10DD\u10DC\u10D0", x: 200, y: 520, width: 500, height: 34, fontFamily: "Noto Sans Georgian", fontSize: 19, fontWeight: "600", color: "#F3D1B0", align: "center" },
        { elementType: "qr", placeholderKey: "{{qr_code}}", textContent: "", x: 315, y: 608, width: 270, height: 270, fontFamily: "Plus Jakarta Sans", fontSize: 16, fontWeight: "400", color: "#000000", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{ticket_number}}", textContent: "EF-0001", x: 250, y: 916, width: 400, height: 36, fontFamily: "JetBrains Mono", fontSize: 19, fontWeight: "600", color: "#F3D1B0", align: "center" }
      ]
    },
    {
      key: "botanical_ivory",
      name: "Alabaster Botanical Editorial",
      orientation: "portrait",
      width: 900,
      height: 1200,
      backgroundUrl: "/src/assets/images/design_ivory_botanical_1794513994015.jpg",
      backgroundColor: "#FAF7F2",
      elements: [
        { elementType: "text", placeholderKey: "", textContent: "\u10DB\u10DD\u10E1\u10D0\u10EC\u10D5\u10D4\u10D5\u10D8 \xB7 INVITATION", x: 180, y: 196, width: 540, height: 30, fontFamily: "Noto Sans Georgian", fontSize: 15, fontWeight: "700", color: "#8C6D3F", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{event_name}}", textContent: params.eventName, x: 150, y: 238, width: 600, height: 62, fontFamily: "Plus Jakarta Sans", fontSize: 34, fontWeight: "800", color: "#1B3B2B", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{ticket_type}}", textContent: "Regular Invitation", x: 180, y: 308, width: 540, height: 36, fontFamily: "Plus Jakarta Sans", fontSize: 20, fontWeight: "600", color: "#475569", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{guest_name}}", textContent: "\u10E1\u10E2\u10E3\u10DB\u10D0\u10E0\u10D8", x: 140, y: 392, width: 620, height: 64, fontFamily: "Noto Sans Georgian", fontSize: 38, fontWeight: "700", color: "#0F172A", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{event_date}}", textContent: dateVenue, x: 150, y: 468, width: 600, height: 36, fontFamily: "Plus Jakarta Sans", fontSize: 19, fontWeight: "500", color: "#475569", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{admission_count}}", textContent: "\u10D3\u10D0\u10E8\u10D5\u10D4\u10D1\u10D0: 1 \u10DE\u10D4\u10E0\u10E1\u10DD\u10DC\u10D0", x: 200, y: 518, width: 500, height: 34, fontFamily: "Noto Sans Georgian", fontSize: 18, fontWeight: "600", color: "#1B3B2B", align: "center" },
        { elementType: "qr", placeholderKey: "{{qr_code}}", textContent: "", x: 320, y: 596, width: 260, height: 260, fontFamily: "Plus Jakarta Sans", fontSize: 16, fontWeight: "400", color: "#000000", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{ticket_number}}", textContent: "EF-0001", x: 250, y: 890, width: 400, height: 34, fontFamily: "JetBrains Mono", fontSize: 18, fontWeight: "600", color: "#64748B", align: "center" }
      ]
    },
    {
      key: "tbilisi_ticket",
      name: "Tbilisi Architectural Ticket",
      orientation: "landscape",
      width: 1280,
      height: 640,
      backgroundUrl: "",
      backgroundColor: "#FAF8F5",
      elements: [
        { elementType: "text", placeholderKey: "", textContent: "EVENTFLOW \xB7 OFFICIAL ENTRY PASS", x: 86, y: 74, width: 700, height: 32, fontFamily: "Plus Jakarta Sans", fontSize: 15, fontWeight: "700", color: "#4F46E5", align: "left" },
        { elementType: "placeholder", placeholderKey: "{{event_name}}", textContent: params.eventName, x: 86, y: 124, width: 730, height: 76, fontFamily: "Plus Jakarta Sans", fontSize: 42, fontWeight: "800", color: "#0F172A", align: "left" },
        { elementType: "placeholder", placeholderKey: "{{ticket_type}}", textContent: "General Admission", x: 86, y: 214, width: 640, height: 40, fontFamily: "Plus Jakarta Sans", fontSize: 22, fontWeight: "700", color: "#4F46E5", align: "left" },
        { elementType: "placeholder", placeholderKey: "{{guest_name}}", textContent: "\u10E1\u10E2\u10E3\u10DB\u10D0\u10E0\u10D8", x: 86, y: 298, width: 730, height: 64, fontFamily: "Noto Sans Georgian", fontSize: 36, fontWeight: "700", color: "#0F172A", align: "left" },
        { elementType: "placeholder", placeholderKey: "{{event_date}}", textContent: dateVenue, x: 86, y: 396, width: 730, height: 40, fontFamily: "Plus Jakarta Sans", fontSize: 20, fontWeight: "500", color: "#475569", align: "left" },
        { elementType: "placeholder", placeholderKey: "{{admission_count}}", textContent: "\u10D3\u10D0\u10E8\u10D5\u10D4\u10D1\u10D0: 1 \u10DE\u10D4\u10E0\u10E1\u10DD\u10DC\u10D0", x: 86, y: 462, width: 460, height: 38, fontFamily: "Noto Sans Georgian", fontSize: 19, fontWeight: "600", color: "#0F172A", align: "left" },
        { elementType: "qr", placeholderKey: "{{qr_code}}", textContent: "", x: 940, y: 118, width: 280, height: 280, fontFamily: "Plus Jakarta Sans", fontSize: 16, fontWeight: "400", color: "#000000", align: "center" },
        { elementType: "placeholder", placeholderKey: "{{ticket_number}}", textContent: "EF-0001", x: 920, y: 440, width: 320, height: 38, fontFamily: "JetBrains Mono", fontSize: 20, fontWeight: "700", color: "#0F172A", align: "center" },
        { elementType: "text", placeholderKey: "", textContent: "VALID FOR ENTRY", x: 920, y: 498, width: 320, height: 28, fontFamily: "Plus Jakarta Sans", fontSize: 13, fontWeight: "600", color: "#64748B", align: "center" }
      ]
    }
  ];
}
function insertPresetTemplatesForEvent(db, params) {
  const presets = buildRefinedDesignPresets(params);
  const existingNames = new Set(
    db.prepare("SELECT name FROM invitation_templates WHERE event_id = ?").all(params.eventId).map((r) => r.name)
  );
  const insertTpl = db.prepare(`
    INSERT INTO invitation_templates (
      id, organization_id, event_id, name, orientation, width, height, background_url, background_color, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertEl = db.prepare(`
    INSERT INTO template_elements (
      id, template_id, element_type, placeholder_key, text_content,
      x, y, width, height, font_family, font_size, font_weight, color, align, z_index
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const byKey = {};
  for (const preset of presets) {
    if (existingNames.has(preset.name)) continue;
    const tplId = generateId("tpl");
    insertTpl.run(
      tplId,
      params.organizationId,
      params.eventId,
      preset.name,
      preset.orientation,
      preset.width,
      preset.height,
      preset.backgroundUrl,
      preset.backgroundColor,
      params.createdBy
    );
    preset.elements.forEach((el, idx) => {
      insertEl.run(
        generateId("el"),
        tplId,
        el.elementType,
        el.placeholderKey,
        el.textContent,
        el.x,
        el.y,
        el.width,
        el.height,
        el.fontFamily,
        el.fontSize,
        el.fontWeight,
        el.color,
        el.align,
        idx + 1
      );
    });
    byKey[preset.key] = tplId;
  }
  return byKey;
}
function bootstrapEventResources(db, params) {
  const zGen = generateId("zone");
  db.prepare(
    `INSERT INTO access_zones (id, event_id, name, code, description, capacity, is_restricted) VALUES (?, ?, 'Main Arena (General)', 'GENERAL', '\u10DB\u10D7\u10D0\u10D5\u10D0\u10E0\u10D8 \u10D6\u10DD\u10DC\u10D0', ?, 0)`
  ).run(zGen, params.eventId, params.totalCapacity);
  const gMain = generateId("gate");
  db.prepare(
    `INSERT INTO entry_gates (id, event_id, name, code, gate_type, zone_id) VALUES (?, ?, 'Gate A \u2014 \u10DB\u10D7\u10D0\u10D5\u10D0\u10E0\u10D8 \u10E8\u10D4\u10E1\u10D0\u10E1\u10D5\u10DA\u10D4\u10DA\u10D8', 'GATE-A', 'main', ?)`
  ).run(gMain, params.eventId, zGen);
  let zVip = null;
  let zBs = null;
  let gVip = null;
  if (params.hasVip) {
    zVip = generateId("zone");
    zBs = generateId("zone");
    const vipCap = Math.max(20, Math.round(params.totalCapacity * 0.2));
    db.prepare(
      `INSERT INTO access_zones (id, event_id, name, code, description, capacity, is_restricted) VALUES (?, ?, 'VIP Lounge', 'VIP', 'VIP \u10E2\u10D4\u10E0\u10D0\u10E1\u10D0 \u10D3\u10D0 \u10DA\u10D0\u10E3\u10DC\u10EF\u10D8', ?, 1)`
    ).run(zVip, params.eventId, vipCap);
    db.prepare(
      `INSERT INTO access_zones (id, event_id, name, code, description, capacity, is_restricted) VALUES (?, ?, 'Backstage', 'BACKSTAGE', '\u10D0\u10E0\u10E2\u10D8\u10E1\u10E2\u10D4\u10D1\u10D8\u10E1\u10D0 \u10D3\u10D0 \u10D2\u10E3\u10DC\u10D3\u10D8\u10E1 \u10D6\u10DD\u10DC\u10D0', ?, 1)`
    ).run(zBs, params.eventId, Math.max(15, Math.round(params.totalCapacity * 0.05)));
    gVip = generateId("gate");
    db.prepare(
      `INSERT INTO entry_gates (id, event_id, name, code, gate_type, zone_id) VALUES (?, ?, 'VIP Entrance', 'GATE-VIP', 'vip', ?)`
    ).run(gVip, params.eventId, zVip);
  }
  const tplIds = insertPresetTemplatesForEvent(db, {
    organizationId: params.organizationId,
    eventId: params.eventId,
    eventName: params.eventName,
    venueName: params.venueName,
    startAt: params.startAt,
    hasVip: params.hasVip,
    createdBy: params.createdBy
  });
  const ticketTplId = tplIds.aurora_ticket || tplIds.tbilisi_ticket || null;
  const editorialTplId = tplIds.botanical_ivory || tplIds.tbilisi_ticket || null;
  const vipTplId = tplIds.obsidian_gold || tplIds.emerald_atelier || null;
  const cap = Math.max(10, params.totalCapacity);
  const requestedVipQty = params.hasVip ? Math.min(cap, Math.max(1, params.vipQuantity ?? Math.max(10, Math.round(cap * 0.15)))) : 0;
  const requestedGenQty = Math.min(
    Math.max(1, cap - requestedVipQty),
    Math.max(1, params.generalQuantity ?? Math.max(1, Math.round((cap - requestedVipQty) * 0.75)))
  );
  const regularQty = Math.max(1, Math.round((cap - requestedVipQty) * 0.2));
  const catGeneral = generateId("cat");
  const catRegular = generateId("cat");
  const insertCat = db.prepare(`
    INSERT INTO ticket_categories (
      id, event_id, name, color, description, total_quantity, issued_quantity,
      price_gel, max_admissions_per_pass, allow_reentry, allowed_gate_ids_json,
      allowed_zone_ids_json, template_id, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 1)
  `);
  insertCat.run(
    catGeneral,
    params.eventId,
    "General Admission",
    "#2563EB",
    "\u10E1\u10E2\u10D0\u10DC\u10D3\u10D0\u10E0\u10E2\u10E3\u10DA\u10D8 \u10E8\u10D4\u10E1\u10D5\u10DA\u10D8\u10E1 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D8",
    requestedGenQty,
    params.generalPriceGel ?? 60,
    1,
    0,
    JSON.stringify([gMain]),
    JSON.stringify([zGen]),
    ticketTplId
  );
  insertCat.run(
    catRegular,
    params.eventId,
    "Regular Invitation",
    "#0D9488",
    "\u10E1\u10E2\u10D0\u10DC\u10D3\u10D0\u10E0\u10E2\u10E3\u10DA\u10D8 \u10DB\u10DD\u10E1\u10D0\u10EC\u10D5\u10D4\u10D5\u10D8 \u10E1\u10E2\u10E3\u10DB\u10E0\u10D4\u10D1\u10D8\u10E1\u10D7\u10D5\u10D8\u10E1",
    regularQty,
    0,
    1,
    0,
    JSON.stringify([gMain]),
    JSON.stringify([zGen]),
    editorialTplId
  );
  let catVip = null;
  if (params.hasVip && zVip && gVip) {
    catVip = generateId("cat");
    insertCat.run(
      catVip,
      params.eventId,
      "VIP Invitation",
      "#D97706",
      "VIP \u10D6\u10DD\u10DC\u10D8\u10E1\u10D0 \u10D3\u10D0 \u10DE\u10E0\u10D8\u10DD\u10E0\u10D8\u10E2\u10D4\u10E2\u10E3\u10DA\u10D8 \u10E8\u10D4\u10E1\u10D5\u10DA\u10D8\u10E1 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D8",
      requestedVipQty,
      params.vipPriceGel ?? 180,
      2,
      1,
      JSON.stringify([gMain, gVip]),
      JSON.stringify([zGen, zVip]),
      vipTplId
    );
  }
  db.prepare(
    `INSERT INTO guest_lists (id, event_id, name, description, default_category_id) VALUES (?, ?, 'Main Guest List', '\u10D0\u10DB \u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D8\u10E1 \u10EB\u10D8\u10E0\u10D8\u10D7\u10D0\u10D3\u10D8 \u10E1\u10D8\u10D0', ?)`
  ).run(generateId("gl"), params.eventId, catRegular);
  if (params.hasVip && catVip) {
    db.prepare(
      `INSERT INTO guest_lists (id, event_id, name, description, default_category_id) VALUES (?, ?, 'VIP Guest List', '\u10D0\u10DB \u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D8\u10E1 VIP \u10E1\u10E2\u10E3\u10DB\u10E0\u10D4\u10D1\u10D8\u10E1 \u10E1\u10D8\u10D0', ?)`
    ).run(generateId("gl"), params.eventId, catVip);
  }
}
function ensureVipResourcesForEvent(db, eventId, userId) {
  const existingVipZone = db.prepare(`SELECT id FROM access_zones WHERE event_id = ? AND (code = 'VIP' OR is_restricted = 1) LIMIT 1`).get(eventId);
  let vipZoneId = existingVipZone?.id;
  if (!vipZoneId) {
    vipZoneId = generateId("zone");
    db.prepare(
      `INSERT INTO access_zones (id, event_id, name, code, description, capacity, is_restricted) VALUES (?, ?, 'VIP Lounge', 'VIP', 'VIP \u10E2\u10D4\u10E0\u10D0\u10E1\u10D0 \u10D3\u10D0 \u10DA\u10D0\u10E3\u10DC\u10EF\u10D8', 150, 1)`
    ).run(vipZoneId, eventId);
  }
  const existingVipGate = db.prepare(`SELECT id FROM entry_gates WHERE event_id = ? AND gate_type = 'vip' LIMIT 1`).get(eventId);
  let vipGateId = existingVipGate?.id;
  if (!vipGateId) {
    vipGateId = generateId("gate");
    db.prepare(
      `INSERT INTO entry_gates (id, event_id, name, code, gate_type, zone_id) VALUES (?, ?, 'VIP Entrance', 'GATE-VIP', 'vip', ?)`
    ).run(vipGateId, eventId, vipZoneId);
  }
  const mainZone = db.prepare(`SELECT id FROM access_zones WHERE event_id = ? AND is_restricted = 0 LIMIT 1`).get(eventId);
  const mainGate = db.prepare(`SELECT id FROM entry_gates WHERE event_id = ? AND gate_type = 'main' LIMIT 1`).get(eventId);
  const existingVipCat = db.prepare(`SELECT id FROM ticket_categories WHERE event_id = ? AND LOWER(name) LIKE '%vip%' LIMIT 1`).get(eventId);
  let vipCatId = existingVipCat?.id;
  if (!vipCatId) {
    const ev = db.prepare("SELECT total_capacity FROM events WHERE id = ?").get(eventId);
    const vipTpl = db.prepare(`SELECT id FROM invitation_templates WHERE event_id = ? ORDER BY created_at DESC LIMIT 1`).get(eventId);
    vipCatId = generateId("cat");
    const zoneIds = [mainZone?.id, vipZoneId].filter(Boolean);
    const gateIds = [mainGate?.id, vipGateId].filter(Boolean);
    db.prepare(`
      INSERT INTO ticket_categories (
        id, event_id, name, color, description, total_quantity, issued_quantity,
        price_gel, max_admissions_per_pass, allow_reentry, allowed_gate_ids_json,
        allowed_zone_ids_json, template_id, is_active
      ) VALUES (?, ?, 'VIP Invitation', '#D97706', 'VIP \u10D6\u10DD\u10DC\u10D8\u10E1 \u10D3\u10D0 \u10DE\u10E0\u10D8\u10DD\u10E0\u10D8\u10E2\u10D4\u10E2\u10E3\u10DA\u10D8 \u10E8\u10D4\u10E1\u10D5\u10DA\u10D8\u10E1 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D8', ?, 0, 180, 2, 1, ?, ?, ?, 1)
    `).run(
      vipCatId,
      eventId,
      Math.max(20, Math.round((ev?.total_capacity || 500) * 0.15)),
      JSON.stringify(gateIds),
      JSON.stringify(zoneIds),
      vipTpl?.id ?? null
    );
  }
  const existingVipList = db.prepare(`SELECT id FROM guest_lists WHERE event_id = ? AND LOWER(name) LIKE '%vip%' LIMIT 1`).get(eventId);
  if (!existingVipList) {
    db.prepare(
      `INSERT INTO guest_lists (id, event_id, name, description, default_category_id) VALUES (?, ?, 'VIP Guest List', 'VIP \u10E1\u10E2\u10E3\u10DB\u10E0\u10D4\u10D1\u10D8\u10E1 \u10E1\u10D8\u10D0', ?)`
    ).run(generateId("gl"), eventId, vipCatId);
  }
  const eventRow = db.prepare("SELECT organization_id, name, venue_name, start_at FROM events WHERE id = ?").get(eventId);
  if (eventRow) {
    insertPresetTemplatesForEvent(db, {
      organizationId: eventRow.organization_id,
      eventId,
      eventName: eventRow.name,
      venueName: eventRow.venue_name,
      startAt: eventRow.start_at,
      hasVip: true,
      createdBy: userId
    });
  }
}

// src/server/routes.ts
var loginAttempts = /* @__PURE__ */ new Map();
function checkRateLimit(key, maxRequests = 25, windowMs = 6e4) {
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
var eventStreams = /* @__PURE__ */ new Map();
function broadcastEventUpdate(db, eventId) {
  const clients = eventStreams.get(eventId);
  if (!clients || clients.size === 0) return;
  const stats = getEventLiveStats(db, eventId);
  const payload = `data: ${JSON.stringify({ type: "stats", stats, timestamp: Date.now() })}

`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}
function createApiRouter(db) {
  const router = express.Router();
  const requireAuth = createRequireAuth(db);
  router.get("/health", (_req, res) => {
    res.json({ status: "ok", timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  });
  router.get("/ai/status", requireAuth, (_req, res) => {
    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    res.json({
      configured: Boolean(apiKey),
      provider: "Google AI Studio",
      model: process.env.GEMINI_MODEL || "gemini-flash-latest"
    });
  });
  router.post("/ai/event-draft", requireAuth, async (req, res) => {
    const auth = req.auth;
    const canUseEventAi = hasPermission(auth.orgRoleCode, "event:create", auth.customGrants, auth.customRevokes) || hasPermission(auth.orgRoleCode, "event:edit", auth.customGrants, auth.customRevokes);
    if (!canUseEventAi) {
      return res.status(403).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10D0\u10D9\u10DB\u10D0\u10E0\u10D8\u10E1\u10D8 \u10E3\u10E4\u10DA\u10D4\u10D1\u10D4\u10D1\u10D8 AI \u10D0\u10E1\u10D8\u10E1\u10E2\u10D4\u10DC\u10E2\u10D8\u10E1 \u10D2\u10D0\u10DB\u10DD\u10E1\u10D0\u10E7\u10D4\u10DC\u10D4\u10D1\u10DA\u10D0\u10D3" });
    }
    if (!checkRateLimit(`ai-event-draft:${auth.id}`, 10, 6e4)) {
      return res.status(429).json({ error: "AI \u10DB\u10DD\u10D7\u10EE\u10DD\u10D5\u10DC\u10D4\u10D1\u10D8\u10E1 \u10DA\u10D8\u10DB\u10D8\u10E2\u10D8 \u10D0\u10DB\u10DD\u10D8\u10EC\u10E3\u10E0\u10D0. \u10E1\u10EA\u10D0\u10D3\u10D4\u10D7 \u10D4\u10E0\u10D7 \u10EC\u10E3\u10D7\u10E8\u10D8." });
    }
    const schema = z3.object({
      brief: z3.string().trim().min(10).max(1500),
      language: z3.enum(["ka", "en"]).default("ka"),
      current: z3.object({
        name: z3.string().max(160).optional(),
        description: z3.string().max(2e3).optional(),
        venueName: z3.string().max(160).optional(),
        location: z3.string().max(240).optional(),
        totalCapacity: z3.number().int().min(1).max(1e6).optional()
      }).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "AI \u10D3\u10D0\u10D5\u10D0\u10DA\u10D4\u10D1\u10D0 \u10E3\u10DC\u10D3\u10D0 \u10E8\u10D4\u10D8\u10EA\u10D0\u10D5\u10D3\u10D4\u10E1 \u10DB\u10D8\u10DC\u10D8\u10DB\u10E3\u10DB 10 \u10E1\u10D8\u10DB\u10D1\u10DD\u10DA\u10DD\u10E1" });
    }
    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      return res.status(503).json({
        error: "Google AI Studio \u10D0\u10E0 \u10D0\u10E0\u10D8\u10E1 \u10D3\u10D0\u10D9\u10D0\u10D5\u10E8\u10D8\u10E0\u10D4\u10D1\u10E3\u10DA\u10D8. \u10E1\u10D4\u10E0\u10D5\u10D4\u10E0\u10D6\u10D4 \u10D3\u10D0\u10D0\u10DB\u10D0\u10E2\u10D4\u10D7 GEMINI_API_KEY.",
        code: "AI_NOT_CONFIGURED"
      });
    }
    const outputSchema = z3.object({
      name: z3.string().min(2).max(160),
      description: z3.string().min(20).max(1200),
      venueName: z3.string().min(2).max(160),
      location: z3.string().min(2).max(240),
      totalCapacity: z3.number().int().min(20).max(1e6),
      estimatedAttendees: z3.number().int().min(1).max(1e6),
      hasVip: z3.boolean(),
      generalQuantity: z3.number().int().min(1).max(1e6),
      vipQuantity: z3.number().int().min(0).max(1e6),
      generalPriceGel: z3.number().min(0).max(1e5),
      vipPriceGel: z3.number().min(0).max(1e5)
    });
    try {
      const ai = new GoogleGenAI({ apiKey });
      const response = await ai.models.generateContent({
        model: process.env.GEMINI_MODEL || "gemini-flash-latest",
        contents: JSON.stringify({
          request: parsed.data.brief,
          existingDraft: parsed.data.current || null,
          currency: "GEL",
          market: "Georgia"
        }),
        config: {
          abortSignal: AbortSignal.timeout(3e4),
          temperature: 0.65,
          maxOutputTokens: 1200,
          responseMimeType: "application/json",
          responseJsonSchema: {
            type: "object",
            additionalProperties: false,
            required: [
              "name",
              "description",
              "venueName",
              "location",
              "totalCapacity",
              "estimatedAttendees",
              "hasVip",
              "generalQuantity",
              "vipQuantity",
              "generalPriceGel",
              "vipPriceGel"
            ],
            properties: {
              name: { type: "string" },
              description: { type: "string" },
              venueName: { type: "string" },
              location: { type: "string" },
              totalCapacity: { type: "integer" },
              estimatedAttendees: { type: "integer" },
              hasVip: { type: "boolean" },
              generalQuantity: { type: "integer" },
              vipQuantity: { type: "integer" },
              generalPriceGel: { type: "number" },
              vipPriceGel: { type: "number" }
            }
          },
          systemInstruction: parsed.data.language === "ka" ? "\u10E8\u10D4\u10DC \u10EE\u10D0\u10E0 \u10D2\u10D0\u10DB\u10DD\u10EA\u10D3\u10D8\u10DA\u10D8 \u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D4\u10D1\u10D8\u10E1 \u10DE\u10E0\u10DD\u10D3\u10D8\u10E3\u10E1\u10D4\u10E0\u10D8 \u10E1\u10D0\u10E5\u10D0\u10E0\u10D7\u10D5\u10D4\u10DA\u10DD\u10E8\u10D8. \u10D3\u10D0\u10D0\u10D1\u10E0\u10E3\u10DC\u10D4 \u10E0\u10D4\u10D0\u10DA\u10D8\u10E1\u10E2\u10E3\u10E0\u10D8, \u10DB\u10DD\u10D9\u10DA\u10D4 \u10D3\u10D0 \u10D2\u10D0\u10DB\u10D0\u10E0\u10D7\u10E3\u10DA\u10D8 \u10E5\u10D0\u10E0\u10D7\u10E3\u10DA\u10D8 \u10E2\u10D4\u10E5\u10E1\u10E2\u10D8. \u10E0\u10D8\u10EA\u10EE\u10D5\u10D4\u10D1\u10D8 \u10E3\u10DC\u10D3\u10D0 \u10D8\u10E7\u10DD\u10E1 \u10DE\u10E0\u10D0\u10E5\u10E2\u10D8\u10D9\u10E3\u10DA\u10D8 \u10D3\u10D0 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D4\u10D1\u10D8\u10E1 \u10E0\u10D0\u10DD\u10D3\u10D4\u10DC\u10DD\u10D1\u10D0 \u10D0\u10E0 \u10E3\u10DC\u10D3\u10D0 \u10D0\u10E6\u10D4\u10DB\u10D0\u10E2\u10D4\u10D1\u10DD\u10D3\u10D4\u10E1 \u10E2\u10D4\u10D5\u10D0\u10D3\u10DD\u10D1\u10D0\u10E1." : "You are an experienced event producer in Georgia. Return concise, polished English copy and realistic operational numbers. Ticket quantities must not exceed capacity."
        }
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
          vipPriceGel: draft.hasVip ? draft.vipPriceGel : 0
        },
        model: process.env.GEMINI_MODEL || "gemini-flash-latest"
      });
    } catch (error) {
      console.error("Gemini event draft failed:", error instanceof Error ? error.message : error);
      res.status(502).json({ error: "AI \u10D0\u10E1\u10D8\u10E1\u10E2\u10D4\u10DC\u10E2\u10DB\u10D0 \u10DE\u10D0\u10E1\u10E3\u10EE\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D0\u10DB\u10D6\u10D0\u10D3\u10D0. \u10E1\u10EA\u10D0\u10D3\u10D4\u10D7 \u10EE\u10D4\u10DA\u10D0\u10EE\u10DA\u10D0." });
    }
  });
  router.get("/auth/setup-status", (_req, res) => {
    const row = db.prepare("SELECT COUNT(*) as cnt FROM users").get();
    const demoEnabled = process.env.NODE_ENV !== "production" && process.env.ENABLE_DEMO_SEED !== "false";
    res.json({
      needsSetup: Number(row.cnt) === 0,
      demoMode: demoEnabled
    });
  });
  router.post("/auth/setup", async (req, res) => {
    const countRow = db.prepare("SELECT COUNT(*) as cnt FROM users").get();
    if (Number(countRow.cnt) > 0) {
      return res.status(403).json({ error: "\u10E1\u10D8\u10E1\u10E2\u10D4\u10DB\u10D0 \u10E3\u10D9\u10D5\u10D4 \u10D8\u10DC\u10D8\u10EA\u10D8\u10D0\u10DA\u10D8\u10D6\u10D4\u10D1\u10E3\u10DA\u10D8\u10D0" });
    }
    const schema = z3.object({
      organizationName: z3.string().min(2).max(120),
      fullName: z3.string().min(2).max(120),
      email: z3.string().email(),
      password: z3.string().min(8).max(100)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "\u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8 \u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8\u10D0", details: parsed.error.flatten() });
    }
    const { organizationName, fullName, email, password } = parsed.data;
    const pwHash = await hashPassword(password);
    const orgId = generateId("org");
    const userId = generateId("usr");
    const slug = normalizeSearchText(organizationName).replace(/[^a-z0-9]+/g, "-") || `org-${Date.now()}`;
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
        generateId("mem"),
        orgId,
        userId
      );
    });
    const session = generateSessionToken();
    const expiresAt = new Date(Date.now() + 7 * 24 * 36e5).toISOString();
    db.prepare(`INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`).run(
      generateId("ses"),
      userId,
      session.hash,
      expiresAt
    );
    res.cookie(SESSION_COOKIE_NAME, session.raw, {
      httpOnly: true,
      sameSite: "lax",
      maxAge: 7 * 24 * 36e5
    });
    res.json({ token: session.raw, user: loadAuthContext(db, session.raw) });
  });
  router.post("/auth/login", async (req, res) => {
    const ip = req.ip || "unknown";
    if (!checkRateLimit(`login:${ip}`, 30, 6e4)) {
      return res.status(429).json({ error: "\u10EB\u10D0\u10DA\u10D8\u10D0\u10DC \u10D1\u10D4\u10D5\u10E0\u10D8 \u10DB\u10EA\u10D3\u10D4\u10DA\u10DD\u10D1\u10D0, \u10E1\u10EA\u10D0\u10D3\u10D4\u10D7 1 \u10EC\u10E3\u10D7\u10E8\u10D8" });
    }
    const schema = z3.object({
      email: z3.string().email(),
      password: z3.string().min(1)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "\u10DB\u10D8\u10E3\u10D7\u10D8\u10D7\u10D4\u10D7 \u10D4\u10DA. \u10E4\u10DD\u10E1\u10E2\u10D0 \u10D3\u10D0 \u10DE\u10D0\u10E0\u10DD\u10DA\u10D8" });
    }
    const userRow = db.prepare("SELECT * FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1").get(parsed.data.email.trim());
    if (!userRow || userRow.is_active !== 1) {
      return res.status(401).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10D4\u10DA. \u10E4\u10DD\u10E1\u10E2\u10D0 \u10D0\u10DC \u10DE\u10D0\u10E0\u10DD\u10DA\u10D8" });
    }
    const ok = await verifyPassword(parsed.data.password, String(userRow.password_hash));
    if (!ok) {
      return res.status(401).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10D4\u10DA. \u10E4\u10DD\u10E1\u10E2\u10D0 \u10D0\u10DC \u10DE\u10D0\u10E0\u10DD\u10DA\u10D8" });
    }
    const session = generateSessionToken();
    const expiresAt = new Date(Date.now() + 7 * 24 * 36e5).toISOString();
    db.prepare(`INSERT INTO sessions (id, user_id, token_hash, expires_at, ip_address, user_agent) VALUES (?, ?, ?, ?, ?, ?)`).run(
      generateId("ses"),
      String(userRow.id),
      session.hash,
      expiresAt,
      ip,
      req.headers["user-agent"] || ""
    );
    const ctx = loadAuthContext(db, session.raw);
    if (!ctx) {
      return res.status(403).json({ error: "\u10DD\u10E0\u10D2\u10D0\u10DC\u10D8\u10D6\u10D0\u10EA\u10D8\u10D0\u10E8\u10D8 \u10EC\u10D5\u10D3\u10DD\u10DB\u10D0 \u10E8\u10D4\u10E9\u10D4\u10E0\u10D4\u10D1\u10E3\u10DA\u10D8\u10D0" });
    }
    res.cookie(SESSION_COOKIE_NAME, session.raw, {
      httpOnly: true,
      sameSite: "lax",
      maxAge: 7 * 24 * 36e5
    });
    res.json({
      token: session.raw,
      user: { ...ctx, permissions: getEffectivePermissionList(ctx) }
    });
  });
  router.post("/auth/logout", (req, res) => {
    const cookieTok = req.cookies?.[SESSION_COOKIE_NAME];
    const authHdr = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    const tok = authHdr || cookieTok;
    if (tok) {
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(tok));
    }
    res.clearCookie(SESSION_COOKIE_NAME);
    res.json({ ok: true });
  });
  router.get("/auth/me", requireAuth, (req, res) => {
    const auth = req.auth;
    res.json({
      user: {
        ...auth,
        permissions: getEffectivePermissionList(auth)
      }
    });
  });
  router.patch("/auth/profile", requireAuth, async (req, res) => {
    const schema = z3.object({
      fullName: z3.string().min(2).max(120).optional(),
      phone: z3.string().max(40).optional(),
      newPassword: z3.string().min(8).max(100).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8" });
    }
    const { fullName, phone, newPassword } = parsed.data;
    if (fullName !== void 0) {
      db.prepare(`UPDATE users SET full_name = ?, updated_at = datetime('now') WHERE id = ?`).run(fullName, req.auth.id);
    }
    if (phone !== void 0) {
      db.prepare(`UPDATE users SET phone = ?, updated_at = datetime('now') WHERE id = ?`).run(phone, req.auth.id);
    }
    if (newPassword) {
      const pwHash = await hashPassword(newPassword);
      db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).run(pwHash, req.auth.id);
    }
    res.json({ ok: true });
  });
  router.post("/auth/forgot-password", (req, res) => {
    const schema = z3.object({ email: z3.string().email() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10DB\u10D8\u10E3\u10D7\u10D8\u10D7\u10D4\u10D7 \u10E1\u10EC\u10DD\u10E0\u10D8 \u10D4\u10DA. \u10E4\u10DD\u10E1\u10E2\u10D0" });
    const user = db.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)").get(parsed.data.email);
    if (!user) {
      return res.json({ ok: true, message: "\u10D7\u10E3 \u10D0\u10DC\u10D2\u10D0\u10E0\u10D8\u10E8\u10D8 \u10D0\u10E0\u10E1\u10D4\u10D1\u10DD\u10D1\u10E1, \u10D0\u10E6\u10D3\u10D2\u10D4\u10DC\u10D8\u10E1 \u10D9\u10DD\u10D3\u10D8 \u10D2\u10D0\u10D8\u10D2\u10D6\u10D0\u10D5\u10DC\u10D0" });
    }
    const rawReset = Math.random().toString(36).slice(2, 8).toUpperCase();
    const resetHash = hashToken(rawReset);
    const expires = new Date(Date.now() + 30 * 6e4).toISOString();
    db.prepare("UPDATE users SET reset_token_hash = ?, reset_token_expires_at = ? WHERE id = ?").run(resetHash, expires, user.id);
    const devPreviewCode = process.env.NODE_ENV !== "production" ? rawReset : void 0;
    res.json({ ok: true, message: "\u10D0\u10E6\u10D3\u10D2\u10D4\u10DC\u10D8\u10E1 \u10D9\u10DD\u10D3\u10D8 \u10D2\u10D4\u10DC\u10D4\u10E0\u10D8\u10E0\u10D4\u10D1\u10E3\u10DA\u10D8\u10D0", devPreviewCode });
  });
  router.post("/auth/reset-password", async (req, res) => {
    const schema = z3.object({
      email: z3.string().email(),
      code: z3.string().min(4),
      newPassword: z3.string().min(8)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8 \u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8\u10D0" });
    const user = db.prepare("SELECT id, reset_token_hash, reset_token_expires_at FROM users WHERE LOWER(email) = LOWER(?)").get(parsed.data.email);
    if (!user || !user.reset_token_hash || user.reset_token_hash !== hashToken(parsed.data.code.trim().toUpperCase()) || new Date(String(user.reset_token_expires_at)) < /* @__PURE__ */ new Date()) {
      return res.status(400).json({ error: "\u10D0\u10E6\u10D3\u10D2\u10D4\u10DC\u10D8\u10E1 \u10D9\u10DD\u10D3\u10D8 \u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8\u10D0 \u10D0\u10DC \u10D5\u10D0\u10D3\u10D0\u10D2\u10D0\u10E1\u10E3\u10DA\u10D8\u10D0" });
    }
    const pwHash = await hashPassword(parsed.data.newPassword);
    db.prepare("UPDATE users SET password_hash = ?, reset_token_hash = NULL, reset_token_expires_at = NULL WHERE id = ?").run(
      pwHash,
      String(user.id)
    );
    res.json({ ok: true });
  });
  router.get("/organization", requireAuth, (req, res) => {
    const org = db.prepare("SELECT * FROM organizations WHERE id = ?").get(req.auth.organizationId);
    res.json({ organization: org });
  });
  router.patch("/organization", requireAuth, requireOrgPermission("org:manage"), (req, res) => {
    const schema = z3.object({
      name: z3.string().min(2).max(120).optional(),
      default_language: z3.enum(["ka", "en"]).optional(),
      timezone: z3.string().min(2).max(64).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8" });
    const d = parsed.data;
    if (d.name) db.prepare("UPDATE organizations SET name = ? WHERE id = ?").run(d.name, req.auth.organizationId);
    if (d.default_language) db.prepare("UPDATE organizations SET default_language = ? WHERE id = ?").run(d.default_language, req.auth.organizationId);
    if (d.timezone) db.prepare("UPDATE organizations SET timezone = ? WHERE id = ?").run(d.timezone, req.auth.organizationId);
    res.json({ organization: db.prepare("SELECT * FROM organizations WHERE id = ?").get(req.auth.organizationId) });
  });
  router.get("/roles", requireAuth, (_req, res) => {
    const roles = db.prepare("SELECT * FROM roles").all();
    const perms = db.prepare("SELECT * FROM permissions").all();
    const mappings = db.prepare("SELECT * FROM role_permissions").all();
    res.json({ roles, permissions: perms, rolePermissions: mappings });
  });
  router.get("/staff", requireAuth, requireOrgPermission("staff:view"), (req, res) => {
    const rows = db.prepare(`
        SELECT
          u.id, u.email, u.full_name, u.phone, u.is_active, u.created_at,
          om.role_id, r.code as role_code, r.name_ka as role_name_ka, r.name_en as role_name_en,
          om.custom_grants_json, om.custom_revokes_json
        FROM organization_memberships om
        JOIN users u ON u.id = om.user_id
        JOIN roles r ON r.id = om.role_id
        WHERE om.organization_id = ?
        ORDER BY u.created_at DESC
      `).all(req.auth.organizationId);
    const assignments = db.prepare(`
        SELECT es.*, e.name as event_name, r.code as role_code, eg.name as gate_name
        FROM event_staff es
        JOIN events e ON e.id = es.event_id
        JOIN roles r ON r.id = es.role_id
        LEFT JOIN entry_gates eg ON eg.id = es.assigned_gate_id
        WHERE e.organization_id = ?
      `).all(req.auth.organizationId);
    res.json({ staff: rows, eventAssignments: assignments });
  });
  router.post("/staff/invite", requireAuth, requireOrgPermission("staff:manage"), async (req, res) => {
    const schema = z3.object({
      email: z3.string().email(),
      fullName: z3.string().min(2).max(120),
      phone: z3.string().max(40).optional(),
      password: z3.string().min(8).max(100),
      roleCode: z3.enum([
        "org_admin",
        "event_manager",
        "ticket_manager",
        "door_supervisor",
        "door_staff",
        "vip_staff",
        "analyst"
      ]),
      eventId: z3.string().optional(),
      assignedGateId: z3.string().nullable().optional(),
      allowedZoneIds: z3.array(z3.string()).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8", details: parsed.error.flatten() });
    const d = parsed.data;
    const existing = db.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)").get(d.email);
    if (existing) {
      return res.status(409).json({ error: "\u10D0\u10DB \u10D4\u10DA. \u10E4\u10DD\u10E1\u10E2\u10D8\u10D7 \u10DB\u10DD\u10DB\u10EE\u10DB\u10D0\u10E0\u10D4\u10D1\u10D4\u10DA\u10D8 \u10E3\u10D9\u10D5\u10D4 \u10D0\u10E0\u10E1\u10D4\u10D1\u10DD\u10D1\u10E1" });
    }
    const pwHash = await hashPassword(d.password);
    const userId = generateId("usr");
    const roleId = `role_${d.roleCode}`;
    runInTransaction(db, () => {
      db.prepare(`INSERT INTO users (id, email, password_hash, full_name, phone, is_active) VALUES (?, ?, ?, ?, ?, 1)`).run(
        userId,
        d.email.toLowerCase().trim(),
        pwHash,
        d.fullName,
        d.phone || ""
      );
      db.prepare(`INSERT INTO organization_memberships (id, organization_id, user_id, role_id, is_active) VALUES (?, ?, ?, ?, 1)`).run(
        generateId("mem"),
        req.auth.organizationId,
        userId,
        roleId
      );
      if (d.eventId) {
        db.prepare(`
          INSERT INTO event_staff (id, event_id, user_id, role_id, assigned_gate_id, allowed_zone_ids_json, is_active)
          VALUES (?, ?, ?, ?, ?, ?, 1)
        `).run(
          generateId("stf"),
          d.eventId,
          userId,
          roleId,
          d.assignedGateId ?? null,
          JSON.stringify(d.allowedZoneIds || [])
        );
      }
      writeAuditLog(db, {
        organizationId: req.auth.organizationId,
        eventId: d.eventId ?? null,
        actorUserId: req.auth.id,
        action: "STAFF_INVITED",
        targetType: "user",
        targetId: userId,
        after: { email: d.email, roleCode: d.roleCode }
      });
    });
    res.status(201).json({ id: userId });
  });
  router.patch("/staff/:userId", requireAuth, requireOrgPermission("staff:manage"), (req, res) => {
    const schema = z3.object({
      isActive: z3.boolean().optional(),
      roleCode: z3.enum([
        "super_admin",
        "org_admin",
        "event_manager",
        "ticket_manager",
        "door_supervisor",
        "door_staff",
        "vip_staff",
        "analyst"
      ]).optional(),
      customGrants: z3.array(z3.string()).optional(),
      customRevokes: z3.array(z3.string()).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8" });
    const { userId } = req.params;
    const member = db.prepare("SELECT * FROM organization_memberships WHERE organization_id = ? AND user_id = ?").get(req.auth.organizationId, userId);
    if (!member) return res.status(404).json({ error: "\u10D7\u10D0\u10DC\u10D0\u10DB\u10E8\u10E0\u10DD\u10DB\u10D4\u10DA\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0" });
    if (parsed.data.isActive !== void 0) {
      const val = parsed.data.isActive ? 1 : 0;
      db.prepare("UPDATE users SET is_active = ? WHERE id = ?").run(val, userId);
      db.prepare("UPDATE organization_memberships SET is_active = ? WHERE id = ?").run(val, String(member.id));
    }
    if (parsed.data.roleCode) {
      db.prepare("UPDATE organization_memberships SET role_id = ? WHERE id = ?").run(
        `role_${parsed.data.roleCode}`,
        String(member.id)
      );
    }
    if (parsed.data.customGrants !== void 0) {
      db.prepare("UPDATE organization_memberships SET custom_grants_json = ? WHERE id = ?").run(
        JSON.stringify(parsed.data.customGrants),
        String(member.id)
      );
    }
    if (parsed.data.customRevokes !== void 0) {
      db.prepare("UPDATE organization_memberships SET custom_revokes_json = ? WHERE id = ?").run(
        JSON.stringify(parsed.data.customRevokes),
        String(member.id)
      );
    }
    writeAuditLog(db, {
      organizationId: req.auth.organizationId,
      actorUserId: req.auth.id,
      action: "STAFF_UPDATED",
      targetType: "user",
      targetId: userId,
      after: parsed.data
    });
    res.json({ ok: true });
  });
  router.get("/events", requireAuth, (req, res) => {
    const auth = req.auth;
    let events;
    if (auth.orgRoleCode === "super_admin" || auth.orgRoleCode === "org_admin") {
      events = db.prepare(`
          SELECT e.*, u.full_name as manager_name
          FROM events e
          LEFT JOIN users u ON u.id = e.manager_user_id
          WHERE e.organization_id = ?
          ORDER BY e.start_at ASC
        `).all(auth.organizationId);
    } else {
      events = db.prepare(`
          SELECT e.*, u.full_name as manager_name, r.code as assigned_role
          FROM events e
          JOIN event_staff es ON es.event_id = e.id AND es.user_id = ? AND es.is_active = 1
          JOIN roles r ON r.id = es.role_id
          LEFT JOIN users u ON u.id = e.manager_user_id
          WHERE e.organization_id = ?
          ORDER BY e.start_at ASC
        `).all(auth.id, auth.organizationId);
    }
    const enriched = events.map((ev) => {
      const stats = getEventLiveStats(db, String(ev.id));
      return {
        ...ev,
        stats: stats ? {
          totalIssuedPasses: stats.totalIssuedPasses,
          totalExpectedAttendees: stats.totalExpectedAttendees,
          totalPeopleAdmitted: stats.totalPeopleAdmitted,
          uniquePassesUsed: stats.uniquePassesUsed
        } : null
      };
    });
    res.json({ events: enriched });
  });
  router.post("/events", requireAuth, requireOrgPermission("event:create"), (req, res) => {
    const schema = z3.object({
      name: z3.string().min(2).max(160),
      description: z3.string().max(2e3).optional(),
      venueName: z3.string().min(1).max(160),
      location: z3.string().max(200).optional(),
      startAt: z3.string().min(4),
      endAt: z3.string().min(4),
      timezone: z3.string().optional(),
      status: z3.enum(["draft", "published", "active", "completed", "cancelled", "archived"]).optional(),
      totalCapacity: z3.number().int().min(1),
      estimatedAttendees: z3.number().int().min(0).optional(),
      coverImageUrl: z3.string().max(2e6).optional(),
      autoAdmitOnScan: z3.boolean().optional(),
      hasVip: z3.boolean().optional(),
      generalQuantity: z3.number().int().min(1).optional(),
      vipQuantity: z3.number().int().min(0).optional(),
      generalPriceGel: z3.number().min(0).optional(),
      vipPriceGel: z3.number().min(0).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D8\u10E1 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8", details: parsed.error.flatten() });
    const d = parsed.data;
    const hasVip = d.hasVip !== false;
    const eventId = generateId("ev");
    runInTransaction(db, () => {
      db.prepare(`
        INSERT INTO events (
          id, organization_id, manager_user_id, name, description, cover_image_url,
          venue_name, location, start_at, end_at, timezone, status,
          total_capacity, estimated_attendees, auto_admit_on_scan, has_vip
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        eventId,
        req.auth.organizationId,
        req.auth.id,
        d.name,
        d.description || "",
        d.coverImageUrl || "/src/assets/images/event_summer_festival_1794512419707.jpg",
        d.venueName,
        d.location || "Tbilisi, Georgia",
        d.startAt,
        d.endAt,
        d.timezone || "Asia/Tbilisi",
        d.status || "published",
        d.totalCapacity,
        d.estimatedAttendees ?? Math.round(d.totalCapacity * 0.8),
        d.autoAdmitOnScan ? 1 : 0,
        hasVip ? 1 : 0
      );
      bootstrapEventResources(db, {
        organizationId: req.auth.organizationId,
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
        createdBy: req.auth.id
      });
      writeAuditLog(db, {
        organizationId: req.auth.organizationId,
        eventId,
        actorUserId: req.auth.id,
        action: "EVENT_CREATED",
        targetType: "event",
        targetId: eventId,
        after: { name: d.name, totalCapacity: d.totalCapacity, hasVip }
      });
    });
    res.status(201).json({ event: db.prepare("SELECT * FROM events WHERE id = ?").get(eventId) });
  });
  router.get("/events/:eventId", requireAuth, createRequireEventPermission(db, "event:view"), (req, res) => {
    const { eventId } = req.params;
    const event = db.prepare("SELECT * FROM events WHERE id = ?").get(eventId);
    const gates = db.prepare("SELECT * FROM entry_gates WHERE event_id = ? ORDER BY name ASC").all(eventId);
    const zones = db.prepare("SELECT * FROM access_zones WHERE event_id = ? ORDER BY is_restricted ASC, name ASC").all(eventId);
    const stats = getEventLiveStats(db, eventId);
    res.json({ event, gates, zones, stats, eventRole: req.eventRole });
  });
  router.patch("/events/:eventId", requireAuth, createRequireEventPermission(db, "event:edit"), (req, res) => {
    const schema = z3.object({
      name: z3.string().min(2).max(160).optional(),
      description: z3.string().max(2e3).optional(),
      venueName: z3.string().min(1).max(160).optional(),
      location: z3.string().max(200).optional(),
      startAt: z3.string().optional(),
      endAt: z3.string().optional(),
      status: z3.enum(["draft", "published", "active", "completed", "cancelled", "archived"]).optional(),
      totalCapacity: z3.number().int().min(1).optional(),
      estimatedAttendees: z3.number().int().min(0).optional(),
      autoAdmitOnScan: z3.boolean().optional(),
      hasVip: z3.boolean().optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8" });
    const d = parsed.data;
    const { eventId } = req.params;
    runInTransaction(db, () => {
      const map = {
        name: d.name,
        description: d.description,
        venue_name: d.venueName,
        location: d.location,
        start_at: d.startAt,
        end_at: d.endAt,
        status: d.status,
        total_capacity: d.totalCapacity,
        estimated_attendees: d.estimatedAttendees,
        auto_admit_on_scan: d.autoAdmitOnScan === void 0 ? void 0 : d.autoAdmitOnScan ? 1 : 0,
        has_vip: d.hasVip === void 0 ? void 0 : d.hasVip ? 1 : 0
      };
      for (const [col, val] of Object.entries(map)) {
        if (val !== void 0) {
          db.prepare(`UPDATE events SET ${col} = ?, updated_at = datetime('now') WHERE id = ?`).run(val, eventId);
        }
      }
      if (d.hasVip === true) {
        ensureVipResourcesForEvent(db, eventId, req.auth.id);
      }
    });
    broadcastEventUpdate(db, eventId);
    res.json({ event: db.prepare("SELECT * FROM events WHERE id = ?").get(eventId) });
  });
  router.delete("/events/:eventId", requireAuth, createRequireEventPermission(db, "event:delete"), (req, res) => {
    const { eventId } = req.params;
    db.prepare("DELETE FROM events WHERE id = ?").run(eventId);
    writeAuditLog(db, {
      organizationId: req.auth.organizationId,
      actorUserId: req.auth.id,
      action: "EVENT_DELETED",
      targetType: "event",
      targetId: eventId
    });
    res.json({ ok: true });
  });
  router.get("/events/:eventId/stats", requireAuth, createRequireEventPermission(db, "event:view"), (req, res) => {
    res.json({ stats: getEventLiveStats(db, req.params.eventId) });
  });
  router.get("/events/:eventId/stream", requireAuth, createRequireEventPermission(db, "event:view"), (req, res) => {
    const { eventId } = req.params;
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    let set = eventStreams.get(eventId);
    if (!set) {
      set = /* @__PURE__ */ new Set();
      eventStreams.set(eventId, set);
    }
    set.add(res);
    const initial = getEventLiveStats(db, eventId);
    res.write(`data: ${JSON.stringify({ type: "stats", stats: initial, timestamp: Date.now() })}

`);
    const ping = setInterval(() => {
      try {
        res.write(": keepalive\n\n");
      } catch {
        clearInterval(ping);
      }
    }, 25e3);
    req.on("close", () => {
      clearInterval(ping);
      set?.delete(res);
    });
  });
  router.post("/events/:eventId/zones", requireAuth, createRequireEventPermission(db, "access:manage"), (req, res) => {
    const schema = z3.object({
      name: z3.string().min(2).max(100),
      code: z3.string().min(2).max(32),
      description: z3.string().max(300).optional(),
      capacity: z3.number().int().min(0).optional(),
      isRestricted: z3.boolean().optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10D6\u10DD\u10DC\u10D8\u10E1 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8" });
    const id = generateId("zone");
    db.prepare(`INSERT INTO access_zones (id, event_id, name, code, description, capacity, is_restricted) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      id,
      req.params.eventId,
      parsed.data.name,
      parsed.data.code.toUpperCase(),
      parsed.data.description || "",
      parsed.data.capacity || 0,
      parsed.data.isRestricted ? 1 : 0
    );
    res.status(201).json({ zone: db.prepare("SELECT * FROM access_zones WHERE id = ?").get(id) });
  });
  router.post("/events/:eventId/gates", requireAuth, createRequireEventPermission(db, "access:manage"), (req, res) => {
    const schema = z3.object({
      name: z3.string().min(2).max(100),
      code: z3.string().min(2).max(32),
      gateType: z3.enum(["main", "vip", "backstage", "staff", "media"]).optional(),
      zoneId: z3.string().nullable().optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10D2\u10D4\u10D8\u10D7\u10D8\u10E1 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8" });
    const id = generateId("gate");
    db.prepare(`INSERT INTO entry_gates (id, event_id, name, code, gate_type, zone_id, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)`).run(
      id,
      req.params.eventId,
      parsed.data.name,
      parsed.data.code.toUpperCase(),
      parsed.data.gateType || "main",
      parsed.data.zoneId ?? null
    );
    res.status(201).json({ gate: db.prepare("SELECT * FROM entry_gates WHERE id = ?").get(id) });
  });
  router.get("/events/:eventId/staff", requireAuth, createRequireEventPermission(db, "staff:view"), (req, res) => {
    const rows = db.prepare(`
        SELECT es.*, u.full_name, u.email, r.code as role_code, r.name_ka as role_name_ka, eg.name as gate_name
        FROM event_staff es
        JOIN users u ON u.id = es.user_id
        JOIN roles r ON r.id = es.role_id
        LEFT JOIN entry_gates eg ON eg.id = es.assigned_gate_id
        WHERE es.event_id = ?
      `).all(req.params.eventId);
    res.json({ staff: rows });
  });
  router.post("/events/:eventId/staff", requireAuth, createRequireEventPermission(db, "staff:manage"), (req, res) => {
    const schema = z3.object({
      userId: z3.string(),
      roleCode: z3.enum(["event_manager", "ticket_manager", "door_supervisor", "door_staff", "vip_staff", "analyst"]),
      assignedGateId: z3.string().nullable().optional(),
      allowedZoneIds: z3.array(z3.string()).optional(),
      isActive: z3.boolean().optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8" });
    const d = parsed.data;
    const roleId = `role_${d.roleCode}`;
    const existing = db.prepare("SELECT id FROM event_staff WHERE event_id = ? AND user_id = ?").get(req.params.eventId, d.userId);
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
        generateId("stf"),
        req.params.eventId,
        d.userId,
        roleId,
        d.assignedGateId ?? null,
        JSON.stringify(d.allowedZoneIds || []),
        d.isActive === false ? 0 : 1
      );
    }
    writeAuditLog(db, {
      organizationId: req.auth.organizationId,
      eventId: req.params.eventId,
      actorUserId: req.auth.id,
      action: "EVENT_STAFF_ASSIGNED",
      targetType: "user",
      targetId: d.userId,
      after: d
    });
    res.json({ ok: true });
  });
  router.get("/events/:eventId/categories", requireAuth, createRequireEventPermission(db, "category:view"), (req, res) => {
    const rows = db.prepare(`
        SELECT tc.*,
          (SELECT COUNT(*) FROM passes p WHERE p.category_id = tc.id AND p.status = 'active') as active_issued,
          (SELECT COALESCE(SUM(p.used_admissions), 0) FROM passes p WHERE p.category_id = tc.id AND p.status = 'active') as checked_in_people
        FROM ticket_categories tc
        WHERE tc.event_id = ?
        ORDER BY tc.created_at ASC
      `).all(req.params.eventId);
    res.json({ categories: rows });
  });
  router.post("/events/:eventId/categories", requireAuth, createRequireEventPermission(db, "category:manage"), (req, res) => {
    const schema = z3.object({
      name: z3.string().min(1).max(100),
      color: z3.string().min(3).max(20).optional(),
      description: z3.string().max(500).optional(),
      totalQuantity: z3.number().int().min(1),
      priceGel: z3.number().min(0).optional(),
      maxAdmissionsPerPass: z3.number().int().min(1).max(100).optional(),
      allowReentry: z3.boolean().optional(),
      allowedGateIds: z3.array(z3.string()).optional(),
      allowedZoneIds: z3.array(z3.string()).optional(),
      templateId: z3.string().nullable().optional(),
      validFrom: z3.string().nullable().optional(),
      validUntil: z3.string().nullable().optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10D9\u10D0\u10E2\u10D4\u10D2\u10DD\u10E0\u10D8\u10D8\u10E1 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8", details: parsed.error.flatten() });
    const d = parsed.data;
    const id = generateId("cat");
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
      d.color || "#4F46E5",
      d.description || "",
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
      organizationId: req.auth.organizationId,
      eventId: req.params.eventId,
      actorUserId: req.auth.id,
      action: "CATEGORY_CREATED",
      targetType: "ticket_category",
      targetId: id,
      after: d
    });
    broadcastEventUpdate(db, req.params.eventId);
    res.status(201).json({ category: db.prepare("SELECT * FROM ticket_categories WHERE id = ?").get(id) });
  });
  router.patch("/events/:eventId/categories/:categoryId", requireAuth, createRequireEventPermission(db, "category:manage"), (req, res) => {
    const schema = z3.object({
      name: z3.string().min(1).max(100).optional(),
      color: z3.string().optional(),
      description: z3.string().optional(),
      totalQuantity: z3.number().int().min(1).optional(),
      priceGel: z3.number().min(0).optional(),
      maxAdmissionsPerPass: z3.number().int().min(1).max(100).optional(),
      allowReentry: z3.boolean().optional(),
      allowedGateIds: z3.array(z3.string()).optional(),
      allowedZoneIds: z3.array(z3.string()).optional(),
      templateId: z3.string().nullable().optional(),
      isActive: z3.boolean().optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8" });
    const { eventId, categoryId } = req.params;
    const before = db.prepare("SELECT * FROM ticket_categories WHERE id = ? AND event_id = ?").get(categoryId, eventId);
    if (!before) return res.status(404).json({ error: "\u10D9\u10D0\u10E2\u10D4\u10D2\u10DD\u10E0\u10D8\u10D0 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0" });
    const d = parsed.data;
    const updates = [
      ["name", d.name],
      ["color", d.color],
      ["description", d.description],
      ["total_quantity", d.totalQuantity],
      ["price_gel", d.priceGel],
      ["max_admissions_per_pass", d.maxAdmissionsPerPass],
      ["allow_reentry", d.allowReentry === void 0 ? void 0 : d.allowReentry ? 1 : 0],
      ["allowed_gate_ids_json", d.allowedGateIds ? JSON.stringify(d.allowedGateIds) : void 0],
      ["allowed_zone_ids_json", d.allowedZoneIds ? JSON.stringify(d.allowedZoneIds) : void 0],
      ["template_id", d.templateId],
      ["is_active", d.isActive === void 0 ? void 0 : d.isActive ? 1 : 0]
    ];
    for (const [col, val] of updates) {
      if (val !== void 0) {
        db.prepare(`UPDATE ticket_categories SET ${col} = ? WHERE id = ? AND event_id = ?`).run(val, categoryId, eventId);
      }
    }
    writeAuditLog(db, {
      organizationId: req.auth.organizationId,
      eventId,
      actorUserId: req.auth.id,
      action: "CATEGORY_UPDATED",
      targetType: "ticket_category",
      targetId: categoryId,
      before,
      after: d
    });
    broadcastEventUpdate(db, eventId);
    res.json({ category: db.prepare("SELECT * FROM ticket_categories WHERE id = ?").get(categoryId) });
  });
  router.get("/events/:eventId/guest-lists", requireAuth, createRequireEventPermission(db, "guest:view"), (req, res) => {
    const lists = db.prepare(`
        SELECT gl.*, tc.name as default_category_name,
          (SELECT COUNT(*) FROM guest_list_memberships glm WHERE glm.guest_list_id = gl.id) as guest_count
        FROM guest_lists gl
        LEFT JOIN ticket_categories tc ON tc.id = gl.default_category_id
        WHERE gl.event_id = ?
        ORDER BY gl.created_at ASC
      `).all(req.params.eventId);
    res.json({ guestLists: lists });
  });
  router.post("/events/:eventId/guest-lists", requireAuth, createRequireEventPermission(db, "guest:create"), (req, res) => {
    const schema = z3.object({
      name: z3.string().min(2).max(120),
      description: z3.string().max(400).optional(),
      defaultCategoryId: z3.string().nullable().optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10E1\u10D8\u10D8\u10E1 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8" });
    const id = generateId("gl");
    db.prepare(`INSERT INTO guest_lists (id, event_id, name, description, default_category_id) VALUES (?, ?, ?, ?, ?)`).run(
      id,
      req.params.eventId,
      parsed.data.name,
      parsed.data.description || "",
      parsed.data.defaultCategoryId ?? null
    );
    res.status(201).json({ guestList: db.prepare("SELECT * FROM guest_lists WHERE id = ?").get(id) });
  });
  router.get("/events/:eventId/guests", requireAuth, createRequireEventPermission(db, "guest:view"), (req, res) => {
    const { eventId } = req.params;
    const q = normalizeSearchText(String(req.query.q || ""));
    const listId = String(req.query.listId || "");
    const vipOnly = req.query.vipOnly === "true";
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(200, Math.max(10, Number(req.query.pageSize || 50)));
    const offset = (page - 1) * pageSize;
    const canSeePii = hasPermission(
      req.eventRole.roleCode,
      "guest:view_pii",
      req.eventRole.customGrants,
      req.eventRole.customRevokes
    );
    const whereParts = ["g.event_id = ?"];
    const params = [eventId];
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
    const whereClause = whereParts.join(" AND ");
    const countRow = db.prepare(`
        SELECT COUNT(DISTINCT g.id) as total
        FROM guests g
        LEFT JOIN guest_list_memberships glm ON glm.guest_id = g.id
        WHERE ${whereClause}
      `).get(...params);
    const rows = db.prepare(`
        SELECT
          g.id, g.first_name, g.last_name, g.full_name,
          ${canSeePii ? "g.phone, g.email," : "'' as phone, '' as email,"}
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
      `).all(...params, pageSize, offset);
    res.json({
      guests: rows,
      total: Number(countRow.total),
      page,
      pageSize
    });
  });
  router.post("/events/:eventId/guests", requireAuth, createRequireEventPermission(db, "guest:create"), (req, res) => {
    const schema = z3.object({
      firstName: z3.string().min(1).max(100),
      lastName: z3.string().max(100).optional(),
      phone: z3.string().max(40).optional(),
      email: z3.string().max(160).optional(),
      company: z3.string().max(160).optional(),
      notes: z3.string().max(500).optional(),
      isVip: z3.boolean().optional(),
      guestListId: z3.string().nullable().optional(),
      categoryId: z3.string().nullable().optional(),
      allowedAttendees: z3.number().int().min(1).max(50).optional(),
      issueQrImmediately: z3.boolean().optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10E1\u10E2\u10E3\u10DB\u10E0\u10D8\u10E1 \u10E1\u10D0\u10EE\u10D4\u10DA\u10D8 \u10D0\u10E3\u10EA\u10D8\u10DA\u10D4\u10D1\u10D4\u10DA\u10D8\u10D0" });
    const d = parsed.data;
    const { eventId } = req.params;
    const fullName = `${d.firstName.trim()} ${(d.lastName || "").trim()}`.trim();
    const norm = normalizeSearchText(`${fullName} ${d.phone || ""} ${d.email || ""} ${d.company || ""}`);
    const duplicate = db.prepare("SELECT id, full_name FROM guests WHERE event_id = ? AND LOWER(full_name) = LOWER(?) LIMIT 1").get(eventId, fullName);
    try {
      const result = runInTransaction(db, () => {
        const guestId = generateId("gst");
        db.prepare(`
          INSERT INTO guests (
            id, organization_id, event_id, first_name, last_name, full_name,
            normalized_search, phone, email, company, notes, is_vip
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          guestId,
          req.auth.organizationId,
          eventId,
          d.firstName.trim(),
          (d.lastName || "").trim(),
          fullName,
          norm,
          d.phone || "",
          d.email || "",
          d.company || "",
          d.notes || "",
          d.isVip ? 1 : 0
        );
        let targetListId = d.guestListId || null;
        if (!targetListId) {
          const defaultList = db.prepare("SELECT id FROM guest_lists WHERE event_id = ? LIMIT 1").get(eventId);
          targetListId = defaultList?.id ?? null;
        }
        if (targetListId) {
          db.prepare(`
            INSERT INTO guest_list_memberships (id, guest_list_id, guest_id, category_id, allowed_attendees, notes, added_by)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(
            generateId("glm"),
            targetListId,
            guestId,
            d.categoryId ?? null,
            d.allowedAttendees ?? 1,
            d.notes || "",
            req.auth.id
          );
        }
        let issuedPass = null;
        if (d.issueQrImmediately && d.categoryId) {
          const cat = db.prepare("SELECT * FROM ticket_categories WHERE id = ? AND event_id = ?").get(d.categoryId, eventId);
          if (!cat) throw new CheckinError(404, "CATEGORY_NOT_FOUND", "\u10D1\u10D8\u10DA\u10D4\u10D7\u10D8\u10E1 \u10D9\u10D0\u10E2\u10D4\u10D2\u10DD\u10E0\u10D8\u10D0 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0");
          const activeCnt = db.prepare(`SELECT COUNT(*) as cnt FROM passes WHERE category_id = ? AND status = 'active'`).get(d.categoryId).cnt;
          if (activeCnt + 1 > Number(cat.total_quantity)) {
            throw new CheckinError(409, "INSUFFICIENT_INVENTORY", "\u10D0\u10DB \u10D9\u10D0\u10E2\u10D4\u10D2\u10DD\u10E0\u10D8\u10D0\u10E8\u10D8 \u10D7\u10D0\u10D5\u10D8\u10E1\u10E3\u10E4\u10D0\u10DA\u10D8 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D4\u10D1\u10D8 \u10D0\u10DB\u10DD\u10EC\u10E3\u10E0\u10E3\u10DA\u10D8\u10D0");
          }
          const passId = generateId("pass");
          const ticketNo = `EF-${Date.now().toString(36).toUpperCase().slice(-4)}${Math.floor(1e3 + Math.random() * 9e3)}`;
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
            allowed > 1 ? "group_invitation" : "named_invitation",
            allowed,
            cat.allow_reentry === 1 ? 1 : 0,
            cat.template_id ? String(cat.template_id) : null,
            req.auth.id
          );
          const qr = createQrCredentialPayload(eventId, passId);
          db.prepare(`
            INSERT INTO qr_credentials (id, pass_id, event_id, token_hash, token_ciphertext, token_prefix, is_active)
            VALUES (?, ?, ?, ?, ?, ?, 1)
          `).run(generateId("qr"), passId, eventId, qr.tokenHash, qr.tokenCiphertext, qr.tokenPrefix);
          db.prepare(`
            UPDATE ticket_categories
            SET issued_quantity = (SELECT COUNT(*) FROM passes WHERE category_id = ? AND status = 'active')
            WHERE id = ?
          `).run(d.categoryId, d.categoryId);
          issuedPass = { id: passId, ticketNumber: ticketNo };
        }
        writeAuditLog(db, {
          organizationId: req.auth.organizationId,
          eventId,
          actorUserId: req.auth.id,
          action: "GUEST_CREATED",
          targetType: "guest",
          targetId: guestId,
          after: { fullName, issuedPass }
        });
        return { guestId, issuedPass };
      });
      broadcastEventUpdate(db, eventId);
      res.status(201).json({
        ...result,
        duplicateWarning: duplicate ? `\u10DB\u10E1\u10D2\u10D0\u10D5\u10E1\u10D8 \u10E1\u10D0\u10EE\u10D4\u10DA\u10D8\u10D7 \u10E1\u10E2\u10E3\u10DB\u10D0\u10E0\u10D8 \u10E3\u10D9\u10D5\u10D4 \u10E1\u10D8\u10D0\u10E8\u10D8\u10D0: ${duplicate.full_name}` : null
      });
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });
  router.patch("/events/:eventId/guests/:guestId", requireAuth, createRequireEventPermission(db, "guest:edit"), (req, res) => {
    const schema = z3.object({
      firstName: z3.string().min(1).optional(),
      lastName: z3.string().optional(),
      phone: z3.string().optional(),
      email: z3.string().optional(),
      company: z3.string().optional(),
      notes: z3.string().optional(),
      isVip: z3.boolean().optional(),
      guestListId: z3.string().optional(),
      allowedAttendees: z3.number().int().min(1).max(50).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8" });
    const { eventId, guestId } = req.params;
    const existing = db.prepare("SELECT * FROM guests WHERE id = ? AND event_id = ?").get(guestId, eventId);
    if (!existing) return res.status(404).json({ error: "\u10E1\u10E2\u10E3\u10DB\u10D0\u10E0\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0" });
    const d = parsed.data;
    const first = d.firstName ?? String(existing.first_name);
    const last = d.lastName ?? String(existing.last_name);
    const fullName = `${first} ${last}`.trim();
    const phone = d.phone ?? String(existing.phone || "");
    const email = d.email ?? String(existing.email || "");
    const company = d.company ?? String(existing.company || "");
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
      d.notes ?? String(existing.notes || ""),
      d.isVip === void 0 ? Number(existing.is_vip) : d.isVip ? 1 : 0,
      guestId,
      eventId
    );
    if (d.guestListId) {
      db.prepare("DELETE FROM guest_list_memberships WHERE guest_id = ?").run(guestId);
      db.prepare(`INSERT INTO guest_list_memberships (id, guest_list_id, guest_id, allowed_attendees, added_by) VALUES (?, ?, ?, ?, ?)`).run(
        generateId("glm"),
        d.guestListId,
        guestId,
        d.allowedAttendees ?? 1,
        req.auth.id
      );
    } else if (d.allowedAttendees) {
      db.prepare("UPDATE guest_list_memberships SET allowed_attendees = ? WHERE guest_id = ?").run(d.allowedAttendees, guestId);
    }
    res.json({ ok: true });
  });
  router.delete("/events/:eventId/guests/:guestId", requireAuth, createRequireEventPermission(db, "guest:delete"), (req, res) => {
    const { eventId, guestId } = req.params;
    const existing = db.prepare("SELECT full_name FROM guests WHERE id = ? AND event_id = ?").get(guestId, eventId);
    if (!existing) return res.status(404).json({ error: "\u10E1\u10E2\u10E3\u10DB\u10D0\u10E0\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0" });
    db.prepare("DELETE FROM guests WHERE id = ? AND event_id = ?").run(guestId, eventId);
    writeAuditLog(db, {
      organizationId: req.auth.organizationId,
      eventId,
      actorUserId: req.auth.id,
      action: "GUEST_DELETED",
      targetType: "guest",
      targetId: guestId,
      before: existing
    });
    res.json({ ok: true });
  });
  router.post("/events/:eventId/guests/bulk-delete", requireAuth, createRequireEventPermission(db, "guest:delete"), (req, res) => {
    const schema = z3.object({ guestIds: z3.array(z3.string()).min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10D8\u10E0\u10E9\u10D8\u10D4\u10D7 \u10E1\u10E2\u10E3\u10DB\u10E0\u10D4\u10D1\u10D8" });
    const { eventId } = req.params;
    runInTransaction(db, () => {
      const del = db.prepare("DELETE FROM guests WHERE id = ? AND event_id = ?");
      for (const id of parsed.data.guestIds) {
        del.run(id, eventId);
      }
    });
    res.json({ ok: true, deletedCount: parsed.data.guestIds.length });
  });
  router.post("/events/:eventId/guests/import", requireAuth, createRequireEventPermission(db, "guest:import"), (req, res) => {
    const schema = z3.object({
      guestListId: z3.string().nullable().optional(),
      defaultCategoryId: z3.string().nullable().optional(),
      rows: z3.array(
        z3.object({
          firstName: z3.string().min(1),
          lastName: z3.string().optional(),
          phone: z3.string().optional(),
          email: z3.string().optional(),
          company: z3.string().optional(),
          notes: z3.string().optional(),
          isVip: z3.boolean().optional(),
          allowedAttendees: z3.number().int().min(1).max(50).optional()
        })
      ).min(1).max(5e3)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D8\u10DB\u10DE\u10DD\u10E0\u10E2\u10D8\u10E1 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8 \u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8\u10D0" });
    const { eventId } = req.params;
    let targetListId = parsed.data.guestListId ?? null;
    if (!targetListId) {
      const def = db.prepare("SELECT id FROM guest_lists WHERE event_id = ? LIMIT 1").get(eventId);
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
        const gid = generateId("gst");
        const full = `${r.firstName.trim()} ${(r.lastName || "").trim()}`.trim();
        insGuest.run(
          gid,
          req.auth.organizationId,
          eventId,
          r.firstName.trim(),
          (r.lastName || "").trim(),
          full,
          normalizeSearchText(`${full} ${r.phone || ""} ${r.email || ""} ${r.company || ""}`),
          r.phone || "",
          r.email || "",
          r.company || "",
          r.notes || "",
          r.isVip ? 1 : 0
        );
        if (targetListId) {
          insMem.run(
            generateId("glm"),
            targetListId,
            gid,
            parsed.data.defaultCategoryId ?? null,
            r.allowedAttendees ?? 1,
            r.notes || "",
            req.auth.id
          );
        }
        imported++;
      }
      writeAuditLog(db, {
        organizationId: req.auth.organizationId,
        eventId,
        actorUserId: req.auth.id,
        action: "GUESTS_IMPORTED",
        targetType: "event",
        targetId: eventId,
        after: { importedCount: imported }
      });
    });
    res.status(201).json({ importedCount: imported });
  });
  router.get("/events/:eventId/passes", requireAuth, createRequireEventPermission(db, "pass:view"), (req, res) => {
    const passes = db.prepare(`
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
      `).all(req.params.eventId);
    res.json({ passes });
  });
  router.post("/events/:eventId/passes/batch", requireAuth, createRequireEventPermission(db, "pass:issue"), (req, res) => {
    const schema = z3.object({
      categoryId: z3.string(),
      quantity: z3.number().int().min(1).max(2e3),
      allowedAdmissionsPerPass: z3.number().int().min(1).max(50).default(1),
      passType: z3.enum(["unnamed_ticket", "named_invitation", "group_invitation", "staff_pass"]).default("unnamed_ticket"),
      templateId: z3.string().nullable().optional(),
      batchName: z3.string().min(1).max(120).optional(),
      guestIds: z3.array(z3.string()).optional(),
      notes: z3.string().max(400).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D4\u10D1\u10D8\u10E1 \u10DE\u10D0\u10E0\u10E2\u10D8\u10D8\u10E1 \u10DE\u10D0\u10E0\u10D0\u10DB\u10D4\u10E2\u10E0\u10D4\u10D1\u10D8" });
    try {
      const result = issuePassBatchTransaction(db, {
        organizationId: req.auth.organizationId,
        eventId: req.params.eventId,
        categoryId: parsed.data.categoryId,
        quantity: parsed.data.quantity,
        allowedAdmissionsPerPass: parsed.data.allowedAdmissionsPerPass,
        passType: parsed.data.passType,
        templateId: parsed.data.templateId,
        batchName: parsed.data.batchName || `Batch ${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}`,
        actorUserId: req.auth.id,
        guestIds: parsed.data.guestIds,
        notes: parsed.data.notes
      });
      broadcastEventUpdate(db, req.params.eventId);
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });
  router.post("/events/:eventId/passes/issue-bundle", requireAuth, createRequireEventPermission(db, "pass:issue"), async (req, res) => {
    const schema = z3.object({
      categoryId: z3.string().min(1),
      recipientName: z3.string().max(160).optional(),
      recipientPhone: z3.string().max(60).optional(),
      guestListId: z3.string().nullable().optional(),
      quantity: z3.number().int().min(1).max(100),
      issueMode: z3.enum(["individual", "group"]).default("individual"),
      templateId: z3.string().nullable().optional(),
      isVip: z3.boolean().optional(),
      notes: z3.string().max(400).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D4\u10D1\u10D8\u10E1 \u10DE\u10D0\u10E0\u10D0\u10DB\u10D4\u10E2\u10E0\u10D4\u10D1\u10D8" });
    const { eventId } = req.params;
    const d = parsed.data;
    const trimmedName = (d.recipientName || "").trim();
    try {
      let guestId = null;
      let guestRecord;
      if (trimmedName) {
        const parts = trimmedName.split(/\s+/);
        const firstName = parts[0] || trimmedName;
        const lastName = parts.slice(1).join(" ");
        const phone = (d.recipientPhone || "").trim();
        const catRow = db.prepare("SELECT name FROM ticket_categories WHERE id = ? AND event_id = ?").get(d.categoryId, eventId);
        const isVipGuest = d.isVip ?? Boolean(catRow?.name.toLowerCase().includes("vip"));
        let listId = d.guestListId || null;
        if (!listId) {
          const matchedList = db.prepare(
            isVipGuest ? `SELECT id FROM guest_lists WHERE event_id = ? ORDER BY CASE WHEN LOWER(name) LIKE '%vip%' THEN 0 ELSE 1 END, created_at ASC LIMIT 1` : `SELECT id FROM guest_lists WHERE event_id = ? ORDER BY CASE WHEN LOWER(name) LIKE '%main%' THEN 0 ELSE 1 END, created_at ASC LIMIT 1`
          ).get(eventId);
          listId = matchedList?.id || null;
          if (!listId) {
            listId = generateId("gl");
            db.prepare(
              `INSERT INTO guest_lists (id, event_id, name, description, default_category_id) VALUES (?, ?, 'Main Guest List', '\u10EB\u10D8\u10E0\u10D8\u10D7\u10D0\u10D3\u10D8 \u10E1\u10D8\u10D0', ?)`
            ).run(listId, eventId, d.categoryId);
          }
        }
        guestId = generateId("gst");
        db.prepare(`
          INSERT INTO guests (
            id, organization_id, event_id, first_name, last_name, full_name,
            normalized_search, phone, email, company, notes, is_vip
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?)
        `).run(
          guestId,
          req.auth.organizationId,
          eventId,
          firstName,
          lastName,
          trimmedName,
          normalizeSearchText(`${trimmedName} ${phone}`),
          phone,
          d.notes || "",
          isVipGuest ? 1 : 0
        );
        if (listId) {
          db.prepare(`
            INSERT INTO guest_list_memberships (
              id, guest_list_id, guest_id, category_id, allowed_attendees, notes, added_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(
            generateId("glm"),
            listId,
            guestId,
            d.categoryId,
            d.quantity,
            d.notes || "",
            req.auth.id
          );
        }
        guestRecord = db.prepare("SELECT * FROM guests WHERE id = ?").get(guestId);
      }
      const batchQty = d.issueMode === "group" ? 1 : d.quantity;
      const admissionsPerPass = d.issueMode === "group" ? d.quantity : 1;
      const passType = d.issueMode === "group" ? "group_invitation" : trimmedName ? "named_invitation" : "unnamed_ticket";
      const guestIds = guestId ? Array.from({ length: batchQty }, () => guestId) : void 0;
      const batchResult = issuePassBatchTransaction(db, {
        organizationId: req.auth.organizationId,
        eventId,
        categoryId: d.categoryId,
        quantity: batchQty,
        allowedAdmissionsPerPass: admissionsPerPass,
        passType,
        templateId: d.templateId,
        batchName: trimmedName ? `${trimmedName} (${d.quantity})` : `Bundle (${d.quantity})`,
        actorUserId: req.auth.id,
        guestIds,
        notes: d.notes
      });
      const items = [];
      for (const created of batchResult.passes) {
        const passRow = db.prepare(`
            SELECT p.*, tc.name as category_name, g.full_name as guest_name, e.name as event_name, e.start_at, e.venue_name
            FROM passes p
            JOIN ticket_categories tc ON tc.id = p.category_id
            JOIN events e ON e.id = p.event_id
            LEFT JOIN guests g ON g.id = p.guest_id
            WHERE p.id = ? AND p.event_id = ?
          `).get(created.id, eventId);
        if (!passRow) continue;
        const rawToken = getAuthorizedPassQrToken(db, created.id, eventId);
        if (!rawToken) continue;
        const qrDataUrl = await QRCode2.toDataURL(rawToken, {
          errorCorrectionLevel: "H",
          margin: 2,
          width: 440
        });
        items.push({ pass: passRow, qrDataUrl, qrToken: rawToken });
      }
      broadcastEventUpdate(db, eventId);
      res.status(201).json({
        guest: guestRecord || null,
        issuedCount: items.length,
        items
      });
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });
  router.post("/events/:eventId/passes/:passId/revoke", requireAuth, createRequireEventPermission(db, "pass:revoke"), (req, res) => {
    const reason = String(req.body?.reason || "\u10D2\u10D0\u10E3\u10E5\u10DB\u10D4\u10D1\u10E3\u10DA\u10D8\u10D0");
    try {
      const result = revokePassTransaction(db, {
        organizationId: req.auth.organizationId,
        eventId: req.params.eventId,
        passId: req.params.passId,
        actorUserId: req.auth.id,
        reason
      });
      broadcastEventUpdate(db, req.params.eventId);
      res.json(result);
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });
  router.post("/events/:eventId/passes/:passId/reissue", requireAuth, createRequireEventPermission(db, "pass:issue"), (req, res) => {
    try {
      const result = reissuePassQrTransaction(db, {
        organizationId: req.auth.organizationId,
        eventId: req.params.eventId,
        passId: req.params.passId,
        actorUserId: req.auth.id
      });
      broadcastEventUpdate(db, req.params.eventId);
      res.json(result);
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });
  router.post("/events/:eventId/passes/:passId/assign-guest", requireAuth, createRequireEventPermission(db, "pass:issue"), (req, res) => {
    const schema = z3.object({ guestId: z3.string() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10DB\u10D8\u10E3\u10D7\u10D8\u10D7\u10D4\u10D7 \u10E1\u10E2\u10E3\u10DB\u10D0\u10E0\u10D8" });
    const { eventId, passId } = req.params;
    const upd = db.prepare("UPDATE passes SET guest_id = ? WHERE id = ? AND event_id = ?").run(parsed.data.guestId, passId, eventId);
    if (upd.changes === 0) return res.status(404).json({ error: "\u10D1\u10D8\u10DA\u10D4\u10D7\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0" });
    writeAuditLog(db, {
      organizationId: req.auth.organizationId,
      eventId,
      actorUserId: req.auth.id,
      action: "PASS_ASSIGNED_TO_GUEST",
      targetType: "pass",
      targetId: passId,
      after: { guestId: parsed.data.guestId }
    });
    res.json({ ok: true });
  });
  router.post("/events/:eventId/passes/:passId/zone-exception", requireAuth, createRequireEventPermission(db, "access:manage"), (req, res) => {
    const schema = z3.object({ zoneId: z3.string(), allowed: z3.boolean() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10D6\u10DD\u10DC\u10D8\u10E1 \u10DE\u10D0\u10E0\u10D0\u10DB\u10D4\u10E2\u10E0\u10D8" });
    db.prepare(`
      INSERT INTO pass_access_permissions (id, pass_id, zone_id, allowed)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(pass_id, zone_id) DO UPDATE SET allowed = excluded.allowed
    `).run(generateId("pap"), req.params.passId, parsed.data.zoneId, parsed.data.allowed ? 1 : 0);
    res.json({ ok: true });
  });
  router.get("/events/:eventId/passes/:passId/qr", requireAuth, createRequireEventPermission(db, "pass:issue"), async (req, res) => {
    const { eventId, passId } = req.params;
    const pass = db.prepare(`
        SELECT p.*, tc.name as category_name, g.full_name as guest_name, e.name as event_name, e.start_at, e.venue_name
        FROM passes p
        JOIN ticket_categories tc ON tc.id = p.category_id
        JOIN events e ON e.id = p.event_id
        LEFT JOIN guests g ON g.id = p.guest_id
        WHERE p.id = ? AND p.event_id = ?
      `).get(passId, eventId);
    if (!pass) return res.status(404).json({ error: "\u10D1\u10D8\u10DA\u10D4\u10D7\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0" });
    const rawToken = getAuthorizedPassQrToken(db, passId, eventId);
    if (!rawToken) return res.status(404).json({ error: "\u10D0\u10E5\u10E2\u10D8\u10E3\u10E0\u10D8 QR \u10D9\u10DD\u10D3\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0" });
    const dataUrl = await QRCode2.toDataURL(rawToken, {
      errorCorrectionLevel: "H",
      margin: 2,
      width: 512,
      color: { dark: "#000000", light: "#FFFFFF" }
    });
    res.json({
      pass,
      qrToken: rawToken,
      qrDataUrl: dataUrl
    });
  });
  router.post("/events/:eventId/passes/bulk-qr", requireAuth, createRequireEventPermission(db, "pass:issue"), async (req, res) => {
    const schema = z3.object({ passIds: z3.array(z3.string()).min(1).max(300) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10D8\u10E0\u10E9\u10D8\u10D4\u10D7 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D4\u10D1\u10D8" });
    const { eventId } = req.params;
    const items = [];
    for (const passId of parsed.data.passIds) {
      const pass = db.prepare(`
          SELECT p.*, tc.name as category_name, g.full_name as guest_name, e.name as event_name, e.start_at, e.venue_name
          FROM passes p
          JOIN ticket_categories tc ON tc.id = p.category_id
          JOIN events e ON e.id = p.event_id
          LEFT JOIN guests g ON g.id = p.guest_id
          WHERE p.id = ? AND p.event_id = ?
        `).get(passId, eventId);
      if (!pass) continue;
      const rawToken = getAuthorizedPassQrToken(db, passId, eventId);
      if (!rawToken) continue;
      const qrDataUrl = await QRCode2.toDataURL(rawToken, { errorCorrectionLevel: "H", margin: 2, width: 420 });
      items.push({ pass, qrDataUrl });
    }
    res.json({ items });
  });
  router.get("/events/:eventId/templates", requireAuth, createRequireEventPermission(db, "template:view"), (req, res) => {
    const templates = db.prepare("SELECT * FROM invitation_templates WHERE organization_id = ? AND (event_id = ? OR event_id IS NULL) ORDER BY created_at DESC").all(req.auth.organizationId, req.params.eventId);
    const withElements = templates.map((t) => ({
      ...t,
      elements: db.prepare("SELECT * FROM template_elements WHERE template_id = ? ORDER BY z_index ASC").all(String(t.id))
    }));
    res.json({ templates: withElements });
  });
  router.post("/events/:eventId/templates/restore-defaults", requireAuth, createRequireEventPermission(db, "template:manage"), (req, res) => {
    const ev = db.prepare("SELECT id, organization_id, name, venue_name, start_at, has_vip FROM events WHERE id = ?").get(req.params.eventId);
    if (!ev) return res.status(404).json({ error: "\u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D0 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0" });
    runInTransaction(db, () => {
      insertPresetTemplatesForEvent(db, {
        organizationId: ev.organization_id,
        eventId: ev.id,
        eventName: ev.name,
        venueName: ev.venue_name,
        startAt: ev.start_at,
        hasVip: ev.has_vip !== 0,
        createdBy: req.auth.id
      });
    });
    const templates = db.prepare("SELECT * FROM invitation_templates WHERE organization_id = ? AND (event_id = ? OR event_id IS NULL) ORDER BY created_at DESC").all(req.auth.organizationId, req.params.eventId);
    const withElements = templates.map((t) => ({
      ...t,
      elements: db.prepare("SELECT * FROM template_elements WHERE template_id = ? ORDER BY z_index ASC").all(String(t.id))
    }));
    res.status(201).json({ templates: withElements });
  });
  const elementSchema = z3.object({
    id: z3.string().optional(),
    elementType: z3.enum(["qr", "placeholder", "text"]),
    placeholderKey: z3.string().max(64).optional(),
    textContent: z3.string().max(300).optional(),
    x: z3.number(),
    y: z3.number(),
    width: z3.number().min(20),
    height: z3.number().min(20),
    fontFamily: z3.string().optional(),
    fontSize: z3.number().int().min(8).max(140).optional(),
    fontWeight: z3.string().optional(),
    color: z3.string().optional(),
    align: z3.enum(["left", "center", "right"]).optional(),
    zIndex: z3.number().int().optional()
  });
  router.post("/events/:eventId/templates", requireAuth, createRequireEventPermission(db, "template:manage"), (req, res) => {
    const schema = z3.object({
      name: z3.string().min(1).max(120),
      orientation: z3.enum(["portrait", "landscape"]).default("portrait"),
      width: z3.number().int().min(300).max(4e3).default(900),
      height: z3.number().int().min(300).max(4e3).default(1200),
      backgroundUrl: z3.string().max(5e6).optional(),
      backgroundColor: z3.string().optional(),
      elements: z3.array(elementSchema).default([])
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10E8\u10D0\u10D1\u10DA\u10DD\u10DC\u10D8\u10E1 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8 \u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8\u10D0" });
    const d = parsed.data;
    const tplId = generateId("tpl");
    runInTransaction(db, () => {
      db.prepare(`
        INSERT INTO invitation_templates (
          id, organization_id, event_id, name, orientation, width, height, background_url, background_color, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        tplId,
        req.auth.organizationId,
        req.params.eventId,
        d.name,
        d.orientation,
        d.width,
        d.height,
        d.backgroundUrl || "",
        d.backgroundColor || "#111827",
        req.auth.id
      );
      const insEl = db.prepare(`
        INSERT INTO template_elements (
          id, template_id, element_type, placeholder_key, text_content,
          x, y, width, height, font_family, font_size, font_weight, color, align, z_index
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      d.elements.forEach((el, idx) => {
        insEl.run(
          generateId("el"),
          tplId,
          el.elementType,
          el.placeholderKey || "",
          el.textContent || "",
          el.x,
          el.y,
          el.width,
          el.height,
          el.fontFamily || "Plus Jakarta Sans",
          el.fontSize || 28,
          el.fontWeight || "600",
          el.color || "#FFFFFF",
          el.align || "center",
          el.zIndex ?? idx + 1
        );
      });
    });
    const created = db.prepare("SELECT * FROM invitation_templates WHERE id = ?").get(tplId);
    const elements = db.prepare("SELECT * FROM template_elements WHERE template_id = ? ORDER BY z_index ASC").all(tplId);
    res.status(201).json({ template: { ...created, elements } });
  });
  router.patch("/events/:eventId/templates/:templateId", requireAuth, createRequireEventPermission(db, "template:manage"), (req, res) => {
    const schema = z3.object({
      name: z3.string().min(1).max(120).optional(),
      orientation: z3.enum(["portrait", "landscape"]).optional(),
      width: z3.number().int().min(300).max(4e3).optional(),
      height: z3.number().int().min(300).max(4e3).optional(),
      backgroundUrl: z3.string().max(5e6).optional(),
      backgroundColor: z3.string().optional(),
      elements: z3.array(elementSchema).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10E8\u10D0\u10D1\u10DA\u10DD\u10DC\u10D8\u10E1 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8 \u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8\u10D0" });
    const { templateId } = req.params;
    const existing = db.prepare("SELECT * FROM invitation_templates WHERE id = ?").get(templateId);
    if (!existing) return res.status(404).json({ error: "\u10E8\u10D0\u10D1\u10DA\u10DD\u10DC\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0" });
    const d = parsed.data;
    runInTransaction(db, () => {
      if (d.name !== void 0) db.prepare(`UPDATE invitation_templates SET name = ?, updated_at = datetime('now') WHERE id = ?`).run(d.name, templateId);
      if (d.orientation !== void 0) db.prepare(`UPDATE invitation_templates SET orientation = ?, updated_at = datetime('now') WHERE id = ?`).run(d.orientation, templateId);
      if (d.width !== void 0) db.prepare(`UPDATE invitation_templates SET width = ?, updated_at = datetime('now') WHERE id = ?`).run(d.width, templateId);
      if (d.height !== void 0) db.prepare(`UPDATE invitation_templates SET height = ?, updated_at = datetime('now') WHERE id = ?`).run(d.height, templateId);
      if (d.backgroundUrl !== void 0) db.prepare(`UPDATE invitation_templates SET background_url = ?, updated_at = datetime('now') WHERE id = ?`).run(d.backgroundUrl, templateId);
      if (d.backgroundColor !== void 0) db.prepare(`UPDATE invitation_templates SET background_color = ?, updated_at = datetime('now') WHERE id = ?`).run(d.backgroundColor, templateId);
      if (d.elements) {
        db.prepare("DELETE FROM template_elements WHERE template_id = ?").run(templateId);
        const insEl = db.prepare(`
          INSERT INTO template_elements (
            id, template_id, element_type, placeholder_key, text_content,
            x, y, width, height, font_family, font_size, font_weight, color, align, z_index
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        d.elements.forEach((el, idx) => {
          insEl.run(
            generateId("el"),
            templateId,
            el.elementType,
            el.placeholderKey || "",
            el.textContent || "",
            el.x,
            el.y,
            el.width,
            el.height,
            el.fontFamily || "Plus Jakarta Sans",
            el.fontSize || 28,
            el.fontWeight || "600",
            el.color || "#FFFFFF",
            el.align || "center",
            el.zIndex ?? idx + 1
          );
        });
      }
    });
    const updated = db.prepare("SELECT * FROM invitation_templates WHERE id = ?").get(templateId);
    const elements = db.prepare("SELECT * FROM template_elements WHERE template_id = ? ORDER BY z_index ASC").all(templateId);
    res.json({ template: { ...updated, elements } });
  });
  router.post("/events/:eventId/templates/:templateId/duplicate", requireAuth, createRequireEventPermission(db, "template:manage"), (req, res) => {
    const src = db.prepare("SELECT * FROM invitation_templates WHERE id = ?").get(req.params.templateId);
    if (!src) return res.status(404).json({ error: "\u10E8\u10D0\u10D1\u10DA\u10DD\u10DC\u10D8 \u10D5\u10D4\u10E0 \u10DB\u10DD\u10D8\u10EB\u10D4\u10D1\u10DC\u10D0" });
    const elements = db.prepare("SELECT * FROM template_elements WHERE template_id = ?").all(String(src.id));
    const newId = generateId("tpl");
    runInTransaction(db, () => {
      db.prepare(`
        INSERT INTO invitation_templates (
          id, organization_id, event_id, name, orientation, width, height, background_url, background_color, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        newId,
        req.auth.organizationId,
        req.params.eventId,
        `${String(src.name)} (\u10D0\u10E1\u10DA\u10D8)`,
        String(src.orientation),
        Number(src.width),
        Number(src.height),
        src.background_url ? String(src.background_url) : null,
        String(src.background_color),
        req.auth.id
      );
      const insEl = db.prepare(`
        INSERT INTO template_elements (
          id, template_id, element_type, placeholder_key, text_content,
          x, y, width, height, font_family, font_size, font_weight, color, align, z_index
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const el of elements) {
        insEl.run(
          generateId("el"),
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
  router.post("/events/:eventId/invitation-artifacts", requireAuth, createRequireEventPermission(db, "pass:issue"), (req, res) => {
    const schema = z3.object({
      passIds: z3.array(z3.string()).min(1),
      templateId: z3.string().nullable().optional(),
      format: z3.enum(["png", "pdf", "zip"])
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8" });
    runInTransaction(db, () => {
      const ins = db.prepare(`INSERT INTO invitation_artifacts (id, event_id, pass_id, template_id, format, generated_by) VALUES (?, ?, ?, ?, ?, ?)`);
      for (const pid of parsed.data.passIds) {
        ins.run(generateId("art"), req.params.eventId, pid, parsed.data.templateId ?? null, parsed.data.format, req.auth.id);
      }
    });
    res.status(201).json({ ok: true, count: parsed.data.passIds.length });
  });
  router.post("/events/:eventId/checkin/verify", requireAuth, (req, res, next) => {
    const isZone = Boolean(req.body?.isZoneCheckpoint);
    return createRequireEventPermission(db, isZone ? "checkin:zone_scan" : "checkin:scan")(req, res, next);
  }, (req, res) => {
    const schema = z3.object({
      code: z3.string().min(1),
      gateId: z3.string().nullable().optional(),
      zoneId: z3.string().nullable().optional(),
      isZoneCheckpoint: z3.boolean().optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D9\u10DD\u10D3\u10D8 \u10EA\u10D0\u10E0\u10D8\u10D4\u10DA\u10D8\u10D0" });
    const result = verifyQrForEvent(db, {
      eventId: req.params.eventId,
      code: parsed.data.code,
      gateId: parsed.data.gateId ?? null,
      zoneId: parsed.data.zoneId ?? null,
      operatorUserId: req.auth.id,
      isZoneCheckpoint: parsed.data.isZoneCheckpoint
    });
    res.json(result);
  });
  router.post("/events/:eventId/checkin/admit", requireAuth, (req, res, next) => {
    const isZone = Boolean(req.body?.isZoneCheckpoint);
    return createRequireEventPermission(db, isZone ? "checkin:zone_scan" : "checkin:scan")(req, res, next);
  }, (req, res) => {
    const schema = z3.object({
      passId: z3.string().min(1),
      gateId: z3.string().nullable().optional(),
      zoneId: z3.string().nullable().optional(),
      method: z3.enum(["qr", "manual"]).default("qr"),
      peopleCount: z3.number().int().min(1).max(50).default(1),
      idempotencyKey: z3.string().min(4).max(120),
      isZoneCheckpoint: z3.boolean().optional(),
      isReentry: z3.boolean().optional(),
      zoneDirection: z3.enum(["entry", "exit"]).optional(),
      notes: z3.string().max(400).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10E8\u10D4\u10E1\u10D5\u10DA\u10D8\u10E1 \u10DB\u10DD\u10D7\u10EE\u10DD\u10D5\u10DC\u10D0" });
    try {
      const result = admitPassTransaction(db, {
        eventId: req.params.eventId,
        passId: parsed.data.passId,
        operatorUserId: req.auth.id,
        gateId: parsed.data.gateId ?? null,
        zoneId: parsed.data.zoneId ?? null,
        method: parsed.data.method,
        peopleCount: parsed.data.peopleCount,
        idempotencyKey: parsed.data.idempotencyKey,
        isZoneCheckpoint: parsed.data.isZoneCheckpoint,
        isReentry: parsed.data.isReentry,
        zoneDirection: parsed.data.zoneDirection,
        notes: parsed.data.notes
      });
      broadcastEventUpdate(db, req.params.eventId);
      res.json(result);
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });
  router.post("/events/:eventId/checkin/manual-guest", requireAuth, createRequireEventPermission(db, "checkin:manual"), (req, res) => {
    const schema = z3.object({
      guestId: z3.string().min(1),
      gateId: z3.string().nullable().optional(),
      zoneId: z3.string().nullable().optional(),
      peopleCount: z3.number().int().min(1).max(50).default(1),
      idempotencyKey: z3.string().min(4).max(120),
      notes: z3.string().max(400).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10D0\u10E0\u10D0\u10E1\u10EC\u10DD\u10E0\u10D8 \u10DB\u10DD\u10DC\u10D0\u10EA\u10D4\u10DB\u10D4\u10D1\u10D8" });
    try {
      const result = admitGuestWithoutQrTransaction(db, {
        eventId: req.params.eventId,
        guestId: parsed.data.guestId,
        operatorUserId: req.auth.id,
        gateId: parsed.data.gateId ?? null,
        zoneId: parsed.data.zoneId ?? null,
        peopleCount: parsed.data.peopleCount,
        idempotencyKey: parsed.data.idempotencyKey,
        notes: parsed.data.notes
      });
      broadcastEventUpdate(db, req.params.eventId);
      res.json(result);
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });
  router.post("/events/:eventId/checkin/reverse", requireAuth, createRequireEventPermission(db, "checkin:reverse"), (req, res) => {
    const schema = z3.object({
      transactionId: z3.string().min(1),
      reason: z3.string().min(2).max(300)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "\u10DB\u10D8\u10E3\u10D7\u10D8\u10D7\u10D4\u10D7 \u10D2\u10D0\u10E3\u10E5\u10DB\u10D4\u10D1\u10D8\u10E1 \u10DB\u10D8\u10D6\u10D4\u10D6\u10D8" });
    try {
      const result = reverseAdmissionTransaction(db, {
        organizationId: req.auth.organizationId,
        eventId: req.params.eventId,
        transactionId: parsed.data.transactionId,
        operatorUserId: req.auth.id,
        reason: parsed.data.reason
      });
      broadcastEventUpdate(db, req.params.eventId);
      res.json(result);
    } catch (err) {
      if (err instanceof CheckinError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
      throw err;
    }
  });
  router.get("/events/:eventId/checkin/logs", requireAuth, createRequireEventPermission(db, "checkin:view_logs"), (req, res) => {
    const { eventId } = req.params;
    const isDoorOnly = req.eventRole.roleCode === "door_staff";
    const admissions = db.prepare(`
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
        WHERE at.event_id = ? ${isDoorOnly ? "AND at.operator_user_id = ?" : ""}
        ORDER BY at.created_at DESC
        LIMIT 300
      `).all(...isDoorOnly ? [eventId, req.auth.id] : [eventId]);
    const scanAttempts = db.prepare(`
        SELECT sa.*, eg.name as gate_name, az.name as zone_name, u.full_name as operator_name, p.ticket_number
        FROM scan_attempts sa
        LEFT JOIN entry_gates eg ON eg.id = sa.gate_id
        LEFT JOIN access_zones az ON az.id = sa.zone_id
        LEFT JOIN users u ON u.id = sa.operator_user_id
        LEFT JOIN passes p ON p.id = sa.pass_id
        WHERE sa.event_id = ? ${isDoorOnly ? "AND sa.operator_user_id = ?" : ""}
        ORDER BY sa.created_at DESC
        LIMIT 200
      `).all(...isDoorOnly ? [eventId, req.auth.id] : [eventId]);
    const zoneLogs = db.prepare(`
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
      `).all(eventId);
    res.json({ admissions, scanAttempts, zoneLogs });
  });
  router.get("/events/:eventId/audit-logs", requireAuth, createRequireEventPermission(db, "audit:view"), (req, res) => {
    const logs = db.prepare(`
        SELECT al.*, u.full_name as actor_name, u.email as actor_email
        FROM audit_logs al
        LEFT JOIN users u ON u.id = al.actor_user_id
        WHERE al.organization_id = ? AND (al.event_id = ? OR al.event_id IS NULL)
        ORDER BY al.created_at DESC
        LIMIT 300
      `).all(req.auth.organizationId, req.params.eventId);
    res.json({ auditLogs: logs });
  });
  router.get("/events/:eventId/reports", requireAuth, createRequireEventPermission(db, "report:view"), (req, res) => {
    const { eventId } = req.params;
    const stats = getEventLiveStats(db, eventId);
    const unusedInvitations = db.prepare(`
        SELECT p.id, p.ticket_number, p.allowed_admissions, p.issued_at,
               tc.name as category_name, g.full_name as guest_name, g.company as guest_company
        FROM passes p
        JOIN ticket_categories tc ON tc.id = p.category_id
        LEFT JOIN guests g ON g.id = p.guest_id
        WHERE p.event_id = ? AND p.status = 'active' AND p.used_admissions = 0
        ORDER BY p.issued_at DESC
        LIMIT 500
      `).all(eventId);
    const guestListAttendance = db.prepare(`
        SELECT gl.id, gl.name,
               COUNT(DISTINCT glm.guest_id) as total_guests,
               COUNT(DISTINCT CASE WHEN p.used_admissions > 0 THEN glm.guest_id END) as checked_in_guests
        FROM guest_lists gl
        LEFT JOIN guest_list_memberships glm ON glm.guest_list_id = gl.id
        LEFT JOIN passes p ON p.guest_id = glm.guest_id AND p.event_id = gl.event_id AND p.status = 'active'
        WHERE gl.event_id = ?
        GROUP BY gl.id
      `).all(eventId);
    res.json({ stats, unusedInvitations, guestListAttendance });
  });
  registerPublicInviteRoutes(router, db);
  registerAdminInviteRoutes(router, db, requireAuth, (eventId) => broadcastEventUpdate(db, eventId));
  registerWorkspaceRoutes(router, db, requireAuth, (eventId) => broadcastEventUpdate(db, eventId));
  return router;
}

// src/server/seed.ts
var ROLE_META = {
  super_admin: {
    ka: "\u10E1\u10E3\u10DE\u10D4\u10E0 \u10D0\u10D3\u10DB\u10D8\u10DC\u10D8",
    en: "Super Admin",
    descKa: "\u10DE\u10DA\u10D0\u10E2\u10E4\u10DD\u10E0\u10DB\u10D8\u10E1 \u10E1\u10E0\u10E3\u10DA\u10D8 \u10D0\u10D3\u10DB\u10D8\u10DC\u10D8\u10E1\u10E2\u10E0\u10D8\u10E0\u10D4\u10D1\u10D0"
  },
  org_admin: {
    ka: "\u10DD\u10E0\u10D2\u10D0\u10DC\u10D8\u10D6\u10D0\u10EA\u10D8\u10D8\u10E1 \u10D0\u10D3\u10DB\u10D8\u10DC\u10D8",
    en: "Organization Admin",
    descKa: "\u10DD\u10E0\u10D2\u10D0\u10DC\u10D8\u10D6\u10D0\u10EA\u10D8\u10D8\u10E1, \u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D4\u10D1\u10D8\u10E1\u10D0 \u10D3\u10D0 \u10D2\u10E3\u10DC\u10D3\u10D8\u10E1 \u10E1\u10E0\u10E3\u10DA\u10D8 \u10DB\u10D0\u10E0\u10D7\u10D5\u10D0"
  },
  event_manager: {
    ka: "\u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D8\u10E1 \u10DB\u10D4\u10DC\u10D4\u10EF\u10D4\u10E0\u10D8",
    en: "Event Manager",
    descKa: "\u10DB\u10D8\u10DC\u10D8\u10ED\u10D4\u10D1\u10E3\u10DA\u10D8 \u10E6\u10DD\u10DC\u10D8\u10E1\u10EB\u10D8\u10D4\u10D1\u10D4\u10D1\u10D8\u10E1, \u10D1\u10D8\u10DA\u10D4\u10D7\u10D4\u10D1\u10D8\u10E1 \u10D3\u10D0 \u10E1\u10E2\u10E3\u10DB\u10E0\u10D4\u10D1\u10D8\u10E1 \u10DB\u10D0\u10E0\u10D7\u10D5\u10D0"
  },
  ticket_manager: {
    ka: "\u10D1\u10D8\u10DA\u10D4\u10D7\u10D4\u10D1\u10D8\u10E1 / \u10DB\u10DD\u10E1\u10D0\u10EC\u10D5\u10D4\u10D5\u10D4\u10D1\u10D8\u10E1 \u10DB\u10D4\u10DC\u10D4\u10EF\u10D4\u10E0\u10D8",
    en: "Ticket / Invitation Manager",
    descKa: "\u10E1\u10E2\u10E3\u10DB\u10E0\u10D4\u10D1\u10D8\u10E1 \u10D3\u10D0\u10DB\u10D0\u10E2\u10D4\u10D1\u10D0, \u10DB\u10DD\u10E1\u10D0\u10EC\u10D5\u10D4\u10D5\u10D4\u10D1\u10D8\u10E1 \u10D2\u10D0\u10EA\u10D4\u10DB\u10D0 \u10D3\u10D0 QR \u10D2\u10D4\u10DC\u10D4\u10E0\u10D0\u10EA\u10D8\u10D0"
  },
  door_supervisor: {
    ka: "\u10D9\u10D0\u10E0\u10D8\u10E1 \u10E1\u10E3\u10DE\u10D4\u10E0\u10D5\u10D0\u10D8\u10D6\u10D4\u10E0\u10D8",
    en: "Door Supervisor",
    descKa: "\u10E8\u10D4\u10E1\u10D0\u10E1\u10D5\u10DA\u10D4\u10DA\u10D4\u10D1\u10D8\u10E1 \u10D9\u10DD\u10DC\u10E2\u10E0\u10DD\u10DA\u10D8, \u10E1\u10D9\u10D0\u10DC\u10D8\u10E0\u10D4\u10D1\u10D0 \u10D3\u10D0 \u10E8\u10D4\u10EA\u10D3\u10DD\u10DB\u10D4\u10D1\u10D8\u10E1 \u10D9\u10DD\u10E0\u10D4\u10E5\u10E2\u10D8\u10E0\u10D4\u10D1\u10D0"
  },
  door_staff: {
    ka: "\u10E1\u10D9\u10D0\u10DC\u10D4\u10E0\u10D8\u10E1 \u10DD\u10DE\u10D4\u10E0\u10D0\u10E2\u10DD\u10E0\u10D8",
    en: "Door Staff / Scanner Operator",
    descKa: "QR \u10E1\u10D9\u10D0\u10DC\u10D8\u10E0\u10D4\u10D1\u10D0 \u10D3\u10D0 \u10E1\u10E2\u10E3\u10DB\u10E0\u10D4\u10D1\u10D8\u10E1 \u10E1\u10D8\u10D8\u10D7 \u10E8\u10D4\u10E8\u10D5\u10D4\u10D1\u10D0"
  },
  vip_staff: {
    ka: "VIP / \u10D1\u10D4\u10E5\u10E1\u10D7\u10D4\u10D8\u10EF \u10DE\u10D4\u10E0\u10E1\u10DD\u10DC\u10D0\u10DA\u10D8",
    en: "VIP / Backstage Access Staff",
    descKa: "\u10D3\u10D0\u10EE\u10E3\u10E0\u10E3\u10DA \u10D6\u10DD\u10DC\u10D4\u10D1\u10E8\u10D8 \u10EC\u10D5\u10D3\u10DD\u10DB\u10D8\u10E1 \u10E8\u10D4\u10DB\u10DD\u10EC\u10DB\u10D4\u10D1\u10D0"
  },
  analyst: {
    ka: "\u10D0\u10DC\u10D0\u10DA\u10D8\u10E2\u10D8\u10D9\u10DD\u10E1\u10D8 / \u10D3\u10D0\u10DB\u10D9\u10D5\u10D8\u10E0\u10D5\u10D4\u10D1\u10D4\u10DA\u10D8",
    en: "Analyst / Viewer",
    descKa: "\u10E1\u10E2\u10D0\u10E2\u10D8\u10E1\u10E2\u10D8\u10D9\u10D8\u10E1\u10D0 \u10D3\u10D0 \u10D0\u10DC\u10D2\u10D0\u10E0\u10D8\u10E8\u10D4\u10D1\u10D8\u10E1 \u10EC\u10D0\u10D9\u10D8\u10D7\u10EE\u10D5\u10D8\u10E1 \u10E3\u10E4\u10DA\u10D4\u10D1\u10D0"
  }
};
function ensureRolesAndPermissions(db) {
  runInTransaction(db, () => {
    const upsertPerm = db.prepare(`
      INSERT INTO permissions (id, code, category, description_ka, description_en)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(code) DO NOTHING
    `);
    for (const perm of ALL_PERMISSIONS) {
      const cat = perm.split(":")[0];
      upsertPerm.run(`perm_${perm}`, perm, cat, perm, perm);
    }
    const upsertRole = db.prepare(`
      INSERT INTO roles (id, code, name_ka, name_en, description_ka, description_en, is_system)
      VALUES (?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(code) DO UPDATE SET
        name_ka = excluded.name_ka,
        name_en = excluded.name_en,
        description_ka = excluded.description_ka
    `);
    const insertRolePerm = db.prepare(`
      INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
      VALUES (?, ?)
    `);
    for (const roleCode of Object.keys(ROLE_DEFAULT_PERMISSIONS)) {
      const meta = ROLE_META[roleCode];
      const roleId = `role_${roleCode}`;
      upsertRole.run(roleId, roleCode, meta.ka, meta.en, meta.descKa, meta.en);
      for (const perm of ROLE_DEFAULT_PERMISSIONS[roleCode]) {
        insertRolePerm.run(roleId, `perm_${perm}`);
      }
    }
  });
}
async function seedDatabaseIfEmpty(db) {
  ensureRolesAndPermissions(db);
  if (process.env.ENABLE_DEMO_SEED === "false") {
    return;
  }
  const existingOrg = db.prepare("SELECT id FROM organizations LIMIT 1").get();
  if (existingOrg) {
    const appliedDesigns = db.prepare("SELECT id FROM schema_migrations WHERE id = ?").get("003_refined_designs");
    if (!appliedDesigns) {
      const evs = db.prepare("SELECT id, organization_id, name, venue_name, start_at, has_vip FROM events").all();
      runInTransaction(db, () => {
        for (const ev of evs) {
          insertPresetTemplatesForEvent(db, {
            organizationId: ev.organization_id,
            eventId: ev.id,
            eventName: ev.name,
            venueName: ev.venue_name,
            startAt: ev.start_at,
            hasVip: ev.has_vip !== 0,
            createdBy: "usr_admin"
          });
        }
        db.prepare("INSERT INTO schema_migrations (id) VALUES (?)").run("003_refined_designs");
      });
    }
    return;
  }
  const defaultPass = process.env.SEED_ADMIN_PASSWORD || "EventFlow2027!";
  const adminEmail = process.env.SEED_ADMIN_EMAIL || "admin@eventflow.ge";
  const passwordHash = await hashPassword(defaultPass);
  runInTransaction(db, () => {
    const orgId = "org_tbilisi_live";
    db.prepare(`
      INSERT INTO organizations (id, name, slug, default_language, timezone, settings_json)
      VALUES (?, ?, ?, 'ka', 'Asia/Tbilisi', ?)
    `).run(
      orgId,
      "Tbilisi Live Productions",
      "tbilisi-live",
      JSON.stringify({ allowDuplicateNameWarning: true, requireConfirmBeforeAdmit: true })
    );
    const demoUsers = [
      { id: "usr_admin", email: adminEmail, name: "\u10D2\u10D8\u10DD\u10E0\u10D2\u10D8 \u10D0\u10D3\u10DB\u10D8\u10DC\u10D0\u10E8\u10D5\u10D8\u10DA\u10D8", role: "org_admin", phone: "+995 599 10 20 30" },
      { id: "usr_manager", email: "manager@eventflow.ge", name: "\u10DB\u10D0\u10E0\u10D8\u10D0\u10DB \u10D9\u10D5\u10D0\u10E0\u10D0\u10EA\u10EE\u10D4\u10DA\u10D8\u10D0", role: "event_manager", phone: "+995 599 22 33 44" },
      { id: "usr_tickets", email: "tickets@eventflow.ge", name: "\u10E1\u10D0\u10DA\u10DD\u10DB\u10D4 \u10D1\u10D4\u10E0\u10D8\u10EB\u10D4", role: "ticket_manager", phone: "+995 577 44 55 66" },
      { id: "usr_supervisor", email: "supervisor@eventflow.ge", name: "\u10DA\u10D0\u10E8\u10D0 \u10EF\u10D0\u10D5\u10D0\u10EE\u10D8\u10E8\u10D5\u10D8\u10DA\u10D8", role: "door_supervisor", phone: "+995 595 77 88 99" },
      { id: "usr_scanner", email: "scanner@eventflow.ge", name: "\u10D7\u10DD\u10E0\u10DC\u10D8\u10D9\u10D4 \u10DB\u10D4\u10DA\u10D0\u10EB\u10D4", role: "door_staff", phone: "+995 555 11 22 33" },
      { id: "usr_vipstaff", email: "vipstaff@eventflow.ge", name: "\u10D0\u10DC\u10D0 \u10DA\u10DD\u10DB\u10D8\u10EB\u10D4", role: "vip_staff", phone: "+995 591 66 77 88" },
      { id: "usr_analyst", email: "analyst@eventflow.ge", name: "\u10DC\u10D8\u10D9\u10D0 \u10E8\u10D4\u10DC\u10D2\u10D4\u10DA\u10D8\u10D0", role: "analyst", phone: "+995 593 99 00 11" }
    ];
    const insertUser = db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, phone, is_active)
      VALUES (?, ?, ?, ?, ?, 1)
    `);
    const insertMember = db.prepare(`
      INSERT INTO organization_memberships (id, organization_id, user_id, role_id, is_active)
      VALUES (?, ?, ?, ?, 1)
    `);
    for (const u of demoUsers) {
      insertUser.run(u.id, u.email, passwordHash, u.name, u.phone);
      insertMember.run(generateId("mem"), orgId, u.id, `role_${u.role}`);
    }
    const venueMainId = "ven_main_arena";
    const venueHallId = "ven_philharmonia";
    db.prepare(`INSERT INTO venues (id, organization_id, name, address, city, capacity) VALUES (?, ?, ?, ?, ?, ?)`).run(
      venueMainId,
      orgId,
      "Main Arena Tbilisi",
      "14 Marshall Gelovani Ave",
      "Tbilisi",
      5e3
    );
    db.prepare(`INSERT INTO venues (id, organization_id, name, address, city, capacity) VALUES (?, ?, ?, ?, ?, ?)`).run(
      venueHallId,
      orgId,
      "Tbilisi Concert Hall",
      "1 Melikishvili Ave",
      "Tbilisi",
      1200
    );
    const ev1Id = "ev_summer_2027";
    const ev2Id = "ev_tech_2027";
    db.prepare(`
      INSERT INTO events (
        id, organization_id, venue_id, manager_user_id, name, description,
        cover_image_url, venue_name, location, start_at, end_at, timezone,
        status, total_capacity, estimated_attendees, auto_admit_on_scan
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      ev1Id,
      orgId,
      venueMainId,
      "usr_manager",
      "SUMMER FESTIVAL 2027",
      "\u10D6\u10D0\u10E4\u10EE\u10E3\u10DA\u10D8\u10E1 \u10DB\u10D7\u10D0\u10D5\u10D0\u10E0\u10D8 \u10DB\u10E3\u10E1\u10D8\u10D9\u10D0\u10DA\u10E3\u10E0\u10D8 \u10E4\u10D4\u10E1\u10E2\u10D8\u10D5\u10D0\u10DA\u10D8 \u10D7\u10D1\u10D8\u10DA\u10D8\u10E1\u10E8\u10D8 \u2014 \u10D4\u10DA\u10D4\u10E5\u10E2\u10E0\u10DD\u10DC\u10E3\u10DA\u10D8 \u10D3\u10D0 \u10EA\u10DD\u10EA\u10EE\u10D0\u10DA\u10D8 \u10DB\u10E3\u10E1\u10D8\u10D9\u10D8\u10E1 \u10E1\u10EA\u10D4\u10DC\u10D4\u10D1\u10D8.",
      "/src/assets/images/event_summer_festival_1794512419707.jpg",
      "Main Arena",
      "Tbilisi, Georgia",
      "2027-08-15T18:00:00+04:00",
      "2027-08-16T05:00:00+04:00",
      "Asia/Tbilisi",
      "active",
      5e3,
      2800,
      0
    );
    db.prepare(`
      INSERT INTO events (
        id, organization_id, venue_id, manager_user_id, name, description,
        cover_image_url, venue_name, location, start_at, end_at, timezone,
        status, total_capacity, estimated_attendees, auto_admit_on_scan
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      ev2Id,
      orgId,
      venueHallId,
      "usr_manager",
      "TBILISI TECH SUMMIT 2027",
      "\u10E1\u10D0\u10D4\u10E0\u10D7\u10D0\u10E8\u10DD\u10E0\u10D8\u10E1\u10DD \u10E2\u10D4\u10E5\u10DC\u10DD\u10DA\u10DD\u10D2\u10D8\u10E3\u10E0\u10D8 \u10D9\u10DD\u10DC\u10E4\u10D4\u10E0\u10D4\u10DC\u10EA\u10D8\u10D0 \u10D3\u10D0 \u10D8\u10DC\u10D5\u10D4\u10E1\u10E2\u10DD\u10E0\u10D7\u10D0 \u10E4\u10DD\u10E0\u10E3\u10DB\u10D8.",
      "/src/assets/images/event_summer_festival_1794512419707.jpg",
      "Tbilisi Concert Hall",
      "Tbilisi, Georgia",
      "2027-09-22T09:30:00+04:00",
      "2027-09-22T20:00:00+04:00",
      "Asia/Tbilisi",
      "published",
      1200,
      950,
      0
    );
    const zGeneral = "zone_sf_general";
    const zVip = "zone_sf_vip";
    const zBackstage = "zone_sf_backstage";
    const zStaff = "zone_sf_staff";
    const insertZone = db.prepare(`
      INSERT INTO access_zones (id, event_id, name, code, description, capacity, is_restricted)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertZone.run(zGeneral, ev1Id, "Main Arena (General)", "GENERAL", "\u10DB\u10D7\u10D0\u10D5\u10D0\u10E0\u10D8 \u10E1\u10EA\u10D4\u10DC\u10D0 \u10D3\u10D0 \u10D6\u10DD\u10D2\u10D0\u10D3\u10D8 \u10E1\u10D8\u10D5\u10E0\u10EA\u10D4", 4200, 0);
    insertZone.run(zVip, ev1Id, "VIP Lounge", "VIP", "VIP \u10E2\u10D4\u10E0\u10D0\u10E1\u10D0 \u10D3\u10D0 \u10DA\u10D0\u10E3\u10DC\u10EF\u10D8", 500, 1);
    insertZone.run(zBackstage, ev1Id, "Backstage & Artist Area", "BACKSTAGE", "\u10E1\u10EA\u10D4\u10DC\u10D8\u10E1\u10E3\u10D9\u10D0\u10DC\u10D0 \u10D3\u10D0 \u10D0\u10E0\u10E2\u10D8\u10E1\u10E2\u10D4\u10D1\u10D8\u10E1 \u10D6\u10DD\u10DC\u10D0", 150, 1);
    insertZone.run(zStaff, ev1Id, "Staff & Production", "STAFF", "\u10DD\u10E0\u10D2\u10D0\u10DC\u10D8\u10D6\u10D0\u10E2\u10DD\u10E0\u10D4\u10D1\u10D8\u10E1 \u10D3\u10D0 \u10E2\u10D4\u10E5\u10DC\u10D8\u10D9\u10E3\u10E0\u10D8 \u10EF\u10D2\u10E3\u10E4\u10D8\u10E1 \u10E1\u10D8\u10D5\u10E0\u10EA\u10D4", 150, 1);
    const zEv2Main = "zone_tech_main";
    insertZone.run(zEv2Main, ev2Id, "Main Auditorium", "MAIN", "\u10DB\u10D7\u10D0\u10D5\u10D0\u10E0\u10D8 \u10D3\u10D0\u10E0\u10D1\u10D0\u10D6\u10D8", 1200, 0);
    const gateA = "gate_sf_a";
    const gateB = "gate_sf_b";
    const gateVip = "gate_sf_vip";
    const gateBackstage = "gate_sf_backstage";
    const insertGate = db.prepare(`
      INSERT INTO entry_gates (id, event_id, name, code, gate_type, zone_id, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `);
    insertGate.run(gateA, ev1Id, "Gate A \u2014 \u10DB\u10D7\u10D0\u10D5\u10D0\u10E0\u10D8 \u10E8\u10D4\u10E1\u10D0\u10E1\u10D5\u10DA\u10D4\u10DA\u10D8", "GATE-A", "main", zGeneral);
    insertGate.run(gateB, ev1Id, "Gate B \u2014 \u10E9\u10E0\u10D3\u10D8\u10DA\u10DD\u10D4\u10D7\u10D8 \u10E8\u10D4\u10E1\u10D0\u10E1\u10D5\u10DA\u10D4\u10DA\u10D8", "GATE-B", "main", zGeneral);
    insertGate.run(gateVip, ev1Id, "VIP Entrance", "GATE-VIP", "vip", zVip);
    insertGate.run(gateBackstage, ev1Id, "Backstage Checkpoint", "GATE-BS", "backstage", zBackstage);
    const gateEv2 = "gate_tech_main";
    insertGate.run(gateEv2, ev2Id, "Main Lobby Gate", "TECH-A", "main", zEv2Main);
    const insertStaff = db.prepare(`
      INSERT INTO event_staff (id, event_id, user_id, role_id, assigned_gate_id, allowed_zone_ids_json, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `);
    insertStaff.run(generateId("stf"), ev1Id, "usr_manager", "role_event_manager", null, JSON.stringify([zGeneral, zVip, zBackstage, zStaff]));
    insertStaff.run(generateId("stf"), ev1Id, "usr_tickets", "role_ticket_manager", null, JSON.stringify([zGeneral, zVip]));
    insertStaff.run(generateId("stf"), ev1Id, "usr_supervisor", "role_door_supervisor", gateA, JSON.stringify([zGeneral, zVip, zBackstage]));
    insertStaff.run(generateId("stf"), ev1Id, "usr_scanner", "role_door_staff", gateA, JSON.stringify([zGeneral]));
    insertStaff.run(generateId("stf"), ev1Id, "usr_vipstaff", "role_vip_staff", gateVip, JSON.stringify([zVip, zBackstage]));
    insertStaff.run(generateId("stf"), ev1Id, "usr_analyst", "role_analyst", null, JSON.stringify([]));
    const tplVip = "tpl_vip_gold";
    const tplModern = "tpl_modern_ivory";
    db.prepare(`
      INSERT INTO invitation_templates (
        id, organization_id, event_id, name, orientation, width, height,
        background_url, background_color, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tplVip, orgId, ev1Id, "VIP Gold Edition", "portrait", 900, 1200, "", "#111827", "usr_admin");
    db.prepare(`
      INSERT INTO invitation_templates (
        id, organization_id, event_id, name, orientation, width, height,
        background_url, background_color, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tplModern, orgId, ev1Id, "Modern Minimal Ivory", "portrait", 900, 1200, "", "#F8FAFC", "usr_admin");
    const insertEl = db.prepare(`
      INSERT INTO template_elements (
        id, template_id, element_type, placeholder_key, text_content,
        x, y, width, height, font_family, font_size, font_weight, color, align, z_index
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertEl.run(generateId("el"), tplVip, "placeholder", "{{event_name}}", "SUMMER FESTIVAL 2027", 75, 110, 750, 70, "Plus Jakarta Sans", 40, "700", "#F59E0B", "center", 1);
    insertEl.run(generateId("el"), tplVip, "placeholder", "{{ticket_type}}", "VIP Invitation", 150, 210, 600, 46, "Plus Jakarta Sans", 24, "600", "#E2E8F0", "center", 2);
    insertEl.run(generateId("el"), tplVip, "placeholder", "{{guest_name}}", "\u10D2\u10D8\u10DD\u10E0\u10D2\u10D8 \u10D1\u10D4\u10E0\u10D8\u10EB\u10D4", 75, 360, 750, 70, "Noto Sans Georgian", 42, "700", "#FFFFFF", "center", 3);
    insertEl.run(generateId("el"), tplVip, "placeholder", "{{event_date}}", "15 Aug 2027 \xB7 18:00 \xB7 Main Arena", 100, 450, 700, 40, "Plus Jakarta Sans", 22, "500", "#94A3B8", "center", 4);
    insertEl.run(generateId("el"), tplVip, "placeholder", "{{admission_count}}", "\u10D3\u10D0\u10E8\u10D5\u10D4\u10D1\u10D0: 2 \u10DE\u10D4\u10E0\u10E1\u10DD\u10DC\u10D0", 200, 520, 500, 36, "Noto Sans Georgian", 20, "500", "#FCD34D", "center", 5);
    insertEl.run(generateId("el"), tplVip, "qr", "{{qr_code}}", "", 300, 650, 300, 300, "Plus Jakarta Sans", 16, "400", "#000000", "center", 6);
    insertEl.run(generateId("el"), tplVip, "placeholder", "{{ticket_number}}", "EF-SF-0001", 250, 990, 400, 36, "JetBrains Mono", 20, "500", "#94A3B8", "center", 7);
    insertEl.run(generateId("el"), tplModern, "placeholder", "{{event_name}}", "SUMMER FESTIVAL 2027", 75, 120, 750, 70, "Plus Jakarta Sans", 38, "700", "#0F172A", "center", 1);
    insertEl.run(generateId("el"), tplModern, "placeholder", "{{ticket_type}}", "General Admission", 150, 210, 600, 44, "Plus Jakarta Sans", 22, "600", "#4F46E5", "center", 2);
    insertEl.run(generateId("el"), tplModern, "placeholder", "{{guest_name}}", "\u10E1\u10E2\u10E3\u10DB\u10D0\u10E0\u10D8", 75, 340, 750, 70, "Noto Sans Georgian", 40, "700", "#0F172A", "center", 3);
    insertEl.run(generateId("el"), tplModern, "placeholder", "{{event_date}}", "15 Aug 2027 \xB7 Main Arena", 100, 420, 700, 40, "Plus Jakarta Sans", 20, "500", "#475569", "center", 4);
    insertEl.run(generateId("el"), tplModern, "qr", "{{qr_code}}", "", 300, 610, 300, 300, "Plus Jakarta Sans", 16, "400", "#000000", "center", 5);
    insertEl.run(generateId("el"), tplModern, "placeholder", "{{ticket_number}}", "EF-SF-0002", 250, 960, 400, 36, "JetBrains Mono", 18, "500", "#64748B", "center", 6);
    const catGeneral = "cat_sf_general";
    const catRegular = "cat_sf_regular";
    const catVip = "cat_sf_vip";
    const catBackstage = "cat_sf_backstage";
    const catStaff = "cat_sf_staff";
    const insertCat = db.prepare(`
      INSERT INTO ticket_categories (
        id, event_id, name, color, description, total_quantity, issued_quantity,
        price_gel, max_admissions_per_pass, allow_reentry, allowed_gate_ids_json,
        allowed_zone_ids_json, template_id, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    insertCat.run(catGeneral, ev1Id, "General Admission", "#2563EB", "\u10EB\u10D8\u10E0\u10D8\u10D7\u10D0\u10D3\u10D8 \u10E1\u10E2\u10D0\u10DC\u10D3\u10D0\u10E0\u10E2\u10E3\u10DA\u10D8 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D8", 2e3, 0, 85, 1, 0, JSON.stringify([gateA, gateB]), JSON.stringify([zGeneral]), tplModern);
    insertCat.run(catRegular, ev1Id, "Regular Invitation", "#0D9488", "\u10E1\u10E2\u10D0\u10DC\u10D3\u10D0\u10E0\u10E2\u10E3\u10DA\u10D8 \u10DB\u10DD\u10E1\u10D0\u10EC\u10D5\u10D4\u10D5\u10D8 \u10E1\u10E2\u10E3\u10DB\u10E0\u10D4\u10D1\u10D8\u10E1\u10D7\u10D5\u10D8\u10E1", 500, 0, 0, 1, 0, JSON.stringify([gateA, gateB]), JSON.stringify([zGeneral]), tplModern);
    insertCat.run(catVip, ev1Id, "VIP Invitation", "#D97706", "VIP \u10DA\u10D0\u10E3\u10DC\u10EF\u10D8\u10E1 \u10D3\u10D0 \u10DE\u10E0\u10D8\u10DD\u10E0\u10D8\u10E2\u10D4\u10E2\u10E3\u10DA\u10D8 \u10E8\u10D4\u10E1\u10D5\u10DA\u10D8\u10E1 \u10DB\u10DD\u10E1\u10D0\u10EC\u10D5\u10D4\u10D5\u10D8", 200, 0, 220, 2, 1, JSON.stringify([gateA, gateB, gateVip]), JSON.stringify([zGeneral, zVip]), tplVip);
    insertCat.run(catBackstage, ev1Id, "Backstage Pass", "#7C3AED", "\u10D1\u10D4\u10E5\u10E1\u10D7\u10D4\u10D8\u10EF\u10D8 \u10D3\u10D0 \u10D0\u10E0\u10E2\u10D8\u10E1\u10E2\u10D4\u10D1\u10D8\u10E1 \u10D6\u10DD\u10DC\u10D0", 50, 0, 0, 1, 1, JSON.stringify([gateA, gateVip, gateBackstage]), JSON.stringify([zGeneral, zVip, zBackstage]), tplVip);
    insertCat.run(catStaff, ev1Id, "Staff Pass", "#475569", "\u10DD\u10E0\u10D2\u10D0\u10DC\u10D8\u10D6\u10D0\u10EA\u10D8\u10E3\u10DA\u10D8 \u10D3\u10D0 \u10E2\u10D4\u10E5\u10DC\u10D8\u10D9\u10E3\u10E0\u10D8 \u10DE\u10D4\u10E0\u10E1\u10DD\u10DC\u10D0\u10DA\u10D8\u10E1 \u10E1\u10D0\u10E8\u10D5\u10D8", 50, 0, 0, 1, 1, JSON.stringify([gateA, gateB, gateVip, gateBackstage]), JSON.stringify([zGeneral, zVip, zBackstage, zStaff]), tplModern);
    const catTechVip = "cat_tech_vip";
    insertCat.run(catTechVip, ev2Id, "Tech Summit VIP", "#4F46E5", "\u10D9\u10DD\u10DC\u10E4\u10D4\u10E0\u10D4\u10DC\u10EA\u10D8\u10D8\u10E1 VIP \u10E1\u10D0\u10E8\u10D5\u10D8", 300, 0, 350, 1, 1, JSON.stringify([gateEv2]), JSON.stringify([zEv2Main]), null);
    const glMain = "gl_sf_main";
    const glVip = "gl_sf_vip";
    const glSponsor = "gl_sf_sponsor";
    const glArtist = "gl_sf_artist";
    const glMedia = "gl_sf_media";
    const insertList = db.prepare(`
      INSERT INTO guest_lists (id, event_id, name, description, default_category_id)
      VALUES (?, ?, ?, ?, ?)
    `);
    insertList.run(glMain, ev1Id, "Main Guest List", "\u10EB\u10D8\u10E0\u10D8\u10D7\u10D0\u10D3\u10D8 \u10E1\u10E2\u10E3\u10DB\u10E0\u10D4\u10D1\u10D8\u10E1 \u10E1\u10D8\u10D0", catRegular);
    insertList.run(glVip, ev1Id, "VIP Guest List", "VIP \u10E1\u10E2\u10E3\u10DB\u10E0\u10D4\u10D1\u10D8 \u10D3\u10D0 \u10DE\u10D0\u10E0\u10E2\u10DC\u10D8\u10DD\u10E0\u10D4\u10D1\u10D8", catVip);
    insertList.run(glSponsor, ev1Id, "Sponsor List", "\u10E1\u10DE\u10DD\u10DC\u10E1\u10DD\u10E0\u10D4\u10D1\u10D8\u10E1\u10D0 \u10D3\u10D0 \u10DE\u10D0\u10E0\u10E2\u10DC\u10D8\u10DD\u10E0\u10D8 \u10D9\u10DD\u10DB\u10DE\u10D0\u10DC\u10D8\u10D4\u10D1\u10D8\u10E1 \u10E1\u10D8\u10D0", catVip);
    insertList.run(glArtist, ev1Id, "Artist & Crew List", "\u10D0\u10E0\u10E2\u10D8\u10E1\u10E2\u10D4\u10D1\u10D8 \u10D3\u10D0 \u10E2\u10D4\u10E5\u10DC\u10D8\u10D9\u10E3\u10E0\u10D8 \u10D2\u10E3\u10DC\u10D3\u10D8", catBackstage);
    insertList.run(glMedia, ev1Id, "Media & Press List", "\u10DB\u10D4\u10D3\u10D8\u10D0 \u10D3\u10D0 \u10DE\u10E0\u10D4\u10E1\u10D8\u10E1 \u10D0\u10D9\u10E0\u10D4\u10D3\u10D8\u10E2\u10D0\u10EA\u10D8\u10D0", catRegular);
    const insertGuest = db.prepare(`
      INSERT INTO guests (
        id, organization_id, event_id, first_name, last_name, full_name,
        normalized_search, phone, email, company, notes, is_vip
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMembership = db.prepare(`
      INSERT INTO guest_list_memberships (
        id, guest_list_id, guest_id, category_id, allowed_attendees, notes, added_by
      ) VALUES (?, ?, ?, ?, ?, ?, 'usr_admin')
    `);
    const insertPass = db.prepare(`
      INSERT INTO passes (
        id, event_id, category_id, guest_id, guest_list_id, ticket_number,
        pass_type, status, allowed_admissions, used_admissions, allow_reentry,
        template_id, issued_by, revoked_at, revoked_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'usr_admin', ?, ?)
    `);
    const insertQr = db.prepare(`
      INSERT INTO qr_credentials (id, pass_id, event_id, token_hash, token_ciphertext, token_prefix, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `);
    const incIssued = db.prepare(`
      UPDATE ticket_categories SET issued_quantity = issued_quantity + 1 WHERE id = ?
    `);
    const seedGuests = [
      {
        id: "gst_giorgi",
        first: "\u10D2\u10D8\u10DD\u10E0\u10D2\u10D8",
        last: "\u10D1\u10D4\u10E0\u10D8\u10EB\u10D4",
        phone: "+995 599 41 12 01",
        email: "giorgi.beridze@example.ge",
        company: "Bank of Georgia",
        vip: 1,
        listId: glVip,
        catId: catVip,
        allowed: 4,
        used: 2,
        status: "active",
        withQr: true,
        ticketNo: "EF-SF-1001",
        notes: "\u10EF\u10D2\u10E3\u10E4\u10E3\u10E0\u10D8 VIP \u10DB\u10DD\u10E1\u10D0\u10EC\u10D5\u10D4\u10D5\u10D8 (4 \u10DE\u10D4\u10E0\u10E1\u10DD\u10DC\u10D0, 2 \u10E3\u10D9\u10D5\u10D4 \u10E8\u10D4\u10DB\u10DD\u10D5\u10D8\u10D3\u10D0)"
      },
      {
        id: "gst_nino",
        first: "\u10DC\u10D8\u10DC\u10DD",
        last: "\u10D9\u10D0\u10DE\u10D0\u10DC\u10D0\u10EB\u10D4",
        phone: "+995 577 88 21 09",
        email: "nino.kapanadze@example.ge",
        company: "Tbilisi Design Lab",
        vip: 1,
        listId: glVip,
        catId: catVip,
        allowed: 2,
        used: 0,
        status: "active",
        withQr: true,
        ticketNo: "EF-SF-1002",
        notes: "\u10D5\u10D0\u10DA\u10D8\u10D3\u10E3\u10E0\u10D8 VIP QR \u10DB\u10DD\u10E1\u10D0\u10EC\u10D5\u10D4\u10D5\u10D8"
      },
      {
        id: "gst_davit",
        first: "\u10D3\u10D0\u10D5\u10D8\u10D7",
        last: "\u10DB\u10D0\u10D8\u10E1\u10E3\u10E0\u10D0\u10EB\u10D4",
        phone: "+995 595 33 44 55",
        email: "",
        company: "Adjara Group",
        vip: 1,
        listId: glVip,
        catId: catVip,
        allowed: 2,
        used: 0,
        status: "active",
        withQr: false,
        ticketNo: "",
        notes: "\u10E1\u10E2\u10E3\u10DB\u10E0\u10D4\u10D1\u10D8\u10E1 \u10E1\u10D8\u10D0\u10E8\u10D8\u10D0 QR-\u10D8\u10E1 \u10D2\u10D0\u10E0\u10D4\u10E8\u10D4 (\u10E1\u10D0\u10EE\u10D4\u10DA\u10D8\u10D7 \u10E8\u10D4\u10E8\u10D5\u10D4\u10D1\u10D8\u10E1\u10D7\u10D5\u10D8\u10E1)"
      },
      {
        id: "gst_tamar",
        first: "\u10D7\u10D0\u10DB\u10D0\u10E0",
        last: "\u10E9\u10EE\u10D4\u10D8\u10EB\u10D4",
        phone: "+995 591 20 30 40",
        email: "tamar.ch@example.ge",
        company: "",
        vip: 0,
        listId: glMain,
        catId: catGeneral,
        allowed: 1,
        used: 1,
        status: "active",
        withQr: true,
        ticketNo: "EF-SF-1003",
        notes: "\u10E3\u10D9\u10D5\u10D4 \u10D2\u10D0\u10DB\u10DD\u10E7\u10D4\u10DC\u10D4\u10D1\u10E3\u10DA\u10D8 General \u10D1\u10D8\u10DA\u10D4\u10D7\u10D8"
      },
      {
        id: "gst_levan",
        first: "\u10DA\u10D4\u10D5\u10D0\u10DC",
        last: "\u10D2\u10D4\u10DA\u10D0\u10E8\u10D5\u10D8\u10DA\u10D8",
        phone: "+995 555 90 80 70",
        email: "levan.g@example.ge",
        company: "Media House",
        vip: 0,
        listId: glMedia,
        catId: catRegular,
        allowed: 1,
        used: 0,
        status: "revoked",
        withQr: true,
        ticketNo: "EF-SF-1004",
        notes: "\u10D2\u10D0\u10E3\u10E5\u10DB\u10D4\u10D1\u10E3\u10DA\u10D8 \u10DB\u10DD\u10E1\u10D0\u10EC\u10D5\u10D4\u10D5\u10D8"
      },
      {
        id: "gst_nika",
        first: "Nika",
        last: "Lomidze",
        phone: "+995 599 77 11 22",
        email: "nika.lomidze@studio.ge",
        company: "Soundwave Crew",
        vip: 1,
        listId: glArtist,
        catId: catBackstage,
        allowed: 1,
        used: 1,
        status: "active",
        withQr: true,
        ticketNo: "EF-SF-1005",
        notes: "Backstage \u10D0\u10D9\u10E0\u10D4\u10D3\u10D8\u10E2\u10D0\u10EA\u10D8\u10D0"
      },
      {
        id: "gst_elene",
        first: "\u10D4\u10DA\u10D4\u10DC\u10D4",
        last: "\u10D0\u10D1\u10D0\u10E8\u10D8\u10EB\u10D4",
        phone: "+995 598 14 25 36",
        email: "elene.abashidze@example.ge",
        company: "TBC Concept",
        vip: 1,
        listId: glSponsor,
        catId: catVip,
        allowed: 2,
        used: 0,
        status: "active",
        withQr: true,
        ticketNo: "EF-SF-1006",
        notes: "\u10E1\u10DE\u10DD\u10DC\u10E1\u10DD\u10E0\u10D8\u10E1 VIP \u10DB\u10DD\u10E1\u10D0\u10EC\u10D5\u10D4\u10D5\u10D8"
      },
      {
        id: "gst_saba",
        first: "\u10E1\u10D0\u10D1\u10D0",
        last: "\u10EC\u10D4\u10E0\u10D4\u10D7\u10D4\u10DA\u10D8",
        phone: "",
        email: "",
        company: "",
        vip: 0,
        listId: glMain,
        catId: catGeneral,
        allowed: 1,
        used: 0,
        status: "active",
        withQr: true,
        ticketNo: "EF-SF-1007",
        notes: "\u10D0\u10E5\u10E2\u10D8\u10E3\u10E0\u10D8 General \u10D1\u10D8\u10DA\u10D4\u10D7\u10D8 VIP \u10D6\u10DD\u10DC\u10D8\u10E1 \u10E2\u10D4\u10E1\u10E2\u10D8\u10E1\u10D7\u10D5\u10D8\u10E1"
      }
    ];
    const insertAdm = db.prepare(`
      INSERT INTO admission_transactions (
        id, event_id, pass_id, guest_id, operator_user_id, gate_id, zone_id,
        method, action_type, people_count, idempotency_key, status, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'admit', ?, ?, 'committed', ?, ?)
    `);
    for (const g of seedGuests) {
      const fullName = `${g.first} ${g.last}`.trim();
      insertGuest.run(
        g.id,
        orgId,
        ev1Id,
        g.first,
        g.last,
        fullName,
        normalizeSearchText(`${fullName} ${g.phone} ${g.email} ${g.company}`),
        g.phone,
        g.email,
        g.company,
        g.notes,
        g.vip
      );
      insertMembership.run(generateId("glm"), g.listId, g.id, g.catId, g.allowed, g.notes);
      if (g.withQr) {
        const passId = `pass_${g.id}`;
        const tplId = g.catId === catVip || g.catId === catBackstage ? tplVip : tplModern;
        insertPass.run(
          passId,
          ev1Id,
          g.catId,
          g.id,
          g.listId,
          g.ticketNo,
          g.allowed > 1 ? "group_invitation" : "named_invitation",
          g.status,
          g.allowed,
          g.used,
          g.catId === catVip || g.catId === catBackstage ? 1 : 0,
          tplId,
          g.status === "revoked" ? (/* @__PURE__ */ new Date()).toISOString() : null,
          g.status === "revoked" ? "\u10D3\u10D0\u10D1\u10E0\u10E3\u10DC\u10D4\u10D1\u10E3\u10DA\u10D8 / \u10D2\u10D0\u10E3\u10E5\u10DB\u10D4\u10D1\u10E3\u10DA\u10D8 \u10E2\u10D4\u10E1\u10E2 \u10DB\u10DD\u10E1\u10D0\u10EC\u10D5\u10D4\u10D5\u10D8" : null
        );
        const qr = createQrCredentialPayload(ev1Id, passId);
        insertQr.run(generateId("qr"), passId, ev1Id, qr.tokenHash, qr.tokenCiphertext, qr.tokenPrefix);
        incIssued.run(g.catId);
        if (g.used > 0) {
          insertAdm.run(
            generateId("adm"),
            ev1Id,
            passId,
            g.id,
            "usr_scanner",
            g.catId === catVip ? gateVip : gateA,
            g.catId === catVip ? zVip : zGeneral,
            "qr",
            g.used,
            `seed_adm_${passId}`,
            "\u10E1\u10D0\u10EC\u10E7\u10D8\u10E1\u10D8 \u10D3\u10D4\u10DB\u10DD \u10D3\u10D0\u10E8\u10D5\u10D4\u10D1\u10D0",
            new Date(Date.now() - 36e5).toISOString()
          );
        }
      }
    }
    const techGuestId = "gst_tech_demo";
    insertGuest.run(
      techGuestId,
      orgId,
      ev2Id,
      "\u10D0\u10DA\u10D4\u10E5\u10E1\u10D0\u10DC\u10D3\u10E0\u10D4",
      "\u10E0\u10E3\u10EE\u10D0\u10EB\u10D4",
      "\u10D0\u10DA\u10D4\u10E5\u10E1\u10D0\u10DC\u10D3\u10E0\u10D4 \u10E0\u10E3\u10EE\u10D0\u10EB\u10D4",
      normalizeSearchText("\u10D0\u10DA\u10D4\u10E5\u10E1\u10D0\u10DC\u10D3\u10E0\u10D4 \u10E0\u10E3\u10EE\u10D0\u10EB\u10D4"),
      "+995 599 12 12 12",
      "alex@tech.ge",
      "GeoTech",
      "Tech Summit VIP",
      1
    );
    const techPassId = "pass_tech_demo";
    insertPass.run(techPassId, ev2Id, catTechVip, techGuestId, null, "EF-TECH-2001", "named_invitation", "active", 1, 0, 1, null, null, null);
    const techQr = createQrCredentialPayload(ev2Id, techPassId);
    insertQr.run(generateId("qr"), techPassId, ev2Id, techQr.tokenHash, techQr.tokenCiphertext, techQr.tokenPrefix);
    incIssued.run(catTechVip);
    db.prepare(`
      INSERT INTO access_zone_logs (id, event_id, pass_id, guest_id, zone_id, gate_id, operator_user_id, direction, result, reason)
      VALUES (?, ?, 'pass_gst_nika', 'gst_nika', ?, ?, 'usr_vipstaff', 'entry', 'granted', 'Backstage check-in')
    `).run(generateId("zlog"), ev1Id, zBackstage, gateBackstage);
    db.prepare(`
      INSERT INTO scan_attempts (id, event_id, gate_id, zone_id, operator_user_id, raw_token_prefix, pass_id, result_code, message)
      VALUES (?, ?, ?, ?, 'usr_scanner', 'EF1.revoked', 'pass_gst_levan', 'REVOKED', '\u10D2\u10D0\u10E3\u10E5\u10DB\u10D4\u10D1\u10E3\u10DA\u10D8 \u10D1\u10D8\u10DA\u10D4\u10D7\u10D8\u10E1 \u10DB\u10EA\u10D3\u10D4\u10DA\u10DD\u10D1\u10D0')
    `).run(generateId("scn"), ev1Id, gateA, zGeneral);
    db.prepare(`
      INSERT INTO audit_logs (id, organization_id, event_id, actor_user_id, action, target_type, target_id, after_json)
      VALUES (?, ?, ?, 'usr_admin', 'SYSTEM_SEED', 'event', ?, ?)
    `).run(generateId("aud"), orgId, ev1Id, ev1Id, JSON.stringify({ eventName: "SUMMER FESTIVAL 2027" }));
    insertPresetTemplatesForEvent(db, {
      organizationId: orgId,
      eventId: ev1Id,
      eventName: "SUMMER FESTIVAL 2027",
      venueName: "Main Arena",
      startAt: "2027-08-15T18:00:00+04:00",
      hasVip: true,
      createdBy: "usr_admin"
    });
    insertPresetTemplatesForEvent(db, {
      organizationId: orgId,
      eventId: ev2Id,
      eventName: "TBILISI TECH SUMMIT 2027",
      venueName: "Tbilisi Concert Hall",
      startAt: "2027-09-22T09:30:00+04:00",
      hasVip: true,
      createdBy: "usr_admin"
    });
    db.prepare("INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)").run("003_refined_designs");
  });
}

// server.ts
dotenv.config();
async function bootstrap() {
  const db = getDb();
  await seedDatabaseIfEmpty(db);
  const app = express2();
  app.use(cookieParser());
  app.use(express2.json({ limit: "10mb" }));
  app.use("/api", createApiRouter(db));
  app.use("/src/assets", express2.static(path2.resolve(process.cwd(), "src/assets")));
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path2.resolve(process.cwd(), "dist");
    app.use(express2.static(distDir));
    app.get("*", (_req, res) => {
      const indexHtml = path2.join(distDir, "index.html");
      if (fs2.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send("Build output not found");
      }
    });
  }
  const port = Number(process.env.PORT || 3e3);
  app.listen(port, "0.0.0.0", () => {
    console.log(`EventFlow server listening on http://0.0.0.0:${port}`);
  });
}
bootstrap().catch((err) => {
  console.error("Fatal server startup error:", err);
  process.exit(1);
});
