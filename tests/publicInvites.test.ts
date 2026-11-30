import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import { getDb, closeDb } from '../src/server/db';
import { seedDatabaseIfEmpty } from '../src/server/seed';
import { createApiRouter } from '../src/server/routes';
import { resetInviteRateLimits } from '../src/server/inviteRoutes';
import { normalizePhone, splitFullName } from '../src/lib/phone';

let baseUrl = '';
let server: http.Server;
let adminToken = '';

async function api(path: string, opts: { method?: string; body?: unknown; token?: string } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

test.before(async () => {
  process.env.SQLITE_DB_PATH = ':memory:';
  process.env.ENABLE_DEMO_SEED = 'true';
  process.env.SMS_PROVIDER = 'test';
  const db = getDb(':memory:');
  await seedDatabaseIfEmpty(db);
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use('/api', createApiRouter(db));
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
      resolve();
    });
  });
  const login = await api('/auth/login', { method: 'POST', body: { email: 'admin@eventflow.ge', password: 'EventFlow2027!' } });
  adminToken = login.data.token;
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
});

async function createEvent(name: string, totalLimit: number, maxPerPhone: number) {
  const ev = await api('/events', {
    method: 'POST',
    token: adminToken,
    body: { name, venueName: 'Test Hall', startAt: '2030-06-01T19:00', endAt: '2030-06-02T02:00', totalCapacity: 1000, hasVip: false },
  });
  assert.equal(ev.status, 201);
  const eventId = ev.data.event.id as string;
  const settings = await api(`/events/${eventId}/invites/settings`, {
    method: 'PUT',
    token: adminToken,
    body: { enabled: true, templateId: null, totalLimit, maxPerPhone, smsRequired: true },
  });
  assert.equal(settings.status, 200);
  return { eventId, token: settings.data.settings.token as string };
}

/** Full guest flow: details → OTP → session → passes. */
async function register(token: string, phone: string, quantity: number, first = 'გიორგი', last = 'მაისურაძე') {
  resetInviteRateLimits();
  const start = await api(`/public/invite/${token}/start`, { method: 'POST', body: { firstName: first, lastName: last, phone, quantity } });
  if (start.status !== 200) return { start, verify: null, passes: null };
  const verify = await api(`/public/invite/${token}/verify`, {
    method: 'POST',
    body: { verificationId: start.data.verificationId, code: start.data.devCode },
  });
  if (verify.status !== 200) return { start, verify, passes: null };
  const passes = await api(`/public/invite/${token}/passes`, { token: verify.data.sessionToken });
  return { start, verify, passes };
}

async function qrTokenOf(eventId: string, passId: string) {
  const r = await api(`/events/${eventId}/passes/${passId}/qr`, { token: adminToken });
  return r.data.qrToken as string;
}

async function scan(code: string) {
  const v = await api('/checkin/verify', { method: 'POST', token: adminToken, body: { code } });
  if (!v.data.canAdmit) return v.data;
  const a = await api('/checkin/admit', {
    method: 'POST',
    token: adminToken,
    body: { passId: v.data.pass.id, idempotencyKey: `t_${Math.random().toString(36).slice(2)}` },
  });
  assert.equal(a.status, 200);
  return v.data;
}

test('phone normalisation (E.164) and name splitting', () => {
  assert.equal(normalizePhone('599123456'), '+995599123456');
  assert.equal(normalizePhone('+995599123456'), '+995599123456');
  assert.equal(normalizePhone('+995 599 12 34 56'), '+995599123456');
  assert.equal(normalizePhone('995 599 123 456'), '+995599123456');
  assert.equal(normalizePhone('+1 415 555 2671'), '+14155552671');
  assert.equal(normalizePhone('12345'), null);
  assert.deepEqual(splitFullName('  ნინო   კაპანაძე-ბერიძე '), { firstName: 'ნინო', lastName: 'კაპანაძე-ბერიძე' });
});

