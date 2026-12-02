// End-to-end tests against a local Worker + D1 (wrangler dev).
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from '../src/firebase/api';

const ADMIN = { email: 'owner@test.ge', password: 'Owner-Pass-2027' };
const DOOR = { email: 'door@test.ge', password: 'Door-Pass-2027' };

const call = <T = any>(method: string, path: string, body?: unknown) => request<T>(method, path, body);
const loginAs = (u: { email: string; password: string }) => call('POST', '/auth/login', u);
const logout = () => call('POST', '/auth/logout');

async function expectError(p: Promise<unknown>, code?: string) {
  try {
    await p;
  } catch (err) {
    if (code) assert.equal((err as { code?: string }).code, code, (err as Error).message);
    return err as { code: string; details?: Record<string, unknown> };
  }
  assert.fail(`expected an error${code ? ` ${code}` : ''}`);
}

async function guestRegister(token: string, phone: string, quantity: number, first = 'გიორგი', last = 'მაისურაძე') {
  const res = await call('POST', `/public/invite/${token}/start`, { firstName: first, lastName: last, phone, quantity });
  const passes = await call('GET', `/public/invite/${token}/passes`, { session: res.sessionToken });
  return { res, passes };
}

let eventId = '';
let token = '';

test('first-run setup, staff accounts and permissions', async () => {
  const status = await call('GET', '/auth/setup-status');
  assert.equal(status.needsSetup, true);
  const setup = await call('POST', '/auth/setup', { organizationName: 'Test Org', fullName: 'Owner', ...ADMIN });
  assert.equal(setup.user.orgRoleCode, 'super_admin');
  await expectError(call('POST', '/auth/setup', { organizationName: 'X', fullName: 'X', email: 'x@x.ge', password: 'xxxxxxxx' }), 'ALREADY_SETUP');

  const ev = await call('POST', '/events', { name: 'Summer Night', venueName: 'Arena', startAt: '2030-06-01T19:00', endAt: '2030-06-02T03:00', totalCapacity: 1000, hasVip: true });
  eventId = ev.event.id;
  const cats = await call('GET', `/events/${eventId}/categories`);
  assert.ok(cats.categories.some((c: any) => c.name === 'VIP Invitation'));
  const tpls = await call('GET', `/events/${eventId}/templates`);
  assert.ok(tpls.templates.length >= 5);

  await call('POST', '/staff/invite', { email: DOOR.email, password: DOOR.password, fullName: 'Door Person', roleCode: 'door_staff', eventId });
  const staff = await call('GET', '/staff');
  assert.equal(staff.staff.length, 2);
  await logout();
  await expectError(call('GET', '/events'), 'UNAUTHENTICATED');
});

test('tickets: issue, scan once, second scan refused, revoke, reissue', async () => {
  await loginAs(ADMIN);
  const cats = await call('GET', `/events/${eventId}/categories`);
  const general = cats.categories.find((c: any) => c.name === 'General Admission');
  const bundle = await call('POST', `/events/${eventId}/passes/issue-bundle`, { categoryId: general.id, recipientName: 'ნინო კაპანაძე', quantity: 3 });
  assert.equal(bundle.issuedCount, 3);
  assert.equal(new Set(bundle.items.map((i: any) => i.qrToken)).size, 3);
  assert.ok(String(bundle.items[0].qrDataUrl).startsWith('data:image/png'));

  // door staff scans with the universal scanner
  await loginAs(DOOR);
  const code = bundle.items[0].qrToken;
  const v1 = await call('POST', '/checkin/verify', { code });
  assert.equal(v1.status, 'VALID');
  assert.equal(v1.event.id, eventId);
  assert.equal(v1.pass.guestName, 'ნინო კაპანაძე');
  await call('POST', '/checkin/admit', { passId: v1.pass.id, idempotencyKey: 'key-1' });
  const replay = await call('POST', '/checkin/admit', { passId: v1.pass.id, idempotencyKey: 'key-1' });
  assert.equal(replay.idempotentReplay, true);
  const v2 = await call('POST', '/checkin/verify', { code });
  assert.equal(v2.status, 'ALREADY_USED');
  await expectError(call('POST', '/checkin/admit', { passId: v1.pass.id, idempotencyKey: 'key-2' }), 'ALREADY_USED');

  // same QR at two gates at the same moment → exactly one entry
  const code2 = bundle.items[1].qrToken;
  const v3 = await call('POST', '/checkin/verify', { code: code2 });
  const race = await Promise.allSettled([
    call('POST', '/checkin/admit', { passId: v3.pass.id, idempotencyKey: 'gate-a' }),
    call('POST', '/checkin/admit', { passId: v3.pass.id, idempotencyKey: 'gate-b' }),
    call('POST', '/checkin/admit', { passId: v3.pass.id, idempotencyKey: 'gate-c' }),
  ]);
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);

  // forged / unknown code
  const bad = await call('POST', '/checkin/verify', { code: 'EF2.forged-token-123456', hintEventId: eventId });
  assert.equal(bad.status, 'INVALID');

  // door staff cannot change configuration (enforced by the app's permission checks)
  await expectError(call('PATCH', `/events/${eventId}`, { name: 'hacked' }), 'FORBIDDEN');

  // revoke → refused; reissue → old QR dead, new QR works
  await loginAs(ADMIN);
  await call('POST', `/events/${eventId}/passes/${bundle.items[2].pass.id}/revoke`, { reason: 'test' });
  const v4 = await call('POST', '/checkin/verify', { code: bundle.items[2].qrToken });
  assert.equal(v4.status, 'REVOKED');
  await call('POST', `/events/${eventId}/passes/${bundle.items[2].pass.id}/reissue`);
  const fresh = await call('GET', `/events/${eventId}/passes/${bundle.items[2].pass.id}/qr`);
  assert.equal((await call('POST', '/checkin/verify', { code: bundle.items[2].qrToken })).status, 'INVALID');
  assert.equal((await call('POST', '/checkin/verify', { code: fresh.qrToken })).status, 'VALID');

  // stats and report
  const summary = await call('GET', `/events/${eventId}/summary`);
  assert.equal(summary.stats.totalPeopleAdmitted, 2);
  assert.ok(summary.deniedScans.ALREADY_USED >= 1);
});

