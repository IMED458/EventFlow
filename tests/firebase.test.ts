// End-to-end tests against the Firebase emulators (Firestore + Auth) with the
// real firestore.rules. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { doc, getDoc, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { request } from '../src/firebase/api';
import { getFirebase } from '../src/firebase/app';
import { sha256Hex } from '../src/firebase/util';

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

  // door staff cannot change configuration — enforced by Firestore rules, not just the UI
  const { db } = getFirebase();
  await expectError(updateDoc(doc(db, 'events', eventId), { name: 'hacked' }));
  await expectError(updateDoc(doc(db, 'passes', v1.pass.id), { status: 'active', used_admissions: 0, allowed_admissions: 99 }));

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

test('rules: guests cannot cheat the counter, the phone check or other data', async () => {
  const { db } = getFirebase();
  const inv = (await getDoc(doc(db, 'invites', eventId))).data()!;
  const phone = '+995511223344';
  const goodId = await sha256Hex(`${eventId}|${phone}`);
  const reg = (id: string, requested: number, passIds: string[]) => ({
    event_id: eventId, first_name: 'A', last_name: 'B', phone, status: 'active', source: 'public', requested,
    pass_ids: passIds, created_at: 'x', updated_at: 'x', verified: false, search_tokens: [],
  });

  // registration without bumping the counter
  await expectError(setDoc(doc(db, 'registrations', goodId), reg(goodId, 1, ['p1'])));
  // wrong id (not sha256(event|phone)) → can't fake a second registration for the same phone
  const b1 = writeBatch(db);
  b1.set(doc(db, 'registrations', 'fake-id'), reg('fake-id', 1, ['p1']));
  b1.update(doc(db, 'invites', eventId), { allocated: inv.allocated + 1, last_reg: 'fake-id' });
  await expectError(b1.commit());
  // bump counter by less than requested
  const b2 = writeBatch(db);
  b2.set(doc(db, 'registrations', goodId), reg(goodId, 3, ['p1', 'p2', 'p3']));
  b2.update(doc(db, 'invites', eventId), { allocated: inv.allocated + 1, last_reg: goodId });
  await expectError(b2.commit());
  // raise the limit / reset the counter
  await expectError(updateDoc(doc(db, 'invites', eventId), { limit: 99999 }));
  await expectError(updateDoc(doc(db, 'invites', eventId), { allocated: 0, last_reg: goodId }));
  // read private data
  await expectError(getDoc(doc(db, 'events', eventId)));
  await expectError(getDoc(doc(db, 'members', 'anything')));
  // mark own pass as unused again
  await loginAs(DOOR);
  const passes = await call('GET', `/events/${eventId}/checkin/logs`);
  const adm = passes.admissions[0];
  await expectError(updateDoc(doc(db, 'passes', adm.pass_id), { used_admissions: 0, used: false, status: 'active', allowed_admissions: 50 }));
  await logout();
});