test('public invitation scenarios 1–15', async () => {
  const { eventId, token } = await createEvent('Invite Test Event', 10, 4);

  // 11: without OTP nothing is issued or shown
  resetInviteRateLimits();
  const pending = await api(`/public/invite/${token}/start`, { method: 'POST', body: { firstName: 'ა', lastName: 'ბ', phone: '555000111', quantity: 2 } });
  assert.equal(pending.status, 200);
  assert.equal(pending.data.step, 'verify');
  const wrong = await api(`/public/invite/${token}/verify`, { method: 'POST', body: { verificationId: pending.data.verificationId, code: pending.data.devCode === '000000' ? '111111' : '000000' } });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.data.code, 'OTP_INVALID');
  const noSession = await api(`/public/invite/${token}/passes`);
  assert.equal(noSession.status, 401);
  let overview = await api(`/events/${eventId}/invites`, { token: adminToken });
  assert.equal(overview.data.stats.issued, 0);

  // validation: all fields required, quantity within range
  resetInviteRateLimits();
  const missing = await api(`/public/invite/${token}/start`, { method: 'POST', body: { firstName: '', lastName: 'ბ', phone: '599111222', quantity: 1 } });
  assert.equal(missing.status, 400);
  const tooMany = await api(`/public/invite/${token}/start`, { method: 'POST', body: { firstName: 'ა', lastName: 'ბ', phone: '599111222', quantity: 5 } });
  assert.equal(tooMany.status, 400);

  // 1: new guest asks for 2 → 2 unique QR
  const first = await register(token, '599 12 34 56', 2);
  assert.equal(first.verify!.status, 200);
  assert.equal(first.verify!.data.result.created, 2);
  const firstPasses = first.passes!.data.passes;
  assert.equal(firstPasses.length, 2);
  assert.notEqual(firstPasses[0].qrDataUrl, firstPasses[1].qrDataUrl);
  const regId = first.verify!.data.result.registrationId;

  // 2 + 3: same number (different format) asks for 4 → same 2, nothing new
  const again = await register(token, '+995599123456', 4);
  assert.equal(again.verify!.data.result.alreadyRegistered, true);
  assert.equal(again.verify!.data.result.created, 0);
  assert.deepEqual(again.passes!.data.passes.map((p: any) => p.id), firstPasses.map((p: any) => p.id));
  assert.equal(again.passes!.data.passes[0].qrDataUrl, firstPasses[0].qrDataUrl);

  // 4: admin adds 2 → guest sees 4
  const add = await api(`/events/${eventId}/invites/registrations/${regId}/add`, { method: 'POST', token: adminToken, body: { quantity: 2 } });
  assert.equal(add.status, 200);
  const afterAdd = await register(token, '599123456', 1);
  assert.equal(afterAdd.passes!.data.passes.length, 4);

  // 5: admin revokes 1 → that QR no longer works; guest sees it as revoked
  const revokedPassId = afterAdd.passes!.data.passes[3].id;
  const revokedQr = await qrTokenOf(eventId, revokedPassId);
  const rv = await api(`/events/${eventId}/invites/passes/${revokedPassId}/revoke`, { method: 'POST', token: adminToken, body: {} });
  assert.equal(rv.status, 200);
  const revokedScan = await scan(revokedQr);
  assert.equal(revokedScan.status, 'REVOKED');
  assert.equal(revokedScan.canAdmit, false);
  const afterRevoke = await register(token, '599123456', 1);
  const statuses = afterRevoke.passes!.data.passes.map((p: any) => p.status);
  assert.deepEqual(statuses.filter((s: string) => s === 'revoked').length, 1);
  assert.equal(afterRevoke.passes!.data.passes.find((p: any) => p.status === 'revoked').qrDataUrl, null);

  // reactivate the unused revoked one → original QR valid again
  const re = await api(`/events/${eventId}/invites/passes/${revokedPassId}/reactivate`, { method: 'POST', token: adminToken });
  assert.equal(re.status, 200);
  const reScan = await api('/checkin/verify', { method: 'POST', token: adminToken, body: { code: revokedQr } });
  assert.equal(reScan.data.canAdmit, true);

  // 6: scan once OK, second scan rejected (universal scanner, no event chosen)
  const goodQr = await qrTokenOf(eventId, firstPasses[0].id);
  const s1 = await scan(goodQr);
  assert.equal(s1.status, 'VALID');
  assert.equal(s1.event.id, eventId);
  assert.equal(s1.pass.guestName, 'გიორგი მაისურაძე');
  const s2 = await scan(goodQr);
  assert.equal(s2.status, 'ALREADY_USED');
  assert.equal(s2.canAdmit, false);

  // 12: admin pre-assigns 3 to a phone; owner sees them on first visit, no extra issued
  const pre = await api(`/events/${eventId}/invites/registrations`, {
    method: 'POST', token: adminToken,
    body: { firstName: 'ნინო', lastName: 'კაპანაძე', phone: '577 22 22 34', quantity: 3 },
  });
  assert.equal(pre.status, 201);
  const preVisit = await register(token, '+995577222234', 1, 'ნინო', 'კაპანაძე');
  assert.equal(preVisit.verify!.data.result.preassigned, true);
  assert.equal(preVisit.verify!.data.result.created, 0);
  assert.equal(preVisit.passes!.data.passes.length, 3);

  // capacity now: 4 (giorgi) + 3 (nino) = 7 of 10
  overview = await api(`/events/${eventId}/invites`, { token: adminToken });
  assert.equal(overview.data.stats.allocated, 7);
  assert.equal(overview.data.stats.available, 3);

  // asking for more than available is refused with the real maximum
  const over = await register(token, '555 33 33 33', 4, 'ლუკა', 'ბერიძე');
  assert.equal(over.verify!.status, 409);
  assert.equal(over.verify!.data.code, 'QUANTITY_UNAVAILABLE');
  assert.equal(over.verify!.data.available, 3);

  // 15: many guests race for the last 3 seats → never exceeds the limit
  const racers = await Promise.all(
    Array.from({ length: 6 }, (_, i) => register(token, `55544400${i}`, 1, 'Racer', String(i)))
  );
  const winners = racers.filter((r) => r.verify?.status === 200).length;
  assert.equal(winners, 3);
  overview = await api(`/events/${eventId}/invites`, { token: adminToken });
  assert.equal(overview.data.stats.allocated, 10);
  assert.equal(overview.data.availability, 'full');

  // 7: limit exhausted → new guest refused
  const full = await register(token, '599888777', 1, 'სხვა', 'სტუმარი');
  assert.equal(full.verify!.status, 409);
  assert.equal(full.verify!.data.code, 'CAPACITY_FULL');

  // admin add can exceed per-phone limit but never the total
  const overTotal = await api(`/events/${eventId}/invites/registrations/${regId}/add`, { method: 'POST', token: adminToken, body: { quantity: 1 } });
  assert.equal(overTotal.status, 409);

  // 8: admin raises the limit → registration possible again
  await api(`/events/${eventId}/invites/settings`, { method: 'PUT', token: adminToken, body: { enabled: true, totalLimit: 20, maxPerPhone: 4, smsRequired: true } });
  const afterRaise = await register(token, '599888777', 1, 'სხვა', 'სტუმარი');
  assert.equal(afterRaise.verify!.status, 200);
  const bigAdd = await api(`/events/${eventId}/invites/registrations/${regId}/add`, { method: 'POST', token: adminToken, body: { quantity: 5 } });
  assert.equal(bigAdd.status, 200); // giorgi now has 9 > per-phone 4

  // 9: paused → new blocked, existing still visible
  await api(`/events/${eventId}/invites/status`, { method: 'POST', token: adminToken, body: { status: 'paused' } });
  const pausedNew = await register(token, '599000999', 1, 'ახალი', 'სტუმარი');
  assert.equal(pausedNew.verify!.status, 403);
  const pausedOld = await register(token, '599123456', 1);
  assert.equal(pausedOld.passes!.status, 200);
  assert.equal(pausedOld.passes!.data.passes.length, 9);
  await api(`/events/${eventId}/invites/status`, { method: 'POST', token: adminToken, body: { status: 'active' } });

  // 10: two simultaneous requests for one number → one registration
  const [a, b] = await Promise.all([register(token, '591 00 00 01', 2, 'Twin', 'A'), register(token, '591000001', 2, 'Twin', 'B')]);
  assert.equal(a.verify!.status, 200);
  assert.equal(b.verify!.status, 200);
  assert.equal(a.verify!.data.result.created + b.verify!.data.result.created, 2);
  const regs = await api(`/events/${eventId}/invites/registrations?q=591000001`, { token: adminToken });
  assert.equal(regs.data.registrations.length, 1);
  assert.equal(regs.data.registrations[0].total, 2);

  // 13: revoke all → every QR blocked immediately
  const twinRegId = regs.data.registrations[0].id;
  const twinDetail = await api(`/events/${eventId}/invites/registrations/${twinRegId}`, { token: adminToken });
  const twinQrs = await Promise.all(twinDetail.data.passes.map((p: any) => qrTokenOf(eventId, p.id)));
  const ra = await api(`/events/${eventId}/invites/registrations/${twinRegId}/revoke-all`, { method: 'POST', token: adminToken, body: { reason: 'test' } });
  assert.equal(ra.data.revoked, 2);
  for (const q of twinQrs) {
    const r = await api('/checkin/verify', { method: 'POST', token: adminToken, body: { code: q } });
    assert.equal(r.data.status, 'REVOKED');
  }
  const history = await api(`/events/${eventId}/invites/registrations/${twinRegId}`, { token: adminToken });
  assert.ok(history.data.history.some((h: any) => h.action === 'INVITES_REVOKED_ALL'));
  assert.ok(history.data.passes.every((p: any) => p.revokedBy));

  // reducing quantity revokes newest unused ones, used ones stay
  const reduce = await api(`/events/${eventId}/invites/registrations/${regId}/quantity`, { method: 'POST', token: adminToken, body: { total: 2 } });
  assert.equal(reduce.status, 200);
  const giorgi = await api(`/events/${eventId}/invites/registrations/${regId}`, { token: adminToken });
  assert.equal(giorgi.data.passes.filter((p: any) => p.status !== 'revoked').length, 2);
  assert.ok(giorgi.data.passes.some((p: any) => p.status === 'used'));

  // 14: same phone on another event → separate invitations
  const other = await createEvent('Other Event', 50, 2);
  const otherReg = await register(other.token, '599123456', 2);
  assert.equal(otherReg.verify!.status, 200);
  assert.equal(otherReg.verify!.data.result.created, 2);
  assert.equal(otherReg.passes!.data.passes.length, 2);

  // regenerate link: old URL dead, issued invitations still valid
  const regen = await api(`/events/${eventId}/invites/regenerate-link`, { method: 'POST', token: adminToken });
  assert.notEqual(regen.data.settings.token, token);
  const oldLink = await api(`/public/invite/${token}`);
  assert.equal(oldLink.status, 404);
  const keptPass = giorgi.data.passes.find((p: any) => p.status === 'active');
  const stillValid = await api('/checkin/verify', { method: 'POST', token: adminToken, body: { code: await qrTokenOf(eventId, keptPass.id) } });
  assert.equal(stillValid.data.canAdmit, true);

  // summary/report endpoint
  const summary = await api(`/events/${eventId}/summary`, { token: adminToken });
  assert.equal(summary.status, 200);
  assert.ok(summary.data.stats.totalPeopleAdmitted >= 1);
  assert.ok(summary.data.invites.used >= 1);
});