test('guest list: single full-name entry, search, manual admission', async () => {
  const g = await call('POST', `/events/${eventId}/guests`, { firstName: 'ლუკა', lastName: 'ბერიძე', phone: '+995 555 12 34 56' });
  const found = await call('GET', `/events/${eventId}/guests?q=${encodeURIComponent('ბერიძ')}`);
  assert.ok(found.guests.some((x: any) => x.id === g.guestId));
  const byPhone = await call('GET', `/events/${eventId}/guests?q=123456`);
  assert.ok(byPhone.guests.some((x: any) => x.id === g.guestId));
  await call('POST', `/events/${eventId}/checkin/manual-guest`, { guestId: g.guestId, idempotencyKey: 'manual-1' });
  await expectError(call('POST', `/events/${eventId}/checkin/manual-guest`, { guestId: g.guestId, idempotencyKey: 'manual-2' }), 'ALREADY_USED');
});

test('public invitation link: scenarios 1–15', async () => {
  const s = await call('PUT', `/events/${eventId}/invites/settings`, { enabled: true, templateId: null, totalLimit: 10, maxPerPhone: 4 });
  token = s.settings.token;
  await logout(); // guests are not logged in

  const pub = await call('GET', `/public/invite/${token}`);
  assert.equal(pub.event.availability, 'open');
  assert.equal(pub.event.maxPerPhone, 4);

  // validation
  await expectError(call('POST', `/public/invite/${token}/start`, { firstName: '', lastName: 'ბ', phone: '599111222', quantity: 1 }), 'VALIDATION');
  await expectError(call('POST', `/public/invite/${token}/start`, { firstName: 'ა', lastName: 'ბ', phone: '599111222', quantity: 5 }), 'INVALID_QUANTITY');
  await expectError(call('POST', `/public/invite/${token}/start`, { firstName: 'ა', lastName: 'ბ', phone: '12', quantity: 1 }), 'INVALID_PHONE');

  // 1: new guest asks for 2 → 2 unique QR
  const first = await guestRegister(token, '599 12 34 56', 2);
  assert.equal(first.res.result.created, 2);
  assert.equal(first.passes.passes.length, 2);
  assert.notEqual(first.passes.passes[0].qrDataUrl, first.passes.passes[1].qrDataUrl);
  const regId = first.res.result.registrationId;

  // 2 + 3: same number in another format asks for 4 → same 2, nothing new
  const again = await guestRegister(token, '+995599123456', 4);
  assert.equal(again.res.result.alreadyRegistered, true);
  assert.deepEqual(again.passes.passes.map((p: any) => p.id), first.passes.passes.map((p: any) => p.id));

  // 4: admin adds 2 → guest sees 4
  await loginAs(ADMIN);
  await call('POST', `/events/${eventId}/invites/registrations/${regId}/add`, { quantity: 2 });
  await logout();
  assert.equal((await guestRegister(token, '599123456', 1)).passes.passes.length, 4);

  // 5: admin revokes one → its QR stops working, guest sees it as revoked
  await loginAs(ADMIN);
  let detail = await call('GET', `/events/${eventId}/invites/registrations/${regId}`);
  const revokedId = detail.passes[3].id;
  const revokedQr = (await call('GET', `/events/${eventId}/passes/${revokedId}/qr`)).qrToken;
  await call('POST', `/events/${eventId}/invites/passes/${revokedId}/revoke`, {});
  assert.equal((await call('POST', '/checkin/verify', { code: revokedQr })).status, 'REVOKED');
  await call('POST', `/events/${eventId}/invites/passes/${revokedId}/reactivate`);
  assert.equal((await call('POST', '/checkin/verify', { code: revokedQr })).canAdmit, true);

  // 6: scanned once, second time refused
  const qr0 = (await call('GET', `/events/${eventId}/passes/${detail.passes[0].id}/qr`)).qrToken;
  const v = await call('POST', '/checkin/verify', { code: qr0 });
  assert.equal(v.pass.guestName, 'გიორგი მაისურაძე');
  await call('POST', '/checkin/admit', { passId: v.pass.id, idempotencyKey: 'inv-1' });
  assert.equal((await call('POST', '/checkin/verify', { code: qr0 })).status, 'ALREADY_USED');

  // 12: pre-assigned number sees its invitations on first visit
  await call('POST', `/events/${eventId}/invites/registrations`, { firstName: 'ნინო', lastName: 'კაპანაძე', phone: '577 22 22 34', quantity: 3 });
  await logout();
  const pre = await guestRegister(token, '+995577222234', 1, 'ნინო', 'კაპანაძე');
  assert.equal(pre.res.result.preassigned, true);
  assert.equal(pre.passes.passes.length, 3);

  // 7 + 15: 4 + 3 used of 10; six guests race for the last 3 seats → exactly 3 win
  const over = await expectError(guestRegister(token, '555 33 33 33', 4, 'ლუკა', 'ბერიძე'), 'QUANTITY_UNAVAILABLE');
  assert.equal(over.details?.available, 3);
  const racers = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => guestRegister(token, `55544400${i}`, 1, 'Racer', String(i))));
  assert.equal(racers.filter((r) => r.status === 'fulfilled').length, 3);
  assert.equal((await call('GET', `/public/invite/${token}`)).event.availability, 'full');
  await expectError(guestRegister(token, '599888777', 1, 'სხვა', 'სტუმარი'), 'CAPACITY_FULL');

  // 8: admin raises the limit → registration works again; admin may exceed per-phone limit
  await loginAs(ADMIN);
  await expectError(call('POST', `/events/${eventId}/invites/registrations/${regId}/add`, { quantity: 1 }));
  await call('PUT', `/events/${eventId}/invites/settings`, { enabled: true, totalLimit: 30, maxPerPhone: 4 });
  await call('POST', `/events/${eventId}/invites/registrations/${regId}/add`, { quantity: 5 });
  await logout();
  assert.equal((await guestRegister(token, '599888777', 1, 'სხვა', 'სტუმარი')).res.result.created, 1);

  // 9: paused → new refused, existing still visible
  await loginAs(ADMIN);
  await call('POST', `/events/${eventId}/invites/status`, { status: 'paused' });
  await logout();
  await expectError(guestRegister(token, '599000999', 1, 'ახალი', 'სტუმარი'), 'REGISTRATION_PAUSED');
  assert.equal((await guestRegister(token, '599123456', 1)).passes.passes.length, 9);
  await loginAs(ADMIN);
  await call('POST', `/events/${eventId}/invites/status`, { status: 'active' });
  await logout();

  // 10: same number twice at the same time → one registration
  const twins = await Promise.allSettled([guestRegister(token, '591 00 00 01', 2, 'Twin', 'A'), guestRegister(token, '591000001', 2, 'Twin', 'B')]);
  const ok = twins.filter((t) => t.status === 'fulfilled') as Array<PromiseFulfilledResult<any>>;
  assert.ok(ok.length >= 1);
  assert.equal(ok.reduce((n, t) => n + t.value.res.result.created, 0), 2);

  // 13: revoke all → every QR blocked
  await loginAs(ADMIN);
  const twinsList = await call('GET', `/events/${eventId}/invites/registrations?q=591000001`);
  assert.equal(twinsList.registrations.length, 1);
  const twinId = twinsList.registrations[0].id;
  detail = await call('GET', `/events/${eventId}/invites/registrations/${twinId}`);
  const twinQrs = await Promise.all(detail.passes.map(async (p: any) => (await call('GET', `/events/${eventId}/passes/${p.id}/qr`)).qrToken));
  assert.equal((await call('POST', `/events/${eventId}/invites/registrations/${twinId}/revoke-all`, { reason: 't' })).revoked, 2);
  for (const q of twinQrs) assert.equal((await call('POST', '/checkin/verify', { code: q })).status, 'REVOKED');

  // reduce quantity: newest unused revoked, used one stays
  await call('POST', `/events/${eventId}/invites/registrations/${regId}/quantity`, { total: 2 });
  detail = await call('GET', `/events/${eventId}/invites/registrations/${regId}`);
  assert.equal(detail.passes.filter((p: any) => p.status !== 'revoked').length, 2);
  assert.ok(detail.passes.some((p: any) => p.status === 'used'));

  // 14: same phone on another event → separate invitations
  const ev2 = await call('POST', '/events', { name: 'Other', venueName: 'Hall', startAt: '2030-07-01T19:00', endAt: '2030-07-02T01:00', totalCapacity: 100, hasVip: false });
  const s2 = await call('PUT', `/events/${ev2.event.id}/invites/settings`, { enabled: true, totalLimit: 50, maxPerPhone: 2 });
  await logout();
  assert.equal((await guestRegister(s2.settings.token, '599123456', 2)).res.result.created, 2);

  // new link: old URL dead, issued invitations still valid
  await loginAs(ADMIN);
  const regen = await call('POST', `/events/${eventId}/invites/regenerate-link`);
  assert.notEqual(regen.settings.token, token);
  const kept = detail.passes.find((p: any) => p.status === 'active');
  assert.equal((await call('POST', '/checkin/verify', { code: (await call('GET', `/events/${eventId}/passes/${kept.id}/qr`)).qrToken })).canAdmit, true);
  await logout();
  await expectError(call('GET', `/public/invite/${token}`), 'LINK_NOT_FOUND');
  token = regen.settings.token;
});

