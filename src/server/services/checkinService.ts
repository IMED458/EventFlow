import { DatabaseSync } from 'node:sqlite';
import {
  ScanStatusCode,
  computeRemainingAdmissions,
  evaluateScanAccess,
} from '../../lib/domain';
import { writeAuditLog } from '../audit';
import { generateId, hashQrToken, verifyQrTokenHmac } from '../crypto';
import { runInTransaction } from '../db';

export interface VerifyScanInput {
  eventId: string;
  code: string;
  gateId?: string | null;
  zoneId?: string | null;
  operatorUserId: string;
  isZoneCheckpoint?: boolean;
}

export interface VerifyScanResponse {
  status: ScanStatusCode;
  canAdmit: boolean;
  canReenter: boolean;
  messageKa: string;
  messageEn: string;
  pass?: {
    id: string;
    ticketNumber: string;
    categoryId: string;
    categoryName: string;
    categoryColor: string;
    guestName: string | null;
    guestCompany: string | null;
    allowedAdmissions: number;
    usedAdmissions: number;
    remainingAdmissions: number;
    allowReentry: boolean;
    allowedZoneNames: string[];
    lastEntryAt: string | null;
    lastEntryGate: string | null;
  };
}

function statusMessages(status: ScanStatusCode): { ka: string; en: string } {
  switch (status) {
    case 'VALID':
      return { ka: 'ბილეთი ვალიდურია', en: 'Pass is valid' };
    case 'PARTIALLY_USED':
      return { ka: 'ნაწილობრივ გამოყენებული ჯგუფური ბილეთი', en: 'Partially used group pass' };
    case 'ALREADY_USED':
      return { ka: 'ეს ბილეთი / მოსაწვევი უკვე გამოყენებულია', en: 'This invitation has already been used.' };
    case 'REVOKED':
      return { ka: 'გაუქმებულია ორგანიზატორის მიერ', en: 'This invitation has been cancelled by the organizer.' };
    case 'WRONG_EVENT':
      return { ka: 'ეს ბილეთი ეკუთვნის სხვა ღონისძიებას', en: 'This ticket belongs to another event' };
    case 'WRONG_ZONE':
      return { ka: 'წვდომა აკრძალულია ამ ზონაში', en: 'Ticket is not permitted in this zone' };
    case 'WRONG_GATE':
      return { ka: 'ეს შესასვლელი არ არის დაშვებული ამ კატეგორიისთვის', en: 'Gate not permitted for this category' };
    case 'EXPIRED':
      return { ka: 'ბილეთის მოქმედების ვადა ამოიწურა', en: 'Ticket validity expired' };
    default:
      return { ka: 'არავალიდური QR კოდი', en: 'Invalid QR code' };
  }
}

export function getAllowedZonesForPass(
  db: DatabaseSync,
  passRow: Record<string, unknown>,
  categoryAllowedZonesJson: string
): string[] {
  let zoneIds: string[] = [];
  if (passRow.custom_zone_ids_json) {
    zoneIds = JSON.parse(String(passRow.custom_zone_ids_json));
  } else {
    zoneIds = JSON.parse(String(categoryAllowedZonesJson || '[]'));
  }
  const exceptions = db
    .prepare('SELECT zone_id, allowed FROM pass_access_permissions WHERE pass_id = ?')
    .all(String(passRow.id)) as Array<{ zone_id: string; allowed: number }>;

  const zoneSet = new Set(zoneIds);
  for (const ex of exceptions) {
    if (ex.allowed === 1) zoneSet.add(ex.zone_id);
    else zoneSet.delete(ex.zone_id);
  }
  return Array.from(zoneSet);
}

