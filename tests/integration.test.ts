import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import { getDb, closeDb } from '../src/server/db';
import { seedDatabaseIfEmpty } from '../src/server/seed';
import { createApiRouter } from '../src/server/routes';

let baseUrl = '';
let server: http.Server;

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
  const db = getDb(':memory:');
  await seedDatabaseIfEmpty(db);

  const app = express();
  app.use(cookieParser());
  app.use(express.json({ limit: '5mb' }));
  app.use('/api', createApiRouter(db));

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}/api`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
});

test('Scenarios A-L end-to-end backend workflows', async () => {
  // Login as Org Admin & Door Staff & Supervisor
  const adminLogin = await api('/auth/login', {
    method: 'POST',
    body: { email: 'admin@eventflow.ge', password: 'EventFlow2027!' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;

  // Google AI Studio status never exposes the secret and gracefully supports
  // deployments where the optional AI key is not configured yet.
  const aiStatus = await api('/ai/status', { token: adminToken });
  assert.equal(aiStatus.status, 200);
  assert.equal(typeof aiStatus.data.configured, 'boolean');
  assert.equal(aiStatus.data.provider, 'Google AI Studio');
  assert.equal('apiKey' in aiStatus.data, false);

  const doorLogin = await api('/auth/login', {
    method: 'POST',
    body: { email: 'scanner@eventflow.ge', password: 'EventFlow2027!' },
  });
  assert.equal(doorLogin.status, 200);
  const doorToken = doorLogin.data.token;

  const supLogin = await api('/auth/login', {
    method: 'POST',
    body: { email: 'supervisor@eventflow.ge', password: 'EventFlow2027!' },
  });
  assert.equal(supLogin.status, 200);
  const supToken = supLogin.data.token;

  const eventId = 'ev_summer_2027';

  // Test J: Door staff attempting to call ticket issuance endpoint directly must be rejected with 403
  const forbiddenBatch = await api(`/events/${eventId}/passes/batch`, {
    method: 'POST',
    token: doorToken,
    body: { categoryId: 'cat_sf_vip', quantity: 5 },
  });
  assert.equal(forbiddenBatch.status, 403);

  // Test G: Ticket inventory over-issuance blocked
  // Backstage category has 50 total, 1 issued in seed -> 49 remaining. Requesting 50 must fail!
  const overIssue = await api(`/events/${eventId}/passes/batch`, {
    method: 'POST',
    token: adminToken,
    body: { categoryId: 'cat_sf_backstage', quantity: 50, batchName: 'OverLimit' },
  });
  assert.equal(overIssue.status, 409);

  // Test A: Standard invitation - Admin creates guest with VIP QR, retrieves QR token, door operator verifies & admits
  const createGuestRes = await api(`/events/${eventId}/guests`, {
    method: 'POST',
    token: adminToken,
    body: {
      firstName: 'ანანო',
      lastName: 'მესხი',
      categoryId: 'cat_sf_vip',
      allowedAttendees: 1,
      issueQrImmediately: true,
    },
  });
  assert.equal(createGuestRes.status, 201);
  const ananoPassId = createGuestRes.data.issuedPass.id;

  const qrRes = await api(`/events/${eventId}/passes/${ananoPassId}/qr`, { token: adminToken });
  assert.equal(qrRes.status, 200);
  assert.ok(qrRes.data.qrToken.startsWith('EF1.'));

  const verifyAnano = await api(`/events/${eventId}/checkin/verify`, {
    method: 'POST',
    token: doorToken,
    body: { code: qrRes.data.qrToken, gateId: 'gate_sf_a' },
  });
  assert.equal(verifyAnano.status, 200);
  assert.equal(verifyAnano.data.status, 'VALID');

  const admitAnano = await api(`/events/${eventId}/checkin/admit`, {
    method: 'POST',
    token: doorToken,
    body: {
      passId: ananoPassId,
      gateId: 'gate_sf_a',
      method: 'qr',
      peopleCount: 1,
      idempotencyKey: 'idem-anano-1',
    },
  });
  assert.equal(admitAnano.status, 200);
  assert.equal(admitAnano.data.transaction.people_count, 1);

  // Test C: Duplicate scan of single-use non-reentry QR is blocked (ALREADY_USED)
  const singleGuest = await api(`/events/${eventId}/guests`, {
    method: 'POST',
    token: adminToken,
    body: {
      firstName: 'მარიამ',
      lastName: 'დოლიძე',
      categoryId: 'cat_sf_general',
      allowedAttendees: 1,
      issueQrImmediately: true,
    },
  });
  const singlePassId = singleGuest.data.issuedPass.id;
  const singleQr = (await api(`/events/${eventId}/passes/${singlePassId}/qr`, { token: adminToken })).data.qrToken;

  const firstSingleAdmit = await api(`/events/${eventId}/checkin/admit`, {
    method: 'POST',
    token: doorToken,
    body: { passId: singlePassId, gateId: 'gate_sf_a', method: 'qr', peopleCount: 1, idempotencyKey: 'idem-single-1' },
  });
  assert.equal(firstSingleAdmit.status, 200);

  const verifySingleAgain = await api(`/events/${eventId}/checkin/verify`, {
    method: 'POST',
    token: doorToken,
    body: { code: singleQr, gateId: 'gate_sf_a' },
  });
  assert.equal(verifySingleAgain.data.status, 'ALREADY_USED');
  assert.equal(verifySingleAgain.data.canAdmit, false);

  // Test K: Network retry with exact same idempotencyKey returns idempotent replay without double counting
  const statsBeforeRetry = (await api(`/events/${eventId}/stats`, { token: adminToken })).data.stats;
  const retryAdmit = await api(`/events/${eventId}/checkin/admit`, {
    method: 'POST',
    token: doorToken,
    body: {
      passId: ananoPassId,
      gateId: 'gate_sf_a',
      method: 'qr',
      peopleCount: 1,
      idempotencyKey: 'idem-anano-1',
    },
  });
  assert.equal(retryAdmit.status, 200);
  assert.equal(retryAdmit.data.idempotentReplay, true);
  const statsAfterRetry = (await api(`/events/${eventId}/stats`, { token: adminToken })).data.stats;
  assert.equal(statsAfterRetry.totalPeopleAdmitted, statsBeforeRetry.totalPeopleAdmitted);

  // Test B: Guest without invitation/QR admitted via Guest List search
  const davitSearch = await api(`/events/${eventId}/guests?q=${encodeURIComponent('დავით')}`, { token: doorToken });
  assert.equal(davitSearch.status, 200);
  assert.ok(davitSearch.data.guests.length >= 1);
  const davit = davitSearch.data.guests.find((g: Record<string, unknown>) => g.id === 'gst_davit');
  assert.ok(davit);
  const beforeManualCount = statsAfterRetry.totalPeopleAdmitted;

  const manualAdmit = await api(`/events/${eventId}/checkin/manual-guest`, {
    method: 'POST',
    token: doorToken,
    body: {
      guestId: 'gst_davit',
      gateId: 'gate_sf_vip',
      peopleCount: 1,
      idempotencyKey: 'idem-davit-1',
    },
  });
  assert.equal(manualAdmit.status, 200);
  const afterManualStats = (await api(`/events/${eventId}/stats`, { token: adminToken })).data.stats;
  assert.equal(afterManualStats.totalPeopleAdmitted, beforeManualCount + 1);

  // Test D: Group invitation partial admission (pass_gst_giorgi has 4 allowed, 2 used -> 2 remaining)
  const giorgiVerify = await api(`/events/${eventId}/checkin/verify`, {
    method: 'POST',
    token: doorToken,
    body: { code: 'EF-SF-1001', gateId: 'gate_sf_vip' },
  });
  assert.equal(giorgiVerify.data.status, 'PARTIALLY_USED');
  assert.equal(giorgiVerify.data.pass.remainingAdmissions, 2);

  // Admit remaining 2
  const giorgiAdmit2 = await api(`/events/${eventId}/checkin/admit`, {
    method: 'POST',
    token: doorToken,
    body: {
      passId: 'pass_gst_giorgi',
      gateId: 'gate_sf_vip',
      method: 'qr',
      peopleCount: 2,
      idempotencyKey: 'idem-giorgi-2',
    },
  });
  assert.equal(giorgiAdmit2.status, 200);

  // Attempt 5th person -> rejected 409
  const giorgiAdmit5 = await api(`/events/${eventId}/checkin/admit`, {
    method: 'POST',
    token: doorToken,
    body: {
      passId: 'pass_gst_giorgi',
      gateId: 'gate_sf_vip',
      method: 'qr',
      peopleCount: 1,
      idempotencyKey: 'idem-giorgi-5',
    },
  });
  assert.equal(giorgiAdmit5.status, 409);

  // Test E: General Admission pass scanned at VIP-only zone is denied (WRONG_ZONE) without adding attendance
  const sabaVipCheck = await api(`/events/${eventId}/checkin/verify`, {
    method: 'POST',
    token: supToken,
    body: { code: 'EF-SF-1007', gateId: 'gate_sf_vip', zoneId: 'zone_sf_vip', isZoneCheckpoint: true },
  });
  assert.equal(sabaVipCheck.data.status, 'WRONG_ZONE');
  assert.equal(sabaVipCheck.data.canAdmit, false);

  // Test I: Attendance accuracy — admit Saba at Main Gate (+1), then check VIP/Backstage zone scans do NOT double-count
  const beforeSaba = (await api(`/events/${eventId}/stats`, { token: adminToken })).data.stats.totalPeopleAdmitted;
  const sabaAdmit = await api(`/events/${eventId}/checkin/admit`, {
    method: 'POST',
    token: doorToken,
    body: {
      passId: 'pass_gst_saba',
      gateId: 'gate_sf_a',
      method: 'qr',
      peopleCount: 1,
      idempotencyKey: 'idem-saba-main',
    },
  });
  assert.equal(sabaAdmit.status, 200);
  // Nika has Backstage pass -> scan at VIP & Backstage zone checkpoints
  const nikaVipZone = await api(`/events/${eventId}/checkin/admit`, {
    method: 'POST',
    token: supToken,
    body: {
      passId: 'pass_gst_nika',
      zoneId: 'zone_sf_vip',
      isZoneCheckpoint: true,
      idempotencyKey: 'idem-nika-vip-zone',
    },
  });
  assert.equal(nikaVipZone.status, 200);
  assert.equal(nikaVipZone.data.zoneOnly, true);

  const afterZoneStats = (await api(`/events/${eventId}/stats`, { token: adminToken })).data.stats;
  assert.equal(afterZoneStats.totalPeopleAdmitted, beforeSaba + 1);

  // Test F: Concurrent scanning — two simultaneous requests for a single-use pass; exactly 1 succeeds!
  const concBatch = await api(`/events/${eventId}/passes/batch`, {
    method: 'POST',
    token: adminToken,
    body: { categoryId: 'cat_sf_general', quantity: 1, batchName: 'ConcTest' },
  });
  const concPassId = concBatch.data.passes[0].id;
  const [c1, c2] = await Promise.all([
    api(`/events/${eventId}/checkin/admit`, {
      method: 'POST',
      token: doorToken,
      body: { passId: concPassId, gateId: 'gate_sf_a', method: 'qr', peopleCount: 1, idempotencyKey: 'conc-a' },
    }),
    api(`/events/${eventId}/checkin/admit`, {
      method: 'POST',
      token: doorToken,
      body: { passId: concPassId, gateId: 'gate_sf_b', method: 'qr', peopleCount: 1, idempotencyKey: 'conc-b' },
    }),
  ]);
  const statuses = [c1.status, c2.status].sort();
  assert.deepEqual(statuses, [200, 409]);

  // Test L: Admission reversal by supervisor recalculates attendance and logs audit trail
  const txToReverse = sabaAdmit.data.transaction.id;
  const beforeRev = (await api(`/events/${eventId}/stats`, { token: adminToken })).data.stats.totalPeopleAdmitted;
  const revRes = await api(`/events/${eventId}/checkin/reverse`, {
    method: 'POST',
    token: supToken,
    body: { transactionId: txToReverse, reason: 'ტესტ შეცდომის გაუქმება' },
  });
  assert.equal(revRes.status, 200);
  const afterRev = (await api(`/events/${eventId}/stats`, { token: adminToken })).data.stats.totalPeopleAdmitted;
  assert.equal(afterRev, beforeRev - 1);

  const auditRes = await api(`/events/${eventId}/audit-logs`, { token: adminToken });
  assert.ok(auditRes.data.auditLogs.some((a: Record<string, unknown>) => a.action === 'ADMISSION_REVERSED'));
});

test('Event auto-bootstrap (hasVip true/false) and N-ticket recipient bundle generation', async () => {
  const adminLogin = await api('/auth/login', {
    method: 'POST',
    body: { email: 'admin@eventflow.ge', password: 'EventFlow2027!' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;

  const doorLogin = await api('/auth/login', {
    method: 'POST',
    body: { email: 'scanner@eventflow.ge', password: 'EventFlow2027!' },
  });
  const doorToken = doorLogin.data.token;

  // 1. Create event WITHOUT VIP
  const noVipRes = await api('/events', {
    method: 'POST',
    token: adminToken,
    body: {
      name: 'Indie Night Tbilisi',
      venueName: 'Bassiani Hall',
      location: 'თბილისი',
      startAt: '2027-09-10T22:00',
      endAt: '2027-09-11T05:00',
      totalCapacity: 400,
      hasVip: false,
      generalQuantity: 350,
    },
  });
  assert.equal(noVipRes.status, 201);
  const noVipEventId = noVipRes.data.event.id;
  assert.equal(noVipRes.data.event.has_vip, 0);

  const noVipDetail = await api(`/events/${noVipEventId}`, { token: adminToken });
  assert.equal(noVipDetail.data.zones.some((z: Record<string, unknown>) => z.code === 'VIP'), false);
  const noVipCats = await api(`/events/${noVipEventId}/categories`, { token: adminToken });
  assert.equal(noVipCats.data.categories.some((c: Record<string, unknown>) => String(c.name).includes('VIP')), false);
  const noVipTpls = await api(`/events/${noVipEventId}/templates`, { token: adminToken });
  assert.equal(noVipTpls.data.templates.length, 5);

  // 2. Create event WITH VIP
  const vipRes = await api('/events', {
    method: 'POST',
    token: adminToken,
    body: {
      name: 'Electro Gala 2027',
      venueName: 'Expo Georgia',
      location: 'თბილისი',
      startAt: '2027-10-05T20:00',
      endAt: '2027-10-06T03:00',
      totalCapacity: 600,
      hasVip: true,
      generalQuantity: 450,
      vipQuantity: 100,
    },
  });
  assert.equal(vipRes.status, 201);
  const vipEventId = vipRes.data.event.id;
  assert.equal(vipRes.data.event.has_vip, 1);

  const vipDetail = await api(`/events/${vipEventId}`, { token: adminToken });
  assert.ok(vipDetail.data.zones.some((z: Record<string, unknown>) => z.code === 'VIP'));
  const vipCats = await api(`/events/${vipEventId}/categories`, { token: adminToken });
  const vipCat = vipCats.data.categories.find((c: Record<string, unknown>) => String(c.name).includes('VIP'));
  assert.ok(vipCat);
  const vipLists = await api(`/events/${vipEventId}/guest-lists`, { token: adminToken });
  assert.ok(vipLists.data.guestLists.some((l: Record<string, unknown>) => String(l.name).includes('VIP')));
  const vipTpls = await api(`/events/${vipEventId}/templates`, { token: adminToken });
  assert.equal(vipTpls.data.templates.length, 5);

  // 3. Issue 3 individual designed tickets for Georgian recipient
  const bundleRes = await api(`/events/${vipEventId}/passes/issue-bundle`, {
    method: 'POST',
    token: adminToken,
    body: {
      categoryId: vipCat.id,
      recipientName: 'გიორგი კალაძე',
      recipientPhone: '+995599123456',
      quantity: 3,
      issueMode: 'individual',
      templateId: vipTpls.data.templates[0].id,
    },
  });
  assert.equal(bundleRes.status, 201);
  assert.equal(bundleRes.data.issuedCount, 3);
  assert.equal(bundleRes.data.items.length, 3);
  assert.ok(bundleRes.data.guest);
  assert.equal(bundleRes.data.guest.full_name, 'გიორგი კალაძე');
  assert.ok(bundleRes.data.items[0].qrDataUrl.startsWith('data:image/png;base64,'));

  // Verify generated QR code works at VIP entrance gate
  const vipGate = vipDetail.data.gates.find((g: Record<string, unknown>) => String(g.name).includes('VIP'));
  const verifyTicket = await api(`/events/${vipEventId}/checkin/verify`, {
    method: 'POST',
    token: adminToken,
    body: {
      code: bundleRes.data.items[0].pass.ticket_number,
      gateId: vipGate.id,
    },
  });
  assert.equal(verifyTicket.status, 200);
  assert.equal(verifyTicket.data.status, 'VALID');
});
