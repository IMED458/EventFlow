import { DatabaseSync } from 'node:sqlite';

export function getEventLiveStats(db: DatabaseSync, eventId: string) {
  const event = db
    .prepare('SELECT id, name, total_capacity, estimated_attendees, status, auto_admit_on_scan FROM events WHERE id = ?')
    .get(eventId) as Record<string, unknown> | undefined;

  if (!event) return null;

  const passAgg = db
    .prepare(`
      SELECT
        COUNT(CASE WHEN status = 'active' THEN 1 END) as active_passes,
        COUNT(CASE WHEN status = 'revoked' THEN 1 END) as revoked_passes,
        COALESCE(SUM(CASE WHEN status = 'active' THEN allowed_admissions ELSE 0 END), 0) as expected_attendees,
        COUNT(CASE WHEN status = 'active' AND used_admissions > 0 THEN 1 END) as unique_passes_used
      FROM passes
      WHERE event_id = ?
    `)
    .get(eventId) as Record<string, number>;

  // Ledger-derived event admission counts (excludes internal access_zone_logs!)
  const admAgg = db
    .prepare(`
      SELECT
        COALESCE(SUM(people_count), 0) as total_people_admitted,
        COALESCE(SUM(CASE WHEN method = 'qr' THEN people_count ELSE 0 END), 0) as qr_admissions,
        COALESCE(SUM(CASE WHEN method = 'manual' THEN people_count ELSE 0 END), 0) as manual_admissions
      FROM admission_transactions
      WHERE event_id = ?
    `)
    .get(eventId) as Record<string, number>;

  const totalExpected = Number(passAgg.expected_attendees || 0);
  const totalAdmitted = Math.max(0, Number(admAgg.total_people_admitted || 0));

  const categoryRows = db
    .prepare(`
      SELECT
        tc.id,
        tc.name,
        tc.color,
        tc.total_quantity,
        tc.price_gel,
        tc.max_admissions_per_pass,
        COUNT(CASE WHEN p.status = 'active' THEN 1 END) as issued_count,
        COUNT(CASE WHEN p.status = 'revoked' THEN 1 END) as revoked_count,
        COUNT(CASE WHEN p.status = 'active' AND p.used_admissions > 0 THEN 1 END) as unique_used_count,
        COALESCE(SUM(CASE WHEN p.status = 'active' THEN p.used_admissions ELSE 0 END), 0) as checked_in_people,
        COALESCE(SUM(CASE WHEN p.status = 'active' THEN p.allowed_admissions ELSE 0 END), 0) as expected_people
      FROM ticket_categories tc
      LEFT JOIN passes p ON p.category_id = tc.id
      WHERE tc.event_id = ?
      GROUP BY tc.id
      ORDER BY tc.total_quantity DESC
    `)
    .all(eventId) as Array<Record<string, unknown>>;

  const totalAllocated = categoryRows.reduce((s, r) => s + Number(r.total_quantity || 0), 0);

  const byGate = db
    .prepare(`
      SELECT
        COALESCE(eg.id, 'unassigned') as gate_id,
        COALESCE(eg.name, 'სტანდარტული შესასვლელი') as gate_name,
        COALESCE(SUM(at.people_count), 0) as people_admitted,
        COUNT(CASE WHEN at.action_type = 'admit' AND at.status = 'committed' THEN 1 END) as scan_count
      FROM admission_transactions at
      LEFT JOIN entry_gates eg ON eg.id = at.gate_id
      WHERE at.event_id = ?
      GROUP BY gate_id, gate_name
      ORDER BY people_admitted DESC
    `)
    .all(eventId) as Array<Record<string, unknown>>;

  const byOperator = db
    .prepare(`
      SELECT
        COALESCE(u.id, 'system') as operator_id,
        COALESCE(u.full_name, 'System') as operator_name,
        COALESCE(SUM(at.people_count), 0) as people_admitted,
        COUNT(CASE WHEN at.action_type = 'admit' AND at.status = 'committed' THEN 1 END) as checkins_count
      FROM admission_transactions at
      LEFT JOIN users u ON u.id = at.operator_user_id
      WHERE at.event_id = ?
      GROUP BY operator_id, operator_name
      ORDER BY people_admitted DESC
    `)
    .all(eventId) as Array<Record<string, unknown>>;

  const byHour = db
    .prepare(`
      SELECT
        substr(created_at, 1, 13) || ':00' as hour_bucket,
        COALESCE(SUM(people_count), 0) as people_admitted
      FROM admission_transactions
      WHERE event_id = ?
      GROUP BY hour_bucket
      ORDER BY hour_bucket ASC
    `)
    .all(eventId) as Array<{ hour_bucket: string; people_admitted: number }>;

  const scanAttemptCounts = db
    .prepare(`
      SELECT
        COUNT(CASE WHEN result_code = 'INVALID' THEN 1 END) as invalid_attempts,
        COUNT(CASE WHEN result_code = 'REVOKED' THEN 1 END) as revoked_attempts,
        COUNT(CASE WHEN result_code IN ('ALREADY_USED', 'WRONG_ZONE', 'WRONG_GATE', 'WRONG_EVENT', 'EXPIRED') THEN 1 END) as denied_attempts
      FROM scan_attempts
      WHERE event_id = ?
    `)
    .get(eventId) as Record<string, number>;

  const zoneActivity = db
    .prepare(`
      SELECT
        az.id as zone_id,
        az.name as zone_name,
        az.capacity as zone_capacity,
        az.is_restricted,
        COUNT(CASE WHEN azl.direction = 'entry' AND azl.result = 'granted' THEN 1 END) as entries,
        COUNT(CASE WHEN azl.direction = 'exit' AND azl.result = 'granted' THEN 1 END) as exits,
        COUNT(CASE WHEN azl.result = 'denied' THEN 1 END) as denied
      FROM access_zones az
      LEFT JOIN access_zone_logs azl ON azl.zone_id = az.id
      WHERE az.event_id = ?
      GROUP BY az.id
      ORDER BY az.is_restricted ASC, az.name ASC
    `)
    .all(eventId) as Array<Record<string, unknown>>;

  return {
    eventId: String(event.id),
    eventName: String(event.name),
    status: String(event.status),
    autoAdmitOnScan: event.auto_admit_on_scan === 1,
    totalCapacity: Number(event.total_capacity || 0),
    totalAllocated,
    totalIssuedPasses: Number(passAgg.active_passes || 0),
    totalRevokedPasses: Number(passAgg.revoked_passes || 0),
    totalExpectedAttendees: totalExpected,
    uniquePassesUsed: Number(passAgg.unique_passes_used || 0),
    totalPeopleAdmitted: totalAdmitted,
    remainingAdmissionAllowances: Math.max(0, totalExpected - totalAdmitted),
    remainingCapacity: Math.max(0, Number(event.total_capacity || 0) - totalAdmitted),
    qrAdmissions: Math.max(0, Number(admAgg.qr_admissions || 0)),
    manualAdmissions: Math.max(0, Number(admAgg.manual_admissions || 0)),
    invalidScanAttempts: Number(scanAttemptCounts.invalid_attempts || 0),
    revokedPassAttempts: Number(scanAttemptCounts.revoked_attempts || 0),
    deniedEntries: Number(scanAttemptCounts.denied_attempts || 0),
    byCategory: categoryRows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      color: String(r.color),
      totalQuantity: Number(r.total_quantity),
      issuedCount: Number(r.issued_count),
      remainingCount: Math.max(0, Number(r.total_quantity) - Number(r.issued_count)),
      revokedCount: Number(r.revoked_count),
      uniqueUsedCount: Number(r.unique_used_count),
      checkedInPeople: Number(r.checked_in_people),
      expectedPeople: Number(r.expected_people),
      priceGel: Number(r.price_gel || 0),
    })),
    byGate,
    byOperator,
    byHour,
    zoneActivity: zoneActivity.map((z) => ({
      zoneId: String(z.zone_id),
      zoneName: String(z.zone_name),
      capacity: Number(z.zone_capacity),
      isRestricted: z.is_restricted === 1,
      entries: Number(z.entries),
      exits: Number(z.exits),
      currentOccupancy: Math.max(0, Number(z.entries) - Number(z.exits)),
      denied: Number(z.denied),
    })),
  };
}
