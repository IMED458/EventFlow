import { where } from '../fs';
import { RoleCode } from '../../lib/domain';
import { changeOwnPassword, createStaffAccount, invalidateSession, requirePerm, requireUser, setStaffPassword } from '../session';
import { C, Row, auditOp, byEvent, commitInChunks, getMany, getRow, listRows, ref } from '../store';
import { ApiError, nowIso } from '../util';
import { assertEventAccess } from './events';

const ROLE_NAMES: Record<RoleCode, [string, string]> = {
  super_admin: ['სუპერ ადმინისტრატორი', 'Super Admin'],
  org_admin: ['ორგანიზაციის ადმინისტრატორი', 'Organization Admin'],
  event_manager: ['ღონისძიების მენეჯერი', 'Event Manager'],
  ticket_manager: ['ბილეთების მენეჯერი', 'Ticket Manager'],
  door_supervisor: ['შესასვლელის ზედამხედველი', 'Door Supervisor'],
  door_staff: ['შესასვლელის თანამშრომელი', 'Door Staff'],
  vip_staff: ['VIP თანამშრომელი', 'VIP Staff'],
  analyst: ['ანალიტიკოსი', 'Analyst'],
};

function staffRow(m: Row) {
  const code = m.role_code as RoleCode;
  return {
    id: m.id,
    email: m.email,
    full_name: m.full_name,
    phone: m.phone || '',
    is_active: m.is_active ? 1 : 0,
    created_at: m.created_at,
    role_id: `role_${code}`,
    role_code: code,
    role_name_ka: ROLE_NAMES[code]?.[0] || code,
    role_name_en: ROLE_NAMES[code]?.[1] || code,
    custom_grants_json: JSON.stringify(m.custom_grants || []),
    custom_revokes_json: JSON.stringify(m.custom_revokes || []),
  };
}

export async function updateProfile(body: Row) {
  const u = await requireUser();
  const update: Row = { updated_at: nowIso() };
  if (typeof body.fullName === 'string' && body.fullName.trim().length >= 2) update.full_name = body.fullName.trim();
  if (typeof body.phone === 'string') update.phone = body.phone.trim();
  await commitInChunks([(b) => b.update(ref(C.members, u.id), update)]);
  if (body.newPassword) {
    if (String(body.newPassword).length < 8) throw new ApiError(400, 'VALIDATION', 'პაროლი უნდა იყოს მინიმუმ 8 სიმბოლო');
    await changeOwnPassword(String(body.newPassword));
  }
  invalidateSession();
  return { ok: true };
}

export async function getOrganization() {
  const u = await requireUser();
  const org = await getRow(C.orgs, u.organizationId);
  return { organization: org };
}

export async function patchOrganization(body: Row) {
  const u = await requirePerm('org:manage');
  const update: Row = {};
  if (body.name) update.name = String(body.name);
  if (body.default_language) update.default_language = String(body.default_language);
  if (body.timezone) update.timezone = String(body.timezone);
  await commitInChunks([(b) => b.update(ref(C.orgs, u.organizationId), update)]);
  invalidateSession();
  return { organization: await getRow(C.orgs, u.organizationId) };
}

export async function listStaff() {
  const u = await requirePerm('staff:view');
  const members = await listRows(C.members, where('org_id', '==', u.organizationId));
  members.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const assignments = await listRows(C.eventStaff, where('org_id', '==', u.organizationId));
  const events = await getMany(C.events, assignments.map((a) => a.event_id));
  const gates = await getMany(C.gates, assignments.map((a) => a.assigned_gate_id));
  return {
    staff: members.map(staffRow),
    eventAssignments: assignments.map((a) => ({
      ...a,
      event_name: events.get(a.event_id)?.name || '',
      gate_name: a.assigned_gate_id ? gates.get(a.assigned_gate_id)?.name || null : null,
      allowed_zone_ids_json: JSON.stringify(a.allowed_zone_ids || []),
    })),
  };
}