test('invites batch without limit + one-step scanner (auto-confirm, fast repeat, races)', async () => {
  await loginAs(ADMIN);
  const batch = await call('POST', `/events/${eventId}/passes/batch`, { categoryId: '__invites__', quantity: 1200, passType: 'unnamed_ticket', allowedAdmissionsPerPass: 1 });
  assert.equal(batch.issuedCount, 1200); // far above any category limit
  assert.equal(new Set(batch.passes.map((p: any) => p.ticketNumber)).size, 1200); // every ticket number different
  const cats = await call('GET', `/events/${eventId}/categories`);
  assert.ok(cats.categories.some((c: any) => c.unlimited === true && c.name === 'Invites'));

  const ids = batch.passes.slice(0, 12).map((p: any) => p.id);
  const tokens: string[] = await Promise.all(ids.map(async (id: string) => (await call('GET', `/events/${eventId}/passes/${id}/qr`)).qrToken));
  assert.equal(new Set(tokens).size, tokens.length); // every QR different

  await loginAs(DOOR);
  // scan ten different invites one after another: each is confirmed automatically
  for (const tk of tokens.slice(0, 10)) {
    const r = await call('POST', '/checkin/scan', { code: tk });
    assert.equal(r.status, 'ADMITTED');
    assert.equal(r.admitted, true);
  }
  // the same invite again → refused
  const again = await call('POST', '/checkin/scan', { code: tokens[0] });
  assert.equal(again.admitted, false);
  assert.equal(again.status, 'ALREADY_USED');
  // typed ticket number works too
  const typed = await call('POST', '/checkin/scan', { code: batch.passes[10].ticketNumber.toLowerCase() });
  assert.equal(typed.status, 'ADMITTED');
  // two phones scan the same invite at the same moment → exactly one entry
  const race = await Promise.all([1, 2, 3].map(() => call('POST', '/checkin/scan', { code: tokens[11] })));
  assert.equal(race.filter((r: any) => r.admitted).length, 1);
  // unknown code
  assert.equal((await call('POST', '/checkin/scan', { code: 'EF2.not-a-real-code-000000' })).status, 'INVALID');
  await logout();
});

