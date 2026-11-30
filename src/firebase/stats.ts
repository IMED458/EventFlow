import { where } from 'firebase/firestore';
import { C, Row, byEvent, countWhere, getRow, listRows, sumWhere } from './store';

// Statistics use Firestore count()/sum() aggregations (≈1 read per 1000
// matching entries) instead of downloading every pass, and results are cached
// briefly so busy dashboards and scanners stay well inside free quotas.

const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}
export function invalidateStats(eventId?: string) {
  if (!eventId) return cache.clear();
  for (const k of cache.keys()) if (k.includes(eventId)) cache.delete(k);
}

const ev = (eventId: string) => where('event_id', '==', eventId);

export async function lightStats(eventId: string) {
  return cached(`light:${eventId}`, 8_000, async () => {
    const event = await getRow(C.events, eventId);
    const [admitted, issued, expected, used] = await Promise.all([
      sumWhere(C.admissions, 'people_count', ev(eventId), where('status', '==', 'committed')),
      countWhere(C.passes, ev(eventId), where('status', '==', 'active')),
      sumWhere(C.passes, 'allowed_admissions', ev(eventId), where('status', '==', 'active')),
      countWhere(C.passes, ev(eventId), where('status', '==', 'active'), where('used', '==', true)),
    ]);
    const capacity = Number(event?.total_capacity || 0);
    return {
      eventId,
      eventName: String(event?.name || ''),
      status: String(event?.status || ''),
      autoAdmitOnScan: Number(event?.auto_admit_on_scan || 0) === 1,
      totalCapacity: capacity,
      totalIssuedPasses: issued,
      totalExpectedAttendees: expected,
      uniquePassesUsed: used,
      totalPeopleAdmitted: admitted,
      remainingAdmissionAllowances: Math.max(0, expected - admitted),
      remainingCapacity: Math.max(0, capacity - admitted),
    };
  });
}

export async function categoryCounts(categoryId: string) {
  const c = where('category_id', '==', categoryId);
  const [issued, revoked, used, people, expected] = await Promise.all([
    countWhere(C.passes, c, where('status', '==', 'active')),
    countWhere(C.passes, c, where('status', '==', 'revoked')),
    countWhere(C.passes, c, where('status', '==', 'active'), where('used', '==', true)),
    sumWhere(C.passes, 'used_admissions', c, where('status', '==', 'active')),
    sumWhere(C.passes, 'allowed_admissions', c, where('status', '==', 'active')),
  ]);
  return { issued, revoked, used, people, expected };
}

export async function fullStats(eventId: string) {
  return cached(`full:${eventId}`, 20_000, async () => {
    const base = await lightStats(eventId);
    const [categories, gates, zones, revokedPasses, qrAdm, manualAdm, invalid, revokedAttempts, denied] = await Promise.all([
      byEvent(C.categories, eventId),
      byEvent(C.gates, eventId),
      byEvent(C.zones, eventId),
      countWhere(C.passes, ev(eventId), where('status', '==', 'revoked')),
      sumWhere(C.admissions, 'people_count', ev(eventId), where('status', '==', 'committed'), where('method', '==', 'qr')),
      sumWhere(C.admissions, 'people_count', ev(eventId), where('status', '==', 'committed'), where('method', '==', 'manual')),
      countWhere(C.scanAttempts, ev(eventId), where('result_code', '==', 'INVALID')),
      countWhere(C.scanAttempts, ev(eventId), where('result_code', '==', 'REVOKED')),
      countWhere(C.scanAttempts, ev(eventId)),
    ]);

    const byCategory = await Promise.all(
      categories.map(async (cat) => {
        const n = await categoryCounts(cat.id);
        return {
          id: cat.id,
          name: String(cat.name),
          color: String(cat.color || '#4F46E5'),
          totalQuantity: Number(cat.total_quantity || 0),
          issuedCount: n.issued,
          remainingCount: Math.max(0, Number(cat.total_quantity || 0) - n.issued),
          revokedCount: n.revoked,
          uniqueUsedCount: n.used,
          checkedInPeople: n.people,
          expectedPeople: n.expected,
          priceGel: Number(cat.price_gel || 0),
        };
      })
    );

    const byGate = (
      await Promise.all(
        gates.map(async (g) => ({
          gate_id: g.id,
          gate_name: String(g.name),
          people_admitted: await sumWhere(C.admissions, 'people_count', ev(eventId), where('status', '==', 'committed'), where('gate_id', '==', g.id)),
          scan_count: await countWhere(C.admissions, ev(eventId), where('status', '==', 'committed'), where('gate_id', '==', g.id)),
        }))
      )
    )
      .filter((g) => g.scan_count > 0)
      .sort((a, b) => b.people_admitted - a.people_admitted);

    // Hourly entries: admissions carry an `hour_key` (YYYY-MM-DDTHH). Look at the 12 hours up to now.
    const hours: string[] = [];
    const now = new Date();
    for (let i = 11; i >= 0; i--) hours.push(new Date(now.getTime() - i * 3600_000).toISOString().slice(0, 13));
    const byHour = (
      await Promise.all(
        hours.map(async (h) => ({
          hour_bucket: `${h}:00`,
          people_admitted: await sumWhere(C.admissions, 'people_count', ev(eventId), where('status', '==', 'committed'), where('hour_key', '==', h)),
        }))
      )
    ).filter((h) => h.people_admitted > 0);

    const zoneActivity = await Promise.all(
      zones.map(async (z) => {
        const zw = where('zone_id', '==', z.id);
        const [entries, exits, deniedZ] = await Promise.all([
          countWhere(C.zoneLogs, zw, where('result', '==', 'granted'), where('direction', '==', 'entry')),
          countWhere(C.zoneLogs, zw, where('result', '==', 'granted'), where('direction', '==', 'exit')),
          countWhere(C.zoneLogs, zw, where('result', '==', 'denied')),
        ]);
        return {
          zoneId: z.id,
          zoneName: String(z.name),
          capacity: Number(z.capacity || 0),
          isRestricted: Number(z.is_restricted) === 1,
          entries,
          exits,
          currentOccupancy: Math.max(0, entries - exits),
          denied: deniedZ,
        };
      })
    );

    return {
      ...base,
      totalAllocated: categories.reduce((s, c) => s + Number(c.total_quantity || 0), 0),
      totalRevokedPasses: revokedPasses,
      qrAdmissions: qrAdm,
      manualAdmissions: manualAdm,
      invalidScanAttempts: invalid,
      revokedPassAttempts: revokedAttempts,
      deniedEntries: denied,
      byCategory,
      byGate,
      byOperator: [] as Row[],
      byHour,
      zoneActivity,
    };
  });
}

export async function listGates(eventId: string) {
  return (await listRows(C.gates, ev(eventId))).sort((a, b) => String(a.name).localeCompare(String(b.name)));
}
export async function listZones(eventId: string) {
  return (await listRows(C.zones, ev(eventId))).sort(
    (a, b) => Number(a.is_restricted) - Number(b.is_restricted) || String(a.name).localeCompare(String(b.name))
  );
}
