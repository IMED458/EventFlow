import { DatabaseSync } from 'node:sqlite';
import { validateInventoryAllocation } from '../../lib/domain';
import { writeAuditLog } from '../audit';
import { createQrCredentialPayload, decryptQrToken, generateId } from '../crypto';
import { runInTransaction } from '../db';
import { CheckinError } from './checkinService';

function nextTicketNumber(prefix = 'EF'): string {
  const rand = Math.floor(100000 + Math.random() * 900000);
  const ts = Date.now().toString(36).toUpperCase().slice(-4);
  return `${prefix}-${ts}${rand}`;
}

export function issuePassBatchTransaction(
  db: DatabaseSync,
  params: {
    organizationId: string;
    eventId: string;
    categoryId: string;
    quantity: number;
    allowedAdmissionsPerPass: number;
    passType: 'unnamed_ticket' | 'named_invitation' | 'group_invitation' | 'staff_pass';
    templateId?: string | null;
    batchName: string;
    actorUserId: string;
    guestIds?: string[];
    notes?: string;
  }
) {
  return runInTransaction(db, () => {
    const category = db
      .prepare('SELECT * FROM ticket_categories WHERE id = ? AND event_id = ?')
      .get(params.categoryId, params.eventId) as Record<string, unknown> | undefined;

    if (!category) {
      throw new CheckinError(404, 'CATEGORY_NOT_FOUND', 'ბილეთის კატეგორია ვერ მოიძებნა');
    }
    if (category.is_active !== 1) {
      throw new CheckinError(400, 'CATEGORY_INACTIVE', 'ეს კატეგორია გამორთულია');
    }

    const activeRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM passes WHERE category_id = ? AND status = 'active'`)
      .get(params.categoryId) as { cnt: number };

    const activeIssued = Number(activeRow.cnt);
    const totalQty = Number(category.total_quantity);

    const check = validateInventoryAllocation(totalQty, activeIssued, params.quantity);
    if (!check.ok) {
      throw new CheckinError(
        409,
        check.errorCode || 'INSUFFICIENT_INVENTORY',
        `ინვენტარი არასაკმარისია. ხელმისაწვდომია: ${check.remaining}, მოთხოვნილია: ${params.quantity}`
      );
    }

    const effectiveTemplateId =
      params.templateId !== undefined
        ? params.templateId
        : category.template_id
          ? String(category.template_id)
          : null;

    const allocId = generateId('alloc');
    db.prepare(`
      INSERT INTO ticket_inventory_allocations (
        id, event_id, category_id, batch_name, quantity, allocated_by, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      allocId,
      params.eventId,
      params.categoryId,
      params.batchName || `Batch ${new Date().toISOString().slice(0, 10)}`,
      params.quantity,
      params.actorUserId,
      params.notes ?? ''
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

    const createdPasses: Array<{ id: string; ticketNumber: string; guestId: string | null }> = [];
    for (let i = 0; i < params.quantity; i++) {
      const passId = generateId('pass');
      const guestId = params.guestIds && params.guestIds[i] ? params.guestIds[i] : null;
      const ticketNumber = nextTicketNumber('EF');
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
        params.notes ?? ''
      );
      const qr = createQrCredentialPayload(params.eventId, passId);
      insertQr.run(generateId('qr'), passId, params.eventId, qr.tokenHash, qr.tokenCiphertext, qr.tokenPrefix);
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
      action: 'PASS_BATCH_ISSUED',
      targetType: 'ticket_category',
      targetId: params.categoryId,
      after: {
        allocationId: allocId,
        quantity: params.quantity,
        passType: params.passType,
      },
    });

    return {
      allocationId: allocId,
      issuedCount: createdPasses.length,
      passes: createdPasses,
    };
  });
}

export function revokePassTransaction(
  db: DatabaseSync,
  params: {
    organizationId: string;
    eventId: string;
    passId: string;
    actorUserId: string;
    reason: string;
  }
) {
  return runInTransaction(db, () => {
    const pass = db
      .prepare('SELECT * FROM passes WHERE id = ? AND event_id = ?')
      .get(params.passId, params.eventId) as Record<string, unknown> | undefined;

    if (!pass) {
      throw new CheckinError(404, 'PASS_NOT_FOUND', 'ბილეთი ვერ მოიძებნა');
    }

    db.prepare(`
      UPDATE passes
      SET status = 'revoked', revoked_at = datetime('now'), revoked_reason = ?, revoked_by = ?
      WHERE id = ?
    `).run(params.reason || 'გაუქმებულია ადმინისტრატორის მიერ', params.actorUserId, params.passId);

    db.prepare('UPDATE qr_credentials SET is_active = 0 WHERE pass_id = ?').run(params.passId);

    db.prepare(`
      UPDATE ticket_categories
      SET issued_quantity = (SELECT COUNT(*) FROM passes WHERE category_id = ? AND status = 'active')
      WHERE id = ?
    `).run(String(pass.category_id), String(pass.category_id));

    writeAuditLog(db, {
      organizationId: params.organizationId,
      eventId: params.eventId,
      actorUserId: params.actorUserId,
      action: 'PASS_REVOKED',
      targetType: 'pass',
      targetId: params.passId,
      before: { status: pass.status },
      after: { status: 'revoked', reason: params.reason },
    });

    return { ok: true };
  });
}

export function reissuePassQrTransaction(
  db: DatabaseSync,
  params: {
    organizationId: string;
    eventId: string;
    passId: string;
    actorUserId: string;
  }
) {
  return runInTransaction(db, () => {
    const pass = db
      .prepare('SELECT * FROM passes WHERE id = ? AND event_id = ?')
      .get(params.passId, params.eventId) as Record<string, unknown> | undefined;

    if (!pass) {
      throw new CheckinError(404, 'PASS_NOT_FOUND', 'ბილეთი ვერ მოიძებნა');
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
    `).run(generateId('qr'), params.passId, params.eventId, qr.tokenHash, qr.tokenCiphertext, qr.tokenPrefix);

    db.prepare(`
      UPDATE ticket_categories
      SET issued_quantity = (SELECT COUNT(*) FROM passes WHERE category_id = ? AND status = 'active')
      WHERE id = ?
    `).run(String(pass.category_id), String(pass.category_id));

    writeAuditLog(db, {
      organizationId: params.organizationId,
      eventId: params.eventId,
      actorUserId: params.actorUserId,
      action: 'PASS_QR_REISSUED',
      targetType: 'pass',
      targetId: params.passId,
      after: { tokenPrefix: qr.tokenPrefix },
    });

    return { ok: true, ticketNumber: String(pass.ticket_number) };
  });
}

export function getAuthorizedPassQrToken(db: DatabaseSync, passId: string, eventId: string): string | null {
  const row = db
    .prepare(`
      SELECT token_ciphertext
      FROM qr_credentials
      WHERE pass_id = ? AND event_id = ? AND is_active = 1
      ORDER BY created_at DESC
      LIMIT 1
    `)
    .get(passId, eventId) as { token_ciphertext: string } | undefined;

  if (!row) return null;
  return decryptQrToken(row.token_ciphertext);
}