test('event cover, full user editing / deletion, delete all tickets', async () => {
  await loginAs(ADMIN);
  // cover is saved per event
  const cover = 'data:image/jpeg;base64,' + 'A'.repeat(2000);
  await call('PATCH', `/events/${eventId}`, { coverImageUrl: cover });
  assert.equal((await call('GET', `/events/${eventId}`)).event.cover_image_url, cover);

  // edit name, phone, role
  const staff = await call('GET', '/staff');
  const door = staff.staff.find((m: any) => m.email === DOOR.email);
  await call('PATCH', `/staff/${door.id}`, { fullName: 'Door Edited', phone: '+995 555 11 22 33', roleCode: 'door_supervisor' });
  const after = (await call('GET', '/staff')).staff.find((m: any) => m.id === door.id);
  assert.equal(after.full_name, 'Door Edited');
  assert.equal(after.role_code, 'door_supervisor');
  const reset = await call('POST', `/staff/${door.id}/reset-password`);
  assert.equal(reset.ok, true);
  assert.ok(String(reset.tempPassword).length >= 8);
  // cannot delete yourself
  const me = (await call('GET', '/auth/me')).user;
  await expectError(call('DELETE', `/staff/${me.id}`), 'VALIDATION');

  // delete → that person can no longer sign in
  await call('DELETE', `/staff/${door.id}`);
  assert.equal((await call('GET', '/staff')).staff.some((m: any) => m.id === door.id), false);
  await logout();
  await expectError(loginAs({ email: DOOR.email, password: reset.tempPassword }), 'NO_ACCESS');
  // the same e-mail can be added again later
  await loginAs(ADMIN);
  const again = await call('POST', '/staff/invite', { email: DOOR.email, password: 'whatever-123', fullName: 'Door Back', roleCode: 'door_staff', eventId });
  assert.equal(again.restored, true);
  await logout();
  assert.equal((await loginAs({ email: DOOR.email, password: 'whatever-123' })).user.fullName, 'Door Back');
  await expectError(loginAs({ email: DOOR.email, password: reset.tempPassword }), 'BAD_LOGIN');

  // delete all tickets of the event
  await loginAs(ADMIN);
  const before = await call('GET', `/events/${eventId}/passes?ids=active`);
  assert.ok(before.ids.length > 0);
  const del = await call('POST', `/events/${eventId}/passes/delete-all`, {});
  assert.ok(del.deleted >= before.ids.length);
  assert.equal((await call('GET', `/events/${eventId}/passes?ids=active`)).ids.length, 0);
  const summary = await call('GET', `/events/${eventId}/summary`);
  assert.equal(summary.stats.totalPeopleAdmitted, 0);
  assert.equal(summary.invites.allocated, 0);
  await logout();
});

test('batches are labelled and can be downloaded on their own', async () => {
  await loginAs(ADMIN);
  const a = await call('POST', `/events/${eventId}/passes/batch`, { categoryId: '__invites__', quantity: 4, batchName: 'Instagram' });
  const b = await call('POST', `/events/${eventId}/passes/batch`, { categoryId: '__invites__', quantity: 3 });
  assert.notEqual(a.batchId, b.batchId);
  assert.equal(a.batchName, 'Instagram');
  const onlyA = await call('GET', `/events/${eventId}/passes?ids=active&batchId=${a.batchId}`);
  assert.deepEqual([...onlyA.ids].sort(), a.passes.map((p: any) => p.id).sort());
  const list = await call('GET', `/events/${eventId}/passes`);
  assert.ok(list.passes.filter((p: any) => p.batch_id === b.batchId).length === 3);
  await logout();
});

