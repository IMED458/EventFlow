import { deleteApp, initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  User,
  connectAuthEmulator,
} from 'firebase/auth';
import { doc, getDoc, writeBatch } from 'firebase/firestore';
import { PermissionCode, RoleCode, hasPermission, resolveEffectivePermissions } from '../lib/domain';
import { firebaseConfig, getFirebase } from './app';
import { C, Row, db, getRow, ref } from './store';
import { ApiError, genId, nowIso } from './util';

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

function waitForAuth(): Promise<User | null> {
  const { auth } = getFirebase();
  if (auth.currentUser) return Promise.resolve(auth.currentUser);
  return new Promise((resolve) => {
    const unsub = onAuthStateChanged(auth, (u) => {
      unsub();
      resolve(u);
    });
  });
}

async function loadMember(user: User): Promise<SessionUser> {
  const m = await getRow(C.members, user.uid);
  if (!m || m.is_active !== true) {
    throw new ApiError(403, 'NO_ACCESS', 'ორგანიზაციაში წვდომა შეჩერებულია ან ანგარიში არ არის დამატებული');
  }
  const org = await getRow(C.orgs, m.org_id);
  const ctx = {
    id: user.uid,
    email: String(m.email || user.email || ''),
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
  const user = await waitForAuth();
  if (!user) throw new ApiError(401, 'UNAUTHENTICATED', 'ავტორიზაცია აუცილებელია');
  current = await loadMember(user);
  return current;
}

export async function requireUser(): Promise<SessionUser> {
  if (current && getFirebase().auth.currentUser?.uid === current.id) return current;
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
  if (code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found') || code.includes('invalid-email')) {
    return 'არასწორი ელ. ფოსტა ან პაროლი';
  }
  if (code.includes('too-many-requests')) return 'ძალიან ბევრი მცდელობა, სცადეთ მოგვიანებით';
  if (code.includes('email-already-in-use')) return 'ამ ელ. ფოსტით მომხმარებელი უკვე არსებობს';
  if (code.includes('weak-password')) return 'პაროლი უნდა იყოს მინიმუმ 8 სიმბოლო';
  if (code.includes('network')) return 'ინტერნეტთან კავშირი ვერ დამყარდა';
  if (code.includes('operation-not-allowed')) return 'Firebase-ში ჩართეთ Email/Password ავტორიზაცია';
  return err instanceof Error ? err.message : 'ავტორიზაციის შეცდომა';
}

export async function login(email: string, password: string): Promise<SessionUser> {
  try {
    await signInWithEmailAndPassword(getFirebase().auth, email.trim(), password);
  } catch (err) {
    throw new ApiError(401, 'BAD_LOGIN', authMessage(err));
  }
  try {
    return await me();
  } catch (err) {
    await signOut(getFirebase().auth);
    throw err;
  }
}

export async function logout() {
  current = null;
  await signOut(getFirebase().auth);
}

export async function setupStatus() {
  const snap = await getDoc(doc(db(), C.meta, 'setup'));
  return { needsSetup: !snap.exists(), demoMode: false };
}

/** First run: creates the organisation and makes this account super_admin. */
export async function setupFirstAdmin(input: { organizationName: string; fullName: string; email: string; password: string }) {
  const { auth } = getFirebase();
  const status = await setupStatus();
  if (!status.needsSetup) throw new ApiError(403, 'ALREADY_SETUP', 'სისტემა უკვე ინიციალიზებულია');
  let user: User;
  try {
    user = (await createUserWithEmailAndPassword(auth, input.email.trim(), input.password)).user;
  } catch (err) {
    throw new ApiError(400, 'SETUP_FAILED', authMessage(err));
  }
  const orgId = genId('org');
  const b = writeBatch(db());
  b.set(ref(C.orgs, orgId), {
    name: input.organizationName.trim(),
    default_language: 'ka',
    timezone: 'Asia/Tbilisi',
    created_at: nowIso(),
  });
  b.set(ref(C.members, user.uid), {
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
  b.set(doc(db(), C.meta, 'setup'), { org_id: orgId, created_at: nowIso() });
  await b.commit();
  return me();
}

/**
 * Creates a staff login without signing the admin out: a throw-away secondary
 * Firebase app does the sign-up, then the admin writes the member record.
 */
export async function createStaffAccount(email: string, password: string): Promise<string> {
  const secondary = initializeApp({ ...firebaseConfig, projectId: getFirebase().app.options.projectId }, `staff-${Date.now()}`);
  const secondaryAuth = getAuth(secondary);
  const primaryAuth = getFirebase().auth as unknown as { emulatorConfig?: { host: string; port: number } };
  if (primaryAuth.emulatorConfig) {
    connectAuthEmulator(secondaryAuth, `http://${primaryAuth.emulatorConfig.host}:${primaryAuth.emulatorConfig.port}`, { disableWarnings: true });
  }
  try {
    const cred = await createUserWithEmailAndPassword(secondaryAuth, email.trim(), password);
    await signOut(secondaryAuth);
    return cred.user.uid;
  } catch (err) {
    throw new ApiError(409, 'STAFF_CREATE_FAILED', authMessage(err));
  } finally {
    await deleteApp(secondary);
  }
}

export async function changeOwnPassword(newPassword: string) {
  const u = getFirebase().auth.currentUser;
  if (!u) throw new ApiError(401, 'UNAUTHENTICATED', 'ავტორიზაცია აუცილებელია');
  try {
    await updatePassword(u, newPassword);
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code.includes('requires-recent-login')) {
      throw new ApiError(400, 'RELOGIN', 'პაროლის შესაცვლელად გამოდით და თავიდან შედით სისტემაში');
    }
    throw new ApiError(400, 'PASSWORD_FAILED', authMessage(err));
  }
}

export async function sendReset(email: string) {
  try {
    await sendPasswordResetEmail(getFirebase().auth, email.trim());
  } catch {
    // never reveal whether the account exists
  }
}

export function invalidateSession() {
  current = null;
}

export type { Row };
