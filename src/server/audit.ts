import { DatabaseSync } from 'node:sqlite';
import { generateId } from './crypto';

export interface AuditEntry {
  organizationId: string;
  eventId?: string | null;
  actorUserId?: string | null;
  action: string;
  targetType: string;
  targetId: string;
  before?: unknown;
  after?: unknown;
  ipAddress?: string;
}

export function writeAuditLog(db: DatabaseSync, entry: AuditEntry) {
  db.prepare(`
    INSERT INTO audit_logs (
      id, organization_id, event_id, actor_user_id,
      action, target_type, target_id, before_json, after_json, ip_address
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    generateId('aud'),
    entry.organizationId,
    entry.eventId ?? null,
    entry.actorUserId ?? null,
    entry.action,
    entry.targetType,
    entry.targetId,
    entry.before !== undefined ? JSON.stringify(entry.before) : null,
    entry.after !== undefined ? JSON.stringify(entry.after) : null,
    entry.ipAddress ?? ''
  );
}
