import { writeBatch } from './fs';
import { PermissionCode, RoleCode, hasPermission, resolveEffectivePermissions } from '../lib/domain';
import { apiCall, getToken, setToken } from './app';
import { C, Row, getRow, ref } from './store';
import { ApiError, genId, nowIso } from './util';

// Logins live in the EventFlow Worker (e-mail + password, session token).
// What a person may do comes from their `members` record, as before.

export interface SessionUser {
  id: string;
  email: string;
  fullName: string;
  phone: string;
  organizationId: string;
  organizationName: string;
  orgRoleCode: RoleCode;
  customGrants: string[];
  customRevokes: string[];
  permissions: PermissionCode[];
}

let current: SessionUser | null = null;

async function loadMember(uid: string, email: string): Promise<SessionUser> {
  const m = await getRow(C.members, uid);
  if (!m || m.is_active !== true) {
    throw new ApiError(403, 'NO_ACCESS', 'ორგანიზაციაში წვდომა შეჩერებულია ან ანგარიში არ არის დამატებული');
  }
  const org = await getRow(C.orgs, m.org_id);
  const ctx = {
    id: uid,
    email: String(m.email || email || ''),
    fullName: String(m.full_name || ''),
    phone: String(m.phone || ''),
    organizationId: String(m.org_id),
    organizationName: String(org?.name || ''),
    orgRoleCode: m.role_code as RoleCode,
    customGrants: (m.custom_grants || []) as string[],
    customRevokes: (m.custom_revokes || []) as string[],
  };
  return { ...ctx, permissions: Array.from(resolveEffectivePermissions(ctx.orgRoleCode, ctx.customGrants, ctx.customRevokes)) };
}

export async function me(): Promise<SessionUser> {
  if (!getToken()) throw new ApiError(401, 'UNAUTHENTICATED', 'ავტორიზაცია აუცილებელია');
  let who: { uid: string; email: string };
  try {
    who = await apiCall<{ uid: string; email: string }>('/auth/me');
  } catch (err) {
    if ((err as { status?: number }).status === 401) {
      setToken('');
      current = null;
      throw new ApiError(401, 'UNAUTHENTICATED', 'ავტორიზაცია აუცილებელია');
    }
    throw err;
  }
  current = await loadMember(who.uid, who.email);
  return current;
}

export async function requireUser(): Promise<SessionUser> {
  if (current && getToken()) return current;
  return me();
}

export async function requirePerm(perm: PermissionCode): Promise<SessionUser> {
  const u = await requireUser();
  if (!hasPermission(u.orgRoleCode, perm, u.customGrants, u.customRevokes)) {
    throw new ApiError(403, 'FORBIDDEN', 'არასაკმარისი უფლებები ამ ოპერაციისთვის');
  }
  return u;
}

function authMessage(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  if (code === 'invalid-credential' || code === 'invalid-email') return 'არასწორი ელ. ფოსტა ან პაროლი';
  if (code === 'email-already-in-use') return 'ამ ელ. ფოსტით მომხმარებელი უკვე არსებობს';
  if (code === 'weak-password') return 'პაროლი უნდა იყოს მინიმუმ 8 სიმბოლო';
  if (code === 'unavailable') return 'ინტერნეტთან კავშირი ვერ დამყარდა';
  return err instanceof Error ? err.message : 'ავტორიზაციის შეცდომა';
}

export async function login(email: string, password: string): Promise<SessionUser> {
  current = null;
  try {
    const res = await apiCall<{ token: string }>('/auth/login', { email: email.trim(), password });
    setToken(res.token);
  } catch (err) {
    throw new ApiError(401, 'BAD_LOGIN', authMessage(err));
  }
  try {
    return await me();
  } catch (err) {
    await logout();
    throw err;
  }
}

export async function logout() {
  current = null;
  try {
    if (getToken()) await apiCall('/auth/logout', {});
  } catch {
    // signing out locally is enough
  }
  setToken('');
}

export async function setupStatus() {
  const setup = await getRow(C.meta, 'setup');
  return { needsSetup: !setup, demoMode: false };
}

/** First run: creates the organisation and makes this account super_admin. */
export async function setupFirstAdmin(input: { organizationName: string; fullName: string; email: string; password: string }) {
  const status = await setupStatus();
  if (!status.needsSetup) throw new ApiError(403, 'ALREADY_SETUP', 'სისტემა უკვე ინიციალიზებულია');
  let uid: string;
  try {
    const res = await apiCall<{ uid: string; token: string }>('/auth/signup', { mode: 'setup', email: input.email.trim(), password: input.password });
    uid = res.uid;
    setToken(res.token);
  } catch (err) {
    if ((err as { code?: string }).code === 'already-setup') throw new ApiError(403, 'ALREADY_SETUP', 'სისტემა უკვე ინიციალიზებულია');
    throw new ApiError(400, 'SETUP_FAILED', authMessage(err));
  }
  const orgId = genId('org');
  const b = writeBatch();
  b.set(ref(C.orgs, orgId), {
    name: input.organizationName.trim(),
    default_language: 'ka',
    timezone: 'Asia/Tbilisi',
    created_at: nowIso(),
  });
  b.set(ref(C.members, uid), {
    email: input.email.trim().toLowerCase(),
    full_name: input.fullName.trim(),
    phone: '',
    org_id: orgId,
    role_code: 'super_admin',
    custom_grants: [],
    custom_revokes: [],
    is_active: true,
    created_at: nowIso(),
  });
  b.set(ref(C.meta, 'setup'), { org_id: orgId, created_at: nowIso() });
  await b.commit();
  return me();
}

/** Creates a staff login (the admin stays signed in). */
export async function createStaffAccount(email: string, password: string): Promise<string> {
  try {
    return (await apiCall<{ uid: string }>('/auth/signup', { mode: 'staff', email: email.trim(), password })).uid;
  } catch (err) {
    throw new ApiError(409, 'STAFF_CREATE_FAILED', authMessage(err));
  }
}

/** An organiser sets a staff member's password. */
export async function setStaffPassword(uid: string, password: string) {
  try {
    await apiCall('/auth/admin-password', { uid, newPassword: password });
  } catch (err) {
    throw new ApiError(400, 'PASSWORD_FAILED', authMessage(err));
  }
}

export async function changeOwnPassword(newPassword: string) {
  try {
    await apiCall('/auth/password', { newPassword });
  } catch (err) {
    throw new ApiError(400, 'PASSWORD_FAILED', authMessage(err));
  }
}

/** There is no e-mail service: passwords are reset by an administrator. */
export async function sendReset(_email: string) {
  // intentionally empty
}

export function invalidateSession() {
  current = null;
}

export type { Row };
