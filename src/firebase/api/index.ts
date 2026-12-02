import * as session from '../session';
import { ApiError } from '../util';
import * as checkin from './checkin';
import * as events from './events';
import * as guests from './guests';
import * as invites from './invites';
import * as passes from './passes';
import * as reports from './reports';
import * as staff from './staff';

// Every page calls the same REST-style paths; this router answers them in the
// browser, storing data through the EventFlow Worker (Cloudflare D1).

type Handler = (m: RegExpMatchArray, body: any, params: URLSearchParams) => Promise<unknown>;
const routes: Array<[string, RegExp, Handler]> = [];
const on = (method: string, pattern: string, h: Handler) =>
  routes.push([method, new RegExp(`^${pattern.replace(/:(\w+)/g, '([^/]+)')}$`), h]);

// auth / org / staff
on('GET', '/auth/setup-status', () => session.setupStatus());
on('POST', '/auth/setup', async (_m, b) => ({ user: await session.setupFirstAdmin(b), token: 'firebase' }));
on('POST', '/auth/login', async (_m, b) => ({ user: await session.login(String(b?.email || ''), String(b?.password || '')), token: 'firebase' }));
on('POST', '/auth/logout', async () => { await session.logout(); return { ok: true }; });
on('GET', '/auth/me', async () => ({ user: await session.me() }));
on('PATCH', '/auth/profile', (_m, b) => staff.updateProfile(b));
on('POST', '/auth/forgot-password', async () => ({ ok: true, message: 'პაროლის აღსადგენად მიმართეთ ადმინისტრატორს — ის „თანამშრომლებში“ ახალ პაროლს დაგიყენებთ' }));
on('POST', '/auth/reset-password', async () => {
  throw new ApiError(400, 'ASK_ADMIN', 'პაროლის აღსადგენად მიმართეთ ადმინისტრატორს');
});
on('GET', '/organization', () => staff.getOrganization());
on('PATCH', '/organization', (_m, b) => staff.patchOrganization(b));
on('GET', '/roles', () => staff.listRoles());
on('GET', '/staff', () => staff.listStaff());
on('POST', '/staff/invite', (_m, b) => staff.inviteStaff(b));
on('PATCH', '/staff/:id', (m, b) => staff.patchStaff(m[1], b));
on('DELETE', '/staff/:id', (m) => staff.deleteStaff(m[1]));
on('POST', '/staff/:id/reset-password', (m) => staff.resetStaffPassword(m[1]));
on('GET', '/ai/status', async () => ({ configured: false, provider: 'Google AI Studio', model: '' }));
on('POST', '/ai/event-draft', async () => {
  throw new ApiError(503, 'AI_NOT_CONFIGURED', 'AI ასისტენტი ამ ვერსიაში გამორთულია');
});

// events
on('GET', '/events', () => events.listEvents());
on('POST', '/events', (_m, b) => events.createEvent(b));
on('GET', '/events/:id', (m) => events.getEvent(m[1]));
on('PATCH', '/events/:id', (m, b) => events.patchEvent(m[1], b));
on('DELETE', '/events/:id', (m) => events.deleteEvent(m[1]));
on('GET', '/events/:id/stats', (m) => events.getEventStats(m[1]));
on('GET', '/events/:id/summary', (m) => reports.summary(m[1]));
on('GET', '/events/:id/reports', (m) => reports.reports(m[1]));
on('POST', '/events/:id/zones', (m, b) => events.createZone(m[1], b));
on('POST', '/events/:id/gates', (m, b) => events.createGate(m[1], b));
on('GET', '/events/:id/staff', (m) => staff.listEventStaff(m[1]));
on('POST', '/events/:id/staff', (m, b) => staff.assignEventStaff(m[1], b));