test('download / share marks are stored on tickets', async () => {
  await loginAs(ADMIN);
  const b = await call('POST', `/events/${eventId}/passes/batch`, { categoryId: '__invites__', quantity: 2 });
  await call('POST', `/events/${eventId}/passes/mark`, { passIds: [b.passes[0].id], action: 'download' });
  await call('POST', `/events/${eventId}/passes/mark`, { passIds: [b.passes[1].id], action: 'share', via: 'WhatsApp' });
  const list = (await call('GET', `/events/${eventId}/passes`)).passes;
  const p0 = list.find((p: any) => p.id === b.passes[0].id);
  const p1 = list.find((p: any) => p.id === b.passes[1].id);
  assert.ok(p0.downloaded_at);
  assert.equal(p0.download_count, 1);
  assert.equal(p1.shared_via, 'WhatsApp');
  await logout();
});

test('3500-ticket batch: real count, full list numbered 1..3500', async () => {
  await loginAs(ADMIN);
  const big = await call('POST', `/events/${eventId}/passes/batch`, { categoryId: '__invites__', quantity: 3500, batchName: 'Big' });
  assert.equal(big.issuedCount, 3500);
  const batches = await call('GET', `/events/${eventId}/batches`);
  assert.equal(batches.batches.find((b: any) => b.id === big.batchId).count, 3500);
  // paged: 300 at a time, in 1..N order, nothing skipped
  const seen: number[] = [];
  let page = await call('GET', `/events/${eventId}/passes?batchId=${big.batchId}&limit=300`);
  assert.equal(page.total, 3500);
  assert.equal(page.passes.length, 300);
  seen.push(...page.passes.map((p: any) => p.batch_index));
  while (page.hasMore) {
    page = await call('GET', `/events/${eventId}/passes?batchId=${big.batchId}&limit=300&after=${seen[seen.length - 1]}`);
    seen.push(...page.passes.map((p: any) => p.batch_index));
  }
  assert.deepEqual(seen, Array.from({ length: 3500 }, (_, i) => i + 1));
  const all = await call('GET', `/events/${eventId}/passes`);
  assert.ok(all.total >= 3500);
  assert.equal(all.passes.length, 100);

  // whole-batch download: one write on the batch, every ticket shows as downloaded
  const active = await call('GET', `/events/${eventId}/passes?ids=active&batchId=${big.batchId}`);
  const ids = active.ids;
  // every ticket of the batch, in 1..N order, with its number (used for "download № from–to")
  assert.equal(ids.length, 3500);
  assert.deepEqual(active.numbers, Array.from({ length: 3500 }, (_, i) => i + 1));
  assert.equal((await call('POST', `/events/${eventId}/passes/bulk-qr`, { passIds: ids.slice(0, 5) })).items.length, 5);
  const mark = await call('POST', `/events/${eventId}/passes/mark`, { passIds: [], batchIds: [big.batchId], action: 'download' });
  assert.equal(mark.batches, 1);
  const after = await call('GET', `/events/${eventId}/passes?batchId=${big.batchId}&limit=20&after=3480`);
  assert.equal(after.passes.length, 20);
  assert.ok(after.passes.every((p: any) => p.downloaded_at));

  // "not downloaded / not shared" filter: list and download only those
  const ev2 = (await call('POST', '/events', { name: 'Filter Event', venueName: 'Hall', startAt: '2030-07-01T19:00', endAt: '2030-07-02T01:00', totalCapacity: 100, hasVip: false })).event.id;
  const small = await call('POST', `/events/${ev2}/passes/batch`, { categoryId: '__invites__', quantity: 10, batchName: 'Small' });
  const sIds = (await call('GET', `/events/${ev2}/passes?ids=active&batchId=${small.batchId}`)).ids;
  await call('POST', `/events/${ev2}/passes/mark`, { passIds: sIds.slice(0, 3), action: 'download' });
  await call('POST', `/events/${ev2}/passes/mark`, { passIds: [sIds[3]], action: 'share', via: 'whatsapp' });
  const unsent = await call('GET', `/events/${ev2}/passes?batchId=${small.batchId}&filter=unsent`);
  assert.equal(unsent.total, 6);
  assert.deepEqual(unsent.passes.map((p: any) => p.batch_index), [5, 6, 7, 8, 9, 10]);
  const unsentIds = await call('GET', `/events/${ev2}/passes?ids=active&batchId=${small.batchId}&filter=unsent`);
  assert.deepEqual(unsentIds.numbers, [5, 6, 7, 8, 9, 10]);
  assert.equal((await call('GET', `/events/${ev2}/passes?batchId=${small.batchId}&filter=downloaded`)).total, 3);
  assert.equal((await call('GET', `/events/${ev2}/passes?filter=shared`)).total, 1);
  // whole-batch download → nothing left unsent
  await call('POST', `/events/${ev2}/passes/mark`, { passIds: [], batchIds: [small.batchId], action: 'download' });
  assert.equal((await call('GET', `/events/${ev2}/passes?ids=active&filter=unsent`)).ids.length, 0);

  // scanner's recent list reads only what it shows
  const recent = await call('GET', `/events/${eventId}/checkin/logs?recent=8`);
  assert.ok(recent.admissions.length <= 8);
  await logout();
});