export function verifyQrForEvent(db: DatabaseSync, input: VerifyScanInput): VerifyScanResponse {
  const raw = input.code.trim();
  const tokenHash = hashQrToken(raw);

  // Look up by cryptographic token_hash first, or fallback to ticket_number if typed manually
  let qrRow = db
    .prepare(`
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
    `)
    .get(tokenHash) as Record<string, unknown> | undefined;

  let verifiedByTicketNo = false;
  if (!qrRow) {
    qrRow = db
      .prepare(`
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
      `)
      .get(raw.toUpperCase()) as Record<string, unknown> | undefined;
    verifiedByTicketNo = Boolean(qrRow);
  }

  // If QR format is EF1.*, verify HMAC signature too
  if (qrRow && !verifiedByTicketNo && raw.startsWith('EF1.')) {
    const hmacOk = verifyQrTokenHmac(raw, String(qrRow.event_id), String(qrRow.id));
    if (!hmacOk) {
      qrRow = undefined;
    }
  }

  if (!qrRow) {
    db.prepare(`
      INSERT INTO scan_attempts (id, event_id, gate_id, zone_id, operator_user_id, raw_token_prefix, result_code, message)
      VALUES (?, ?, ?, ?, ?, ?, 'INVALID', 'არავალიდური QR კოდი')
    `).run(generateId('scn'), input.eventId, input.gateId ?? null, input.zoneId ?? null, input.operatorUserId, raw.slice(0, 12));

    const msg = statusMessages('INVALID');
    return {
      status: 'INVALID',
      canAdmit: false,
      canReenter: false,
      messageKa: msg.ka,
      messageEn: msg.en,
    };
  }

  const allowedGates: string[] = JSON.parse(String(qrRow.allowed_gate_ids_json || '[]'));
  const allowedZones = getAllowedZonesForPass(db, qrRow, String(qrRow.allowed_zone_ids_json || '[]'));

  // Determine effective zone from gate if zoneId not explicitly passed
  let targetZoneId = input.zoneId ?? null;
  if (!targetZoneId && input.gateId) {
    const gateRow = db
      .prepare('SELECT zone_id FROM entry_gates WHERE id = ?')
      .get(input.gateId) as { zone_id: string | null } | undefined;
    targetZoneId = gateRow?.zone_id ?? null;
  }

  const evaluation = evaluateScanAccess({
    passExists: true,
    passEventId: String(qrRow.event_id),
    selectedEventId: input.eventId,
    passStatus: String(qrRow.status) as 'active' | 'revoked' | 'voided' | 'expired',
    credentialActive: qrRow.qr_active === 1,
    allowedAdmissions: Number(qrRow.allowed_admissions),
    usedAdmissions: Number(qrRow.used_admissions),
    allowReentry: qrRow.allow_reentry === 1,
    validFrom: qrRow.valid_from ? String(qrRow.valid_from) : null,
    validUntil: qrRow.valid_until ? String(qrRow.valid_until) : null,
    allowedGateIds: input.isZoneCheckpoint ? null : allowedGates,
    selectedGateId: input.isZoneCheckpoint ? null : (input.gateId ?? null),
    allowedZoneIds: allowedZones,
    selectedZoneId: targetZoneId,
    isZoneCheckpoint: Boolean(input.isZoneCheckpoint),
  });

  const lastEntry = db
    .prepare(`
      SELECT at.created_at, eg.name as gate_name
      FROM admission_transactions at
      LEFT JOIN entry_gates eg ON eg.id = at.gate_id
      WHERE at.pass_id = ? AND at.action_type = 'admit' AND at.status = 'committed'
      ORDER BY at.created_at DESC
      LIMIT 1
    `)
    .get(String(qrRow.id)) as { created_at: string; gate_name: string | null } | undefined;

  const zoneNames =
    allowedZones.length > 0
      ? (db
          .prepare(
            `SELECT name FROM access_zones WHERE id IN (${allowedZones.map(() => '?').join(',')})`
          )
          .all(...allowedZones) as Array<{ name: string }>).map((z) => z.name)
      : [];

  const msg = statusMessages(evaluation.status);

  // Record scan attempt if denied or informational
  if (!evaluation.canAdmit) {
    db.prepare(`
      INSERT INTO scan_attempts (id, event_id, gate_id, zone_id, operator_user_id, raw_token_prefix, pass_id, result_code, message)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      generateId('scn'),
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
      lastEntryGate: lastEntry?.gate_name ?? null,
    },
  };
}

export class CheckinError extends Error {
  statusCode: number;
  code: string;
  details?: Record<string, unknown>;
  constructor(statusCode: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function admitPassTransaction(
  db: DatabaseSync,
  params: {
    eventId: string;
    passId: string;
    operatorUserId: string;
    gateId?: string | null;
    zoneId?: string | null;
    method: 'qr' | 'manual';
    peopleCount: number;
    idempotencyKey: string;
    isZoneCheckpoint?: boolean;
    isReentry?: boolean;
    zoneDirection?: 'entry' | 'exit';
    notes?: string;
  }
) {
  return runInTransaction(db, () => {
    // 1. Idempotency check
    const existing = db
      .prepare(`
        SELECT * FROM admission_transactions
        WHERE event_id = ? AND idempotency_key = ?
      `)
      .get(params.eventId, params.idempotencyKey) as Record<string, unknown> | undefined;

    if (existing) {
      return {
        idempotentReplay: true,
        transaction: existing,
        zoneOnly: false,
      };
    }

    const pass = db
      .prepare(`
        SELECT p.*, tc.allowed_gate_ids_json, tc.allowed_zone_ids_json
        FROM passes p
        JOIN ticket_categories tc ON tc.id = p.category_id
        WHERE p.id = ?
      `)
      .get(params.passId) as Record<string, unknown> | undefined;

    if (!pass) {
      throw new CheckinError(404, 'INVALID', 'ბილეთი ვერ მოიძებნა');
    }
    if (String(pass.event_id) !== params.eventId) {
      throw new CheckinError(409, 'WRONG_EVENT', 'ბილეთი ეკუთვნის სხვა ღონისძიებას');
    }
    if (String(pass.status) !== 'active') {
      throw new CheckinError(409, 'REVOKED', 'ბილეთი გაუქმებულია ან არააქტიურია');
    }

    let targetZoneId = params.zoneId ?? null;
    if (!targetZoneId && params.gateId) {
      const gateRow = db
        .prepare('SELECT zone_id FROM entry_gates WHERE id = ?')
        .get(params.gateId) as { zone_id: string | null } | undefined;
      targetZoneId = gateRow?.zone_id ?? null;
    }

    const allowedZones = getAllowedZonesForPass(db, pass, String(pass.allowed_zone_ids_json || '[]'));
    if (targetZoneId && allowedZones.length > 0 && !allowedZones.includes(targetZoneId)) {
      db.prepare(`
        INSERT INTO scan_attempts (id, event_id, gate_id, zone_id, operator_user_id, pass_id, result_code, message)
        VALUES (?, ?, ?, ?, ?, ?, 'WRONG_ZONE', 'ზონაში წვდომა აკრძალულია')
      `).run(generateId('scn'), params.eventId, params.gateId ?? null, targetZoneId, params.operatorUserId, params.passId);

      if (params.isZoneCheckpoint) {
        db.prepare(`
          INSERT INTO access_zone_logs (id, event_id, pass_id, guest_id, zone_id, gate_id, operator_user_id, direction, result, reason)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'denied', 'არასაკმარისი ზონის უფლება')
        `).run(
          generateId('zlog'),
          params.eventId,
          params.passId,
          pass.guest_id ? String(pass.guest_id) : null,
          targetZoneId,
          params.gateId ?? null,
          params.operatorUserId,
          params.zoneDirection ?? 'entry'
        );
      }

      throw new CheckinError(403, 'WRONG_ZONE', 'წვდომა აკრძალულია ამ ზონაში');
    }

    // Internal VIP / Backstage zone checkpoint — MUST NOT double-count event attendance!
    if (params.isZoneCheckpoint && targetZoneId) {
      const zLogId = generateId('zlog');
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
        params.zoneDirection ?? 'entry',
        params.notes ?? 'Zone access granted'
      );

      return {
        idempotentReplay: false,
        zoneOnly: true,
        zoneLogId: zLogId,
      };
    }

    const allowedGates: string[] = JSON.parse(String(pass.allowed_gate_ids_json || '[]'));
    if (params.gateId && allowedGates.length > 0 && !allowedGates.includes(params.gateId)) {
      throw new CheckinError(403, 'WRONG_GATE', 'ეს შესასვლელი არ არის დაშვებული ამ ბილეთისთვის');
    }

    const count = Math.max(1, Math.floor(params.peopleCount));
    const allowReentry = pass.allow_reentry === 1;
    const remaining = computeRemainingAdmissions(Number(pass.allowed_admissions), Number(pass.used_admissions));

    let effectiveIncrement = count;
    if (remaining === 0 && allowReentry && params.isReentry) {
      // Explicit re-entry scan: permit entry without incrementing used_admissions past allowed_admissions
      effectiveIncrement = 0;
    } else {
      const updateResult = db
        .prepare(`
          UPDATE passes
          SET used_admissions = used_admissions + ?
          WHERE id = ? AND event_id = ? AND status = 'active' AND (used_admissions + ?) <= allowed_admissions
        `)
        .run(count, params.passId, params.eventId, count);

      if (updateResult.changes === 0) {
        db.prepare(`
          INSERT INTO scan_attempts (id, event_id, gate_id, zone_id, operator_user_id, pass_id, result_code, message)
          VALUES (?, ?, ?, ?, ?, ?, 'ALREADY_USED', 'დაშვების ლიმიტი ამოწურულია')
        `).run(generateId('scn'), params.eventId, params.gateId ?? null, targetZoneId, params.operatorUserId, params.passId);

        throw new CheckinError(409, 'ALREADY_USED', 'ბილეთი უკვე გამოყენებულია ან დარჩენილი რაოდენობა არასაკმარისია');
      }
    }

    const txId = generateId('adm');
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
      params.notes ?? (effectiveIncrement === 0 ? 'Re-entry permitted' : '')
    );

    const txRow = db.prepare('SELECT * FROM admission_transactions WHERE id = ?').get(txId);
    const updatedPass = db.prepare('SELECT * FROM passes WHERE id = ?').get(params.passId);

    return {
      idempotentReplay: false,
      zoneOnly: false,
      transaction: txRow,
      pass: updatedPass,
    };
  });
}

export function admitGuestWithoutQrTransaction(
  db: DatabaseSync,
  params: {
    eventId: string;
    guestId: string;
    operatorUserId: string;
    gateId?: string | null;
    zoneId?: string | null;
    peopleCount: number;
    idempotencyKey: string;
    notes?: string;
  }
) {
  return runInTransaction(db, () => {
    const existing = db
      .prepare('SELECT * FROM admission_transactions WHERE event_id = ? AND idempotency_key = ?')
      .get(params.eventId, params.idempotencyKey) as Record<string, unknown> | undefined;
    if (existing) {
      return { idempotentReplay: true, transaction: existing };
    }

    const guest = db
      .prepare('SELECT * FROM guests WHERE id = ? AND event_id = ?')
      .get(params.guestId, params.eventId) as Record<string, unknown> | undefined;
    if (!guest) {
      throw new CheckinError(404, 'GUEST_NOT_FOUND', 'სტუმარი ვერ მოიძებნა');
    }

    // Find an existing active pass for this guest, or create a manual_list_entry pass seamlessly
    let pass = db
      .prepare(`
        SELECT * FROM passes
        WHERE event_id = ? AND guest_id = ? AND status = 'active'
        ORDER BY (allowed_admissions - used_admissions) DESC, issued_at ASC
        LIMIT 1
      `)
      .get(params.eventId, params.guestId) as Record<string, unknown> | undefined;

    if (!pass) {
      const membership = db
        .prepare(`
          SELECT glm.*, gl.default_category_id
          FROM guest_list_memberships glm
          JOIN guest_lists gl ON gl.id = glm.guest_list_id
          WHERE glm.guest_id = ? AND gl.event_id = ?
          ORDER BY glm.created_at DESC
          LIMIT 1
        `)
        .get(params.guestId, params.eventId) as Record<string, unknown> | undefined;

      let categoryId = membership?.category_id || membership?.default_category_id;
      if (!categoryId) {
        const fallbackCat = db
          .prepare('SELECT id FROM ticket_categories WHERE event_id = ? AND is_active = 1 LIMIT 1')
          .get(params.eventId) as { id: string } | undefined;
        categoryId = fallbackCat?.id;
      }
      if (!categoryId) {
        throw new CheckinError(400, 'NO_CATEGORY', 'ღონისძიებას არ აქვს აქტიური ბილეთის კატეგორია');
      }

      const allowed = Number(membership?.allowed_attendees ?? 1);
      const newPassId = generateId('pass');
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
      pass = db.prepare('SELECT * FROM passes WHERE id = ?').get(newPassId) as Record<string, unknown>;
    }

    const count = Math.max(1, Math.floor(params.peopleCount));
    const upd = db
      .prepare(`
        UPDATE passes
        SET used_admissions = used_admissions + ?
        WHERE id = ? AND event_id = ? AND status = 'active' AND (used_admissions + ?) <= allowed_admissions
      `)
      .run(count, String(pass.id), params.eventId, count);

    if (upd.changes === 0) {
      throw new CheckinError(409, 'ALREADY_USED', 'სტუმრის დაშვების ლიმიტი უკვე ამოწურულია');
    }

    const txId = generateId('adm');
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
      params.notes ?? 'Manual guest-list admission'
    );

    const txRow = db.prepare('SELECT * FROM admission_transactions WHERE id = ?').get(txId);
    const updatedPass = db.prepare('SELECT * FROM passes WHERE id = ?').get(String(pass.id));
    return { idempotentReplay: false, transaction: txRow, pass: updatedPass };
  });
}

export function reverseAdmissionTransaction(
  db: DatabaseSync,
  params: {
    organizationId: string;
    eventId: string;
    transactionId: string;
    operatorUserId: string;
    reason: string;
  }
) {
  return runInTransaction(db, () => {
    const original = db
      .prepare(`
        SELECT * FROM admission_transactions
        WHERE id = ? AND event_id = ?
      `)
      .get(params.transactionId, params.eventId) as Record<string, unknown> | undefined;

    if (!original) {
      throw new CheckinError(404, 'TX_NOT_FOUND', 'შესვლის ჩანაწერი ვერ მოიძებნა');
    }
    if (String(original.action_type) !== 'admit' || String(original.status) !== 'committed') {
      throw new CheckinError(409, 'ALREADY_REVERSED', 'ეს შესვლა უკვე გაუქმებულია');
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

    const reversalId = generateId('rev');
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
      params.reason || 'სუპერვაიზერის მიერ გაუქმებული შეცდომა'
    );

    writeAuditLog(db, {
      organizationId: params.organizationId,
      eventId: params.eventId,
      actorUserId: params.operatorUserId,
      action: 'ADMISSION_REVERSED',
      targetType: 'admission_transaction',
      targetId: params.transactionId,
      before: { status: 'committed', peopleCount },
      after: { status: 'reversed', reversalId, reason: params.reason },
    });

    return {
      reversalId,
      reversedTransactionId: params.transactionId,
      restoredCount: peopleCount,
    };
  });
}