export async function inviteStaff(body: Row) {
  const u = await requirePerm('staff:manage');
  const email = String(body.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ApiError(400, 'VALIDATION', 'მიუთითეთ სწორი ელ. ფოსტა');
  if (!body.fullName || String(body.fullName).trim().length < 2) throw new ApiError(400, 'VALIDATION', 'მიუთითეთ სახელი');
  if (!body.password || String(body.password).length < 8) throw new ApiError(400, 'VALIDATION', 'პაროლი უნდა იყოს მინიმუმ 8 სიმბოლო');
  const roleCode = String(body.roleCode) as RoleCode;
  if (!ROLE_NAMES[roleCode] || roleCode === 'super_admin') throw new ApiError(400, 'VALIDATION', 'არასწორი როლი');

  let uid: string;
  let restored = false;
  const tomb = await getRow('deletedMembers', email);
  if (tomb?.uid) {
    // the login still exists: give it access again with the password entered now
    uid = String(tomb.uid);
    restored = true;
    await setStaffPassword(uid, String(body.password));
  } else {
    uid = await createStaffAccount(email, String(body.password));
  }
  const ops = [
    (b: import('../fs').WriteBatch) => b.set(ref(C.members, uid), {
      email,
      full_name: String(body.fullName).trim(),
      phone: String(body.phone || ''),
      org_id: u.organizationId,
      role_code: roleCode,
      custom_grants: [],
      custom_revokes: [],
      is_active: true,
      created_at: nowIso(),
    }),
  ];
  if (body.eventId) {
    ops.push((b) => b.set(ref(C.eventStaff, `${body.eventId}_${uid}`), {
      org_id: u.organizationId,
      event_id: String(body.eventId),
      user_id: uid,
      role_code: roleCode,
      role_id: `role_${roleCode}`,
      assigned_gate_id: body.assignedGateId ?? null,
      allowed_zone_ids: body.allowedZoneIds || [],
      is_active: true,
      created_at: nowIso(),
    }));
  }
  ops.push(auditOp({ orgId: u.organizationId, eventId: body.eventId ?? null, actorId: u.id, action: 'STAFF_INVITED', targetType: 'user', targetId: uid, after: { email, roleCode } }));
  if (restored) ops.push((b) => b.delete(ref('deletedMembers', email)));
  await commitInChunks(ops);
  return { id: uid, restored };
}

export async function patchStaff(userId: string, body: Row) {
  const u = await requirePerm('staff:manage');
  const m = await getRow(C.members, userId);
  if (!m || m.org_id !== u.organizationId) throw new ApiError(404, 'NOT_FOUND', 'თანამშრომელი ვერ მოიძებნა');
  if (userId === u.id && body.isActive === false) throw new ApiError(400, 'VALIDATION', 'საკუთარი ანგარიშის გათიშვა არ შეიძლება');
  const update: Row = { updated_at: nowIso() };
  if (typeof body.fullName === 'string') {
    if (body.fullName.trim().length < 2) throw new ApiError(400, 'VALIDATION', 'სახელი ძალიან მოკლეა');
    update.full_name = body.fullName.trim();
  }
  if (typeof body.phone === 'string') update.phone = body.phone.trim();
  if (body.roleCode === 'super_admin' && u.orgRoleCode !== 'super_admin') throw new ApiError(403, 'FORBIDDEN', 'სუპერ ადმინს მხოლოდ სუპერ ადმინი ნიშნავს');
  if (userId === u.id && body.roleCode && body.roleCode !== m.role_code) throw new ApiError(400, 'VALIDATION', 'საკუთარი როლის შეცვლა არ შეიძლება');
  if (body.isActive !== undefined) update.is_active = Boolean(body.isActive);
  if (body.roleCode) update.role_code = String(body.roleCode);
  if (body.customGrants !== undefined) update.custom_grants = body.customGrants;
  if (body.customRevokes !== undefined) update.custom_revokes = body.customRevokes;
  await commitInChunks([
    (b) => b.update(ref(C.members, userId), update),
    auditOp({ orgId: u.organizationId, actorId: u.id, action: 'STAFF_UPDATED', targetType: 'user', targetId: userId, after: body }),
  ]);
  return { ok: true };
}

export async function listEventStaff(eventId: string) {
  const u = await requirePerm('staff:view');
  await assertEventAccess(u, eventId);
  const rows = await byEvent(C.eventStaff, eventId);
  const members = await getMany(C.members, rows.map((r) => r.user_id));
  const gates = await getMany(C.gates, rows.map((r) => r.assigned_gate_id));
  return {
    staff: rows.map((r) => ({
      ...r,
      full_name: members.get(r.user_id)?.full_name || '',
      email: members.get(r.user_id)?.email || '',
      role_name_ka: ROLE_NAMES[r.role_code as RoleCode]?.[0] || r.role_code,
      gate_name: r.assigned_gate_id ? gates.get(r.assigned_gate_id)?.name || null : null,
      allowed_zone_ids_json: JSON.stringify(r.allowed_zone_ids || []),
      is_active: r.is_active ? 1 : 0,
    })),
  };
}

export async function assignEventStaff(eventId: string, body: Row) {
  const u = await requirePerm('staff:manage');
  await assertEventAccess(u, eventId);
  if (!body.userId || !body.roleCode) throw new ApiError(400, 'VALIDATION', 'არასწორი მონაცემები');
  await commitInChunks([
    (b) => b.set(ref(C.eventStaff, `${eventId}_${body.userId}`), {
      org_id: u.organizationId,
      event_id: eventId,
      user_id: String(body.userId),
      role_code: String(body.roleCode),
      role_id: `role_${body.roleCode}`,
      assigned_gate_id: body.assignedGateId ?? null,
      allowed_zone_ids: body.allowedZoneIds || [],
      is_active: body.isActive !== false,
      created_at: nowIso(),
    }),
    auditOp({ orgId: u.organizationId, eventId, actorId: u.id, action: 'EVENT_STAFF_ASSIGNED', targetType: 'user', targetId: String(body.userId), after: body }),
  ]);
  return { ok: true };
}

export async function listRoles() {
  return {
    roles: (Object.keys(ROLE_NAMES) as RoleCode[]).map((code) => ({ id: `role_${code}`, code, name_ka: ROLE_NAMES[code][0], name_en: ROLE_NAMES[code][1] })),
    permissions: [],
    rolePermissions: [],
  };
}


/** Sends Firebase's password-reset email to a staff member (setting another user's password needs a server). */
export async function resetStaffPassword(userId: string) {
  const u = await requirePerm('staff:manage');
  const m = await getRow(C.members, userId);
  if (!m || m.org_id !== u.organizationId) throw new ApiError(404, 'NOT_FOUND', 'თანამშრომელი ვერ მოიძებნა');
  // no e-mail service: a new temporary password is set and shown to the organiser
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  const tempPassword = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  await setStaffPassword(userId, tempPassword);
  await commitInChunks([auditOp({ orgId: u.organizationId, actorId: u.id, action: 'STAFF_PASSWORD_RESET', targetType: 'user', targetId: userId })]);
  return { ok: true, email: m.email, tempPassword };
}

/**
 * Removes a staff member: their access is gone immediately (no member record =
 * no login into EventFlow). A tombstone lets the same e-mail be re-added later.
 */
export async function deleteStaff(userId: string) {
  const u = await requirePerm('staff:manage');
  if (userId === u.id) throw new ApiError(400, 'VALIDATION', 'საკუთარი ანგარიშის წაშლა არ შეიძლება');
  const m = await getRow(C.members, userId);
  if (!m || m.org_id !== u.organizationId) throw new ApiError(404, 'NOT_FOUND', 'თანამშრომელი ვერ მოიძებნა');
  if (m.role_code === 'super_admin' && u.orgRoleCode !== 'super_admin') throw new ApiError(403, 'FORBIDDEN', 'სუპერ ადმინს მხოლოდ სუპერ ადმინი შლის');
  const assignments = await listRows(C.eventStaff, where('user_id', '==', userId));
  await commitInChunks([
    ...assignments.map((a) => (b: import('../fs').WriteBatch) => b.delete(ref(C.eventStaff, a.id))),
    (b) => b.set(ref('deletedMembers', String(m.email).toLowerCase()), { uid: userId, email: m.email, full_name: m.full_name, org_id: m.org_id, deleted_at: nowIso(), deleted_by: u.id }),
    (b) => b.delete(ref(C.members, userId)),
    auditOp({ orgId: u.organizationId, actorId: u.id, action: 'STAFF_DELETED', targetType: 'user', targetId: userId, before: { email: m.email, role: m.role_code } }),
  ]);
  return { ok: true };
}