test('invite link: cancel keeps invitations valid, delete removes link and its invitations', async () => {
  await loginAs(ADMIN);
  const ev = await call('POST', '/events', { name: 'Link Event', venueName: 'Hall', startAt: '2030-08-01T19:00', endAt: '2030-08-02T01:00', totalCapacity: 100, hasVip: false });
  const id = ev.event.id;
  const s = await call('PUT', `/events/${id}/invites/settings`, { enabled: true, totalLimit: 50, maxPerPhone: 3 });
  await logout();
  const reg = await call('POST', `/public/invite/${s.settings.token}/start`, { firstName: 'ა', lastName: 'ბ', phone: '599777666', quantity: 2 });
  await loginAs(ADMIN);
  const detail = await call('GET', `/events/${id}/invites/registrations/${reg.result.registrationId}`);
  const qr = (await call('GET', `/events/${id}/passes/${detail.passes[0].id}/qr`)).qrToken;

  // cancel: link dead, invitation still scans
  await call('POST', `/events/${id}/invites/disable`);
  await expectError(call('GET', `/public/invite/${s.settings.token}`), 'LINK_NOT_FOUND');
  assert.equal((await call('POST', '/checkin/verify', { code: qr })).canAdmit, true);
  // turn it on again → same link works
  await call('PUT', `/events/${id}/invites/settings`, { enabled: true, totalLimit: 50, maxPerPhone: 3 });
  assert.equal((await call('GET', `/public/invite/${s.settings.token}`)).event.availability, 'open');

  // delete: link, registrations and their invitations are gone
  const del = await call('POST', `/events/${id}/invites/delete`);
  assert.equal(del.deleted, 2);
  await expectError(call('GET', `/public/invite/${s.settings.token}`), 'LINK_NOT_FOUND');
  assert.equal((await call('POST', '/checkin/verify', { code: qr })).status, 'INVALID');
  assert.equal((await call('GET', `/events/${id}/invites`)).settings.token, null);
  await logout();
});

test('several links: personal link with a fixed 500 tickets, extra shared links, no limit', async () => {
  await loginAs(ADMIN);
  const id = (await call('POST', '/events', { name: 'Links Event', venueName: 'Hall', startAt: '2030-09-01T19:00', endAt: '2030-09-02T01:00', totalCapacity: 10000, hasVip: false })).event.id;
  // shared link with no total limit (0)
  const s = await call('PUT', `/events/${id}/invites/settings`, { enabled: true, totalLimit: 0, maxPerPhone: 3 });
  const main = s.settings.token;
  assert.equal(s.availability, 'open');

  // personal link: exactly 500 tickets for one person
  const personal = (await call('POST', `/events/${id}/invites/links`, { kind: 'personal', label: 'ნიკა', quantity: 500 })).token;
  const extra = (await call('POST', `/events/${id}/invites/links`, { kind: 'common', label: 'Facebook' })).token;
  await logout();

  const pe = (await call('GET', `/public/invite/${personal}`)).event;
  assert.equal(pe.personal, true);
  assert.equal(pe.fixedQuantity, 500);
  assert.equal(pe.claimed, false);
  const reg = await call('POST', `/public/invite/${personal}/start`, { firstName: 'ნიკა', lastName: 'ბერიძე', phone: '599111222', quantity: 1 });
  assert.equal(reg.result.created, 500);
  const mine = await call('GET', `/public/invite/${personal}/passes`, { session: reg.sessionToken });
  assert.equal(mine.passes.length, 500);
  assert.equal(new Set(mine.passes.map((p: any) => p.ticketNumber)).size, 500);
  // the link is used: someone else cannot take it, the owner sees their tickets again
  assert.equal((await call('GET', `/public/invite/${personal}`)).event.claimed, true);
  await expectError(call('POST', `/public/invite/${personal}/start`, { firstName: 'სხვა', lastName: 'პირი', phone: '599333444', quantity: 1 }), 'LINK_USED');
  const again = await call('POST', `/public/invite/${personal}/start`, { phone: '599111222', lookup: true });
  assert.equal(again.result.alreadyRegistered, true);
  // the same person can still register on the shared link separately
  const shared = await call('POST', `/public/invite/${extra}/start`, { firstName: 'ნიკა', lastName: 'ბერიძე', phone: '599111222', quantity: 2 });
  assert.equal(shared.result.created, 2);
  await call('POST', `/public/invite/${main}/start`, { firstName: 'ანა', lastName: 'გელაშვილი', phone: '599555666', quantity: 3 });

  await loginAs(ADMIN);
  const links = (await call('GET', `/events/${id}/invites/links`)).links;
  assert.equal(links.length, 3);
  assert.equal(links[0].main, true);
  const p = links.find((l: any) => l.token === personal);
  assert.equal(p.status, 'used');
  assert.equal(p.claimedBy.name, 'ნიკა ბერიძე');
  assert.equal(links.find((l: any) => l.token === extra).registrations, 1);
  assert.equal(links.find((l: any) => l.token === main).registrations, 1);

  // cancel / restore one shared link: the others keep working
  await call('POST', `/events/${id}/invites/links/${extra}/status`, { active: false });
  await expectError(call('GET', `/public/invite/${extra}`), 'LINK_NOT_FOUND');
  assert.equal((await call('GET', `/public/invite/${main}`)).event.availability, 'open');
  await call('POST', `/events/${id}/invites/links/${extra}/status`, { active: true });
  assert.equal((await call('GET', `/public/invite/${extra}`)).event.availability, 'open');

  // delete the personal link with its tickets: its QR codes stop working, the rest stay
  const qr = (await call('GET', `/events/${id}/passes/${mine.passes[0].id}/qr`)).qrToken;
  const del = await call('POST', `/events/${id}/invites/links/${personal}/delete`);
  assert.equal(del.deleted, 500);
  assert.equal((await call('POST', '/checkin/verify', { code: qr })).status, 'INVALID');
  assert.equal((await call('GET', `/events/${id}/invites/links`)).links.length, 2);
  // deleting the main link keeps the other links working
  await call('POST', `/events/${id}/invites/delete`);
  await expectError(call('GET', `/public/invite/${main}`), 'LINK_NOT_FOUND');
  await logout();
  assert.equal((await call('GET', `/public/invite/${extra}`)).event.availability, 'open'); // other links keep working
});