// categories / lists / guests
on('GET', '/events/:id/categories', (m) => guests.listCategories(m[1]));
on('POST', '/events/:id/categories', (m, b) => guests.createCategory(m[1], b));
on('PATCH', '/events/:id/categories/:cid', (m, b) => guests.patchCategory(m[1], m[2], b));
on('GET', '/events/:id/guest-lists', (m) => guests.listGuestLists(m[1]));
on('POST', '/events/:id/guest-lists', (m, b) => guests.createGuestList(m[1], b));
on('GET', '/events/:id/guests', (m, _b, p) => guests.listGuests(m[1], p));
on('POST', '/events/:id/guests', (m, b) => guests.createGuest(m[1], b));
on('POST', '/events/:id/guests/import', (m, b) => guests.importGuests(m[1], b));
on('POST', '/events/:id/guests/bulk-delete', (m, b) => guests.deleteGuests(m[1], Array.isArray(b?.guestIds) ? b.guestIds : []));
on('PATCH', '/events/:id/guests/:gid', (m, b) => guests.patchGuest(m[1], m[2], b));
on('DELETE', '/events/:id/guests/:gid', (m) => guests.deleteGuests(m[1], [m[2]]));

// passes & designs
on('GET', '/events/:id/passes', (m, _b, p) => passes.listPasses(m[1], p));
on('GET', '/events/:id/batches', (m, _b, p) => passes.listBatches(m[1], p));
on('POST', '/events/:id/passes/batch', (m, b) => passes.issueBatch(m[1], b));
on('POST', '/events/:id/passes/issue-bundle', (m, b) => passes.issueBundle(m[1], b));
on('POST', '/events/:id/passes/bulk-qr', (m, b) => passes.bulkQr(m[1], b));
on('POST', '/events/:id/passes/delete-all', (m, b) => passes.deleteAllPasses(m[1], b));
on('POST', '/events/:id/passes/mark', (m, b) => passes.markPasses(m[1], b));
on('POST', '/events/:id/passes/:pid/revoke', (m, b) => passes.revokePass(m[1], m[2], b));
on('POST', '/events/:id/passes/:pid/reissue', (m) => passes.reissuePass(m[1], m[2]));
on('POST', '/events/:id/passes/:pid/assign-guest', (m, b) => passes.assignGuest(m[1], m[2], b));
on('GET', '/events/:id/passes/:pid/qr', (m) => passes.passQr(m[1], m[2]));
on('GET', '/events/:id/templates', (m) => passes.listTemplates(m[1]));
on('POST', '/events/:id/templates', (m, b) => passes.createTemplate(m[1], b));
on('POST', '/events/:id/templates/restore-defaults', (m) => passes.restoreDefaultTemplates(m[1]));
on('PATCH', '/events/:id/templates/:tid', (m, b) => passes.patchTemplate(m[1], m[2], b));
on('POST', '/events/:id/templates/:tid/duplicate', (m) => passes.duplicateTemplate(m[1], m[2]));
on('POST', '/events/:id/invitation-artifacts', (m, b) => passes.recordArtifacts(m[1], b));

// check-in
on('POST', '/checkin/verify', (_m, b) => checkin.verify(b));
on('POST', '/checkin/admit', (_m, b) => checkin.admit(b));
on('POST', '/checkin/scan', (_m, b) => checkin.scanAndAdmit(b));
on('POST', '/events/:id/checkin/verify', (m, b) => checkin.verify({ ...b, hintEventId: m[1] }));
on('POST', '/events/:id/checkin/admit', (_m, b) => checkin.admit(b));
on('POST', '/events/:id/checkin/manual-guest', (m, b) => checkin.manualGuest(m[1], b));
on('POST', '/events/:id/checkin/reverse', (m, b) => checkin.reverse(m[1], b));
on('GET', '/events/:id/checkin/logs', (m, _b, p) => checkin.logs(m[1], p));
on('GET', '/events/:id/audit-logs', (m) => checkin.auditLogs(m[1]));

