import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateScanAccess,
  hasPermission,
  normalizeSearchText,
  validateInventoryAllocation,
} from '../src/lib/domain';

test('Georgian and Latin search normalization handles whitespace and casing', () => {
  assert.equal(normalizeSearchText('  გიორგი   ბერიძე '), 'გიორგი ბერიძე');
  assert.equal(normalizeSearchText('  Giorgi   BERIDZE  '), 'giorgi beridze');
});

test('Inventory allocation blocks over-issuance beyond capacity', () => {
  const okRes = validateInventoryAllocation(100, 40, 60);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.remaining, 0);

  const failRes = validateInventoryAllocation(100, 0, 101);
  assert.equal(failRes.ok, false);
  assert.equal(failRes.errorCode, 'INSUFFICIENT_INVENTORY');
});

test('RBAC prevents door_staff from issuing passes while allowing event_manager', () => {
  assert.equal(hasPermission('door_staff', 'pass:issue'), false);
  assert.equal(hasPermission('door_staff', 'checkin:scan'), true);
  assert.equal(hasPermission('event_manager', 'pass:issue'), true);
  assert.equal(hasPermission('door_staff', 'pass:issue', ['pass:issue']), true);
});

test('Scan evaluation handles single-use, partial group, wrong event, wrong zone, and revoked passes', () => {
  const valid = evaluateScanAccess({
    passExists: true,
    passEventId: 'ev1',
    selectedEventId: 'ev1',
    passStatus: 'active',
    credentialActive: true,
    allowedAdmissions: 4,
    usedAdmissions: 0,
  });
  assert.equal(valid.status, 'VALID');
  assert.equal(valid.remainingAdmissions, 4);

  const partial = evaluateScanAccess({
    passExists: true,
    passEventId: 'ev1',
    selectedEventId: 'ev1',
    passStatus: 'active',
    credentialActive: true,
    allowedAdmissions: 4,
    usedAdmissions: 2,
  });
  assert.equal(partial.status, 'PARTIALLY_USED');
  assert.equal(partial.remainingAdmissions, 2);

  const used = evaluateScanAccess({
    passExists: true,
    passEventId: 'ev1',
    selectedEventId: 'ev1',
    passStatus: 'active',
    credentialActive: true,
    allowedAdmissions: 1,
    usedAdmissions: 1,
  });
  assert.equal(used.status, 'ALREADY_USED');
  assert.equal(used.canAdmit, false);

  const wrongZone = evaluateScanAccess({
    passExists: true,
    passEventId: 'ev1',
    selectedEventId: 'ev1',
    passStatus: 'active',
    credentialActive: true,
    allowedAdmissions: 1,
    usedAdmissions: 0,
    allowedZoneIds: ['zone_general'],
    selectedZoneId: 'zone_vip',
  });
  assert.equal(wrongZone.status, 'WRONG_ZONE');
  assert.equal(wrongZone.canAdmit, false);

  const wrongEvent = evaluateScanAccess({
    passExists: true,
    passEventId: 'ev1',
    selectedEventId: 'ev2',
    passStatus: 'active',
    credentialActive: true,
  });
  assert.equal(wrongEvent.status, 'WRONG_EVENT');

  const revoked = evaluateScanAccess({
    passExists: true,
    passEventId: 'ev1',
    selectedEventId: 'ev1',
    passStatus: 'revoked',
    credentialActive: true,
  });
  assert.equal(revoked.status, 'REVOKED');
});