test('everything else: gates, zones, group passes, re-entry, reversal, guests, templates, reports, profile, delete event', async () => {
  await loginAs(ADMIN);
  const id = (await call('POST', '/events', { name: 'Full Audit', venueName: 'Arena', startAt: '2030-11-01T19:00', endAt: '2030-11-02T03:00', totalCapacity: 500, hasVip: true })).event.id;

  // organisation, roles, profile
  assert.ok((await call('GET', '/organization')).organization.name);
  await call('PATCH', '/organization', { name: 'Test Org 2' });
  assert.equal((await call('GET', '/organization')).organization.name, 'Test Org 2');
  assert.ok((await call('GET', '/roles')).roles.length >= 5);
  await call('PATCH', '/auth/profile', { fullName: 'Owner Renamed', phone: '+995555000111' });
  assert.equal((await call('GET', '/auth/me')).user.fullName, 'Owner Renamed');
  assert.equal((await call('GET', '/ai/status')).configured, false);
  assert.ok((await call('POST', '/auth/forgot-password', { email: 'x@x.ge' })).ok);

  // zones + gates; a category allowed only at gate A and only in the VIP zone
  const vip = (await call('POST', `/events/${id}/zones`, { name: 'VIP Lounge', code: 'vip2', isRestricted: true })).zone;
  const gateA = (await call('POST', `/events/${id}/gates`, { name: 'Gate A', code: 'ga' })).gate;
  const gateB = (await call('POST', `/events/${id}/gates`, { name: 'Gate B', code: 'gb' })).gate;
  const cat = (await call('POST', `/events/${id}/categories`, { name: 'Group 3', totalQuantity: 2, maxAdmissionsPerPass: 3, allowReentry: true, allowedGateIds: [gateA.id], allowedZoneIds: [vip.id] })).category;
  await call('PATCH', `/events/${id}/categories/${cat.id}`, { color: '#FF0000' });
  assert.equal((await call('GET', `/events/${id}/categories`)).categories.find((c: any) => c.id === cat.id).color, '#FF0000');

  // category limit: 2 passes allowed, a third is refused
  const two = await call('POST', `/events/${id}/passes/batch`, { categoryId: cat.id, quantity: 2, allowedAdmissionsPerPass: 3 });
  assert.equal(two.issuedCount, 2);
  await expectError(call('POST', `/events/${id}/passes/batch`, { categoryId: cat.id, quantity: 1 }), 'INSUFFICIENT_INVENTORY');
  const p1 = two.passes[0].id;
  const qr1 = (await call('GET', `/events/${id}/passes/${p1}/qr`)).qrToken;

  // wrong gate is refused, right gate admits; a group pass admits 3 people, one at a time
  const atB = await call('POST', '/checkin/scan', { code: qr1, gateId: gateB.id, scanId: 'wb1' });
  assert.equal(atB.admitted, false);
  assert.equal(atB.status, 'WRONG_GATE');
  for (let i = 1; i <= 3; i++) {
    const r = await call('POST', '/checkin/scan', { code: qr1, gateId: gateA.id, scanId: `ga${i}` });
    assert.equal(r.admitted, true, `entry ${i}`);
  }
  const fourth = await call('POST', '/checkin/scan', { code: qr1, gateId: gateA.id, scanId: 'ga4' });
  assert.equal(fourth.admitted, false);
  assert.equal(fourth.status, 'ALREADY_USED');
  assert.ok(fourth.pass.lastEntryAt, 'used tickets show when they were used');
  assert.equal(fourth.canReenter, true);
  // the same scan sent again (lost answer) is the same entry, not "already used"
  const again = await call('POST', '/checkin/scan', { code: qr1, gateId: gateA.id, scanId: 'ga3' });
  assert.equal(again.admitted, true);
  assert.equal(again.replay, true);
  // re-entry allowed for this category
  const re = await call('POST', '/checkin/admit', { passId: p1, gateId: gateA.id, isReentry: true, idempotencyKey: 're-1' });
  assert.equal(re.transaction.people_count, 0);
  // zone checkpoint: VIP ok for this category
  const z = await call('POST', '/checkin/scan', { code: qr1, isZoneCheckpoint: true, zoneId: vip.id, zoneDirection: 'entry' });
  assert.equal(z.admitted, true);
  assert.equal(z.zoneOnly, true);

  // a door mistake is reversed: the seat comes back and the numbers go down
  const p2 = two.passes[1].id;
  const adm = await call('POST', `/events/${id}/checkin/admit`, { passId: p2, gateId: gateA.id, idempotencyKey: 'rev-1', peopleCount: 2 });
  let st = (await call('GET', `/events/${id}/stats`)).stats;
  const before = st.totalPeopleAdmitted;
  await call('POST', `/events/${id}/checkin/reverse`, { transactionId: adm.transaction.id, reason: 'wrong person' });
  await expectError(call('POST', `/events/${id}/checkin/reverse`, { transactionId: adm.transaction.id, reason: 'twice' }), 'ALREADY_REVERSED');
  st = (await call('GET', `/events/${id}/stats`)).stats;
  assert.equal(st.totalPeopleAdmitted, before - 2);
  const v = await call('POST', `/events/${id}/checkin/verify`, { code: (await call('GET', `/events/${id}/passes/${p2}/qr`)).qrToken });
  assert.equal(v.canAdmit, true);

  // guests: list, add, edit, import, assign to a pass, manual list entry, delete
  const list = (await call('POST', `/events/${id}/guest-lists`, { name: 'Partners' })).guestList;
  assert.ok((await call('GET', `/events/${id}/guest-lists`)).guestLists.some((l: any) => l.id === list.id));
  const g = { id: (await call('POST', `/events/${id}/guests`, { firstName: 'ლევან', lastName: 'ხარაძე', guestListId: list.id })).guestId };
  await call('PATCH', `/events/${id}/guests/${g.id}`, { company: 'ACME' });
  const imp = await call('POST', `/events/${id}/guests/import`, { guestListId: list.id, rows: [{ firstName: 'ანი', lastName: 'ბერიძე' }, { firstName: 'გია', lastName: 'კაპანაძე' }] });
  assert.equal(imp.importedCount, 2);
  const general = (await call('GET', `/events/${id}/categories`)).categories.find((c: any) => !c.unlimited && c.id !== cat.id);
  const one = await call('POST', `/events/${id}/passes/batch`, { categoryId: general.id, quantity: 1 });
  await call('POST', `/events/${id}/passes/${one.passes[0].id}/assign-guest`, { guestId: g.id });
  const manual = await call('POST', `/events/${id}/checkin/manual-guest`, { guestId: g.id, idempotencyKey: 'man-1' });
  assert.equal(manual.transaction.method, 'manual');
  const found = (await call('GET', `/events/${id}/guests?q=ანი`)).guests;
  assert.ok(found.length >= 1);
  await call('DELETE', `/events/${id}/guests/${found[0].id}`);
  const others = (await call('GET', `/events/${id}/guests?pageSize=50`)).guests.filter((x: any) => x.id !== g.id);
  await call('POST', `/events/${id}/guests/bulk-delete`, { guestIds: others.map((x: any) => x.id) });

  // event staff assignment
  const staff = (await call('GET', '/staff')).staff;
  const door = staff.find((s: any) => s.role_code !== 'super_admin');
  if (door) {
    await call('POST', `/events/${id}/staff`, { userId: door.id, roleCode: 'door_staff', assignedGateId: gateA.id });
    assert.ok((await call('GET', `/events/${id}/staff`)).staff.some((s: any) => s.user_id === door.id || s.id === door.id));
  }

  // designs
  const tpls = (await call('GET', `/events/${id}/templates`)).templates;
  const dup = await call('POST', `/events/${id}/templates/${tpls[0].id}/duplicate`);
  const dupId = dup.templateId;
  await call('PATCH', `/events/${id}/templates/${dupId}`, { name: 'Copy renamed' });
  await call('POST', `/events/${id}/templates/restore-defaults`);
  assert.ok((await call('GET', `/events/${id}/templates`)).templates.some((t: any) => t.name === 'Copy renamed'));
  await call('POST', `/events/${id}/invitation-artifacts`, { items: [] }).catch(() => undefined);

  // reports and logs
  const rep = await call('GET', `/events/${id}/reports`);
  assert.ok(rep);
  const sum = await call('GET', `/events/${id}/summary`);
  assert.ok(sum);
  const audit = (await call('GET', `/events/${id}/audit-logs`)).auditLogs;
  assert.ok(audit.some((a: any) => a.action === 'ADMISSION_REVERSED'));
  const logs = await call('GET', `/events/${id}/checkin/logs`);
  assert.ok(logs.admissions.length >= 5);
  assert.ok(logs.scanAttempts.some((a: any) => a.result_code === 'WRONG_GATE'));

  // invite registration: edit and block
  const s = await call('PUT', `/events/${id}/invites/settings`, { enabled: true, totalLimit: 0, maxPerPhone: 2 });
  await logout();
  const r = await call('POST', `/public/invite/${s.settings.token}/start`, { firstName: 'მარი', lastName: 'ჯაში', phone: '599888777', quantity: 2 });
  await loginAs(ADMIN);
  await call('PATCH', `/events/${id}/invites/registrations/${r.result.registrationId}`, { firstName: 'მარიამ', lastName: 'ჯაში', phone: '599888777' });
  await call('POST', `/events/${id}/invites/registrations/${r.result.registrationId}/block`, { blocked: true });
  const det = await call('GET', `/events/${id}/invites/registrations/${r.result.registrationId}`);
  assert.equal(det.registration.firstName, 'მარიამ');
  assert.equal(det.registration.status, 'blocked');

  // deleting the event removes it with everything in it; its tickets stop scanning
  await call('DELETE', `/events/${id}`);
  assert.equal((await call('GET', '/events')).events.some((e: any) => e.id === id), false);
  assert.equal((await call('POST', '/checkin/scan', { code: qr1, scanId: 'after-delete' })).status, 'INVALID');
  await logout();
});