// invitation link — admin
on('GET', '/events/:id/invites', (m) => invites.getInvites(m[1]));
on('PUT', '/events/:id/invites/settings', (m, b) => invites.saveInviteSettings(m[1], b));
on('POST', '/events/:id/invites/status', (m, b) => invites.setInviteStatus(m[1], b));
on('POST', '/events/:id/invites/regenerate-link', (m) => invites.regenerateLink(m[1]));
on('POST', '/events/:id/invites/disable', (m) => invites.disableInviteLink(m[1]));
on('POST', '/events/:id/invites/delete', (m) => invites.deleteInviteLink(m[1]));
on('GET', '/events/:id/invites/links', (m) => invites.listLinks(m[1]));
on('POST', '/events/:id/invites/links', (m, b) => invites.createLink(m[1], b));
on('POST', '/events/:id/invites/links/:token/status', (m, b) => invites.setLinkStatus(m[1], decodeURIComponent(m[2]), b));
on('POST', '/events/:id/invites/links/:token/delete', (m) => invites.deleteLink(m[1], decodeURIComponent(m[2])));
on('GET', '/events/:id/invites/registrations', (m, _b, p) => invites.listRegistrations(m[1], p));
on('POST', '/events/:id/invites/registrations', (m, b) => invites.adminCreateRegistration(m[1], b));
on('GET', '/events/:id/invites/registrations/:rid', (m) => invites.registrationDetail(m[1], m[2]));
on('PATCH', '/events/:id/invites/registrations/:rid', (m, b) => invites.adminEdit(m[1], m[2], b));
on('POST', '/events/:id/invites/registrations/:rid/add', (m, b) => invites.adminAdd(m[1], m[2], b));
on('POST', '/events/:id/invites/registrations/:rid/quantity', (m, b) => invites.adminSetQuantity(m[1], m[2], b));
on('POST', '/events/:id/invites/registrations/:rid/revoke-all', (m, b) => invites.adminRevokeAll(m[1], m[2], b));
on('POST', '/events/:id/invites/registrations/:rid/block', (m, b) => invites.adminBlock(m[1], m[2], b));
on('POST', '/events/:id/invites/passes/:pid/revoke', (m, b) => invites.adminRevokePass(m[1], m[2], b));
on('POST', '/events/:id/invites/passes/:pid/reactivate', (m) => invites.adminReactivatePass(m[1], m[2]));

// invitation link — guests (no login)
on('GET', '/public/invite/:token', (m) => invites.publicEvent(decodeURIComponent(m[1])));
on('POST', '/public/invite/:token/start', (m, b) => invites.publicRegister(decodeURIComponent(m[1]), b));
on('GET', '/public/invite/:token/passes', (m, b) => invites.publicPasses(decodeURIComponent(m[1]), String(b?.session || '')));

function friendlyError(err: unknown): unknown {
  if (err instanceof ApiError) return err;
  const code = (err as { code?: string })?.code || '';
  if (code === 'unavailable') return new ApiError(503, 'OFFLINE', 'ინტერნეტთან კავშირი ვერ დამყარდა. სცადეთ ხელახლა.');
  if (code === 'resource-exhausted' || /limit|exceeded/i.test(String((err as Error)?.message))) {
    return new ApiError(429, 'QUOTA', 'სერვერის დღიური ლიმიტი ამოიწურა — განახლდება 04:00-ზე (თბილისის დრო)');
  }
  if (code === 'conflict') return new ApiError(409, 'CONFLICT', 'ერთდროული ცვლილება — სცადეთ ხელახლა');
  if (code) return new ApiError(500, code, (err as Error).message);
  return err;
}

/** Same contract as the old fetch('/api' + path): resolves with JSON, rejects with Error(message). */
export async function request<T = unknown>(method: string, fullPath: string, body?: unknown): Promise<T> {
  const [path, qs = ''] = fullPath.split('?');
  const params = new URLSearchParams(qs);
  for (const [m, re, h] of routes) {
    if (m !== method.toUpperCase()) continue;
    const match = path.match(re);
    if (!match) continue;
    try {
      return (await h(match, body ?? {}, params)) as T;
    } catch (err) {
      throw friendlyError(err);
    }
  }
  throw new ApiError(404, 'NO_ROUTE', `Unknown API route: ${method} ${path}`);
}
