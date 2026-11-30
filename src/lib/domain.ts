export type RoleCode =
  | 'super_admin'
  | 'org_admin'
  | 'event_manager'
  | 'ticket_manager'
  | 'door_supervisor'
  | 'door_staff'
  | 'vip_staff'
  | 'analyst';

export type PermissionCode =
  | 'org:manage'
  | 'org:view'
  | 'event:create'
  | 'event:edit'
  | 'event:delete'
  | 'event:view'
  | 'category:manage'
  | 'category:view'
  | 'pass:issue'
  | 'pass:revoke'
  | 'pass:view'
  | 'guest:create'
  | 'guest:edit'
  | 'guest:delete'
  | 'guest:import'
  | 'guest:export'
  | 'guest:view'
  | 'guest:view_pii'
  | 'template:manage'
  | 'template:view'
  | 'checkin:scan'
  | 'checkin:manual'
  | 'checkin:reverse'
  | 'checkin:zone_scan'
  | 'checkin:view_logs'
  | 'access:manage'
  | 'staff:manage'
  | 'staff:view'
  | 'report:view'
  | 'report:export'
  | 'audit:view'
  | 'settings:manage';

export const ALL_PERMISSIONS: PermissionCode[] = [
  'org:manage',
  'org:view',
  'event:create',
  'event:edit',
  'event:delete',
  'event:view',
  'category:manage',
  'category:view',
  'pass:issue',
  'pass:revoke',
  'pass:view',
  'guest:create',
  'guest:edit',
  'guest:delete',
  'guest:import',
  'guest:export',
  'guest:view',
  'guest:view_pii',
  'template:manage',
  'template:view',
  'checkin:scan',
  'checkin:manual',
  'checkin:reverse',
  'checkin:zone_scan',
  'checkin:view_logs',
  'access:manage',
  'staff:manage',
  'staff:view',
  'report:view',
  'report:export',
  'audit:view',
  'settings:manage',
];

export const ROLE_DEFAULT_PERMISSIONS: Record<RoleCode, PermissionCode[]> = {
  super_admin: [...ALL_PERMISSIONS],
  org_admin: [
    'org:manage',
    'org:view',
    'event:create',
    'event:edit',
    'event:delete',
    'event:view',
    'category:manage',
    'category:view',
    'pass:issue',
    'pass:revoke',
    'pass:view',
    'guest:create',
    'guest:edit',
    'guest:delete',
    'guest:import',
    'guest:export',
    'guest:view',
    'guest:view_pii',
    'template:manage',
    'template:view',
    'checkin:scan',
    'checkin:manual',
    'checkin:reverse',
    'checkin:zone_scan',
    'checkin:view_logs',
    'access:manage',
    'staff:manage',
    'staff:view',
    'report:view',
    'report:export',
    'audit:view',
    'settings:manage',
  ],
  event_manager: [
    'org:view',
    'event:edit',
    'event:view',
    'category:manage',
    'category:view',
    'pass:issue',
    'pass:revoke',
    'pass:view',
    'guest:create',
    'guest:edit',
    'guest:delete',
    'guest:import',
    'guest:export',
    'guest:view',
    'guest:view_pii',
    'template:manage',
    'template:view',
    'checkin:scan',
    'checkin:manual',
    'checkin:reverse',
    'checkin:zone_scan',
    'checkin:view_logs',
    'access:manage',
    'staff:manage',
    'staff:view',
    'report:view',
    'report:export',
    'audit:view',
  ],
  ticket_manager: [
    'org:view',
    'event:view',
    'category:view',
    'pass:issue',
    'pass:revoke',
    'pass:view',
    'guest:create',
    'guest:edit',
    'guest:import',
    'guest:export',
    'guest:view',
    'guest:view_pii',
    'template:view',
    'report:view',
  ],
  door_supervisor: [
    'event:view',
    'category:view',
    'pass:view',
    'guest:view',
    'guest:view_pii',
    'checkin:scan',
    'checkin:manual',
    'checkin:reverse',
    'checkin:zone_scan',
    'checkin:view_logs',
    'report:view',
  ],
  door_staff: [
    'event:view',
    'category:view',
    'pass:view',
    'guest:view',
    'checkin:scan',
    'checkin:manual',
    'checkin:view_logs',
  ],
  vip_staff: [
    'event:view',
    'category:view',
    'pass:view',
    'guest:view',
    'checkin:zone_scan',
    'checkin:view_logs',
  ],
  analyst: [
    'org:view',
    'event:view',
    'category:view',
    'pass:view',
    'guest:view',
    'checkin:view_logs',
    'report:view',
    'report:export',
  ],
};

export function resolveEffectivePermissions(
  roleCode: RoleCode,
  customGrants: string[] = [],
  customRevokes: string[] = []
): Set<PermissionCode> {
  const base = new Set<PermissionCode>(ROLE_DEFAULT_PERMISSIONS[roleCode] ?? []);
  for (const grant of customGrants) {
    if ((ALL_PERMISSIONS as string[]).includes(grant)) {
      base.add(grant as PermissionCode);
    }
  }
  for (const revoke of customRevokes) {
    base.delete(revoke as PermissionCode);
  }
  return base;
}

export function hasPermission(
  roleCode: RoleCode,
  required: PermissionCode,
  customGrants: string[] = [],
  customRevokes: string[] = []
): boolean {
  if (roleCode === 'super_admin') return true;
  return resolveEffectivePermissions(roleCode, customGrants, customRevokes).has(required);
}

export function normalizeSearchText(input: string): string {
  return input
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeRemainingAdmissions(allowed: number, used: number): number {
  return Math.max(0, allowed - used);
}

export function validateInventoryAllocation(
  totalQuantity: number,
  issuedQuantity: number,
  requestedQuantity: number
): { ok: boolean; remaining: number; errorCode?: string } {
  const remaining = Math.max(0, totalQuantity - issuedQuantity);
  if (requestedQuantity <= 0 || !Number.isInteger(requestedQuantity)) {
    return { ok: false, remaining, errorCode: 'INVALID_QUANTITY' };
  }
  if (requestedQuantity > remaining) {
    return { ok: false, remaining, errorCode: 'INSUFFICIENT_INVENTORY' };
  }
  return { ok: true, remaining: remaining - requestedQuantity };
}

export type ScanStatusCode =
  | 'VALID'
  | 'PARTIALLY_USED'
  | 'ALREADY_USED'
  | 'REVOKED'
  | 'WRONG_EVENT'
  | 'WRONG_ZONE'
  | 'WRONG_GATE'
  | 'EXPIRED'
  | 'INVALID';

export interface PassEvaluationInput {
  passExists: boolean;
  passEventId?: string;
  selectedEventId: string;
  passStatus?: 'active' | 'revoked' | 'voided' | 'expired';
  credentialActive?: boolean;
  allowedAdmissions?: number;
  usedAdmissions?: number;
  allowReentry?: boolean;
  validFrom?: string | null;
  validUntil?: string | null;
  allowedGateIds?: string[] | null;
  selectedGateId?: string | null;
  allowedZoneIds?: string[] | null;
  selectedZoneId?: string | null;
  isZoneCheckpoint?: boolean;
  now?: Date;
}

export interface PassEvaluationResult {
  status: ScanStatusCode;
  canAdmit: boolean;
  canReenter: boolean;
  remainingAdmissions: number;
  usedAdmissions: number;
  allowedAdmissions: number;
}

export function evaluateScanAccess(input: PassEvaluationInput): PassEvaluationResult {
  // A revoked pass is reported as revoked (not just "invalid") so door staff see why.
  if (
    input.passExists &&
    input.passEventId === input.selectedEventId &&
    (input.passStatus === 'revoked' || input.passStatus === 'voided')
  ) {
    return {
      status: 'REVOKED',
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: 0,
      usedAdmissions: input.usedAdmissions ?? 0,
      allowedAdmissions: input.allowedAdmissions ?? 1,
    };
  }

  if (!input.passExists || input.credentialActive === false) {
    return {
      status: 'INVALID',
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: 0,
      usedAdmissions: 0,
      allowedAdmissions: 0,
    };
  }

  const allowed = input.allowedAdmissions ?? 1;
  const used = input.usedAdmissions ?? 0;
  const remaining = computeRemainingAdmissions(allowed, used);

  if (input.passEventId !== input.selectedEventId) {
    return {
      status: 'WRONG_EVENT',
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed,
    };
  }

  if (input.passStatus === 'revoked' || input.passStatus === 'voided') {
    return {
      status: 'REVOKED',
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed,
    };
  }

  const now = input.now ?? new Date();
  if (input.passStatus === 'expired') {
    return {
      status: 'EXPIRED',
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed,
    };
  }
  if (input.validFrom && new Date(input.validFrom) > now) {
    return {
      status: 'EXPIRED',
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed,
    };
  }
  if (input.validUntil && new Date(input.validUntil) < now) {
    return {
      status: 'EXPIRED',
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed,
    };
  }

  if (
    input.selectedZoneId &&
    input.allowedZoneIds &&
    input.allowedZoneIds.length > 0 &&
    !input.allowedZoneIds.includes(input.selectedZoneId)
  ) {
    return {
      status: 'WRONG_ZONE',
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed,
    };
  }

  if (
    input.selectedGateId &&
    input.allowedGateIds &&
    input.allowedGateIds.length > 0 &&
    !input.allowedGateIds.includes(input.selectedGateId)
  ) {
    return {
      status: 'WRONG_GATE',
      canAdmit: false,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed,
    };
  }

  // At internal VIP/Backstage zone checkpoints, an already-admitted pass can enter the zone
  // as long as the pass is active and has zone permission.
  if (input.isZoneCheckpoint) {
    return {
      status: 'VALID',
      canAdmit: true,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed,
    };
  }

  if (remaining <= 0) {
    return {
      status: 'ALREADY_USED',
      canAdmit: false,
      canReenter: Boolean(input.allowReentry),
      remainingAdmissions: 0,
      usedAdmissions: used,
      allowedAdmissions: allowed,
    };
  }

  if (used > 0 && remaining > 0) {
    return {
      status: 'PARTIALLY_USED',
      canAdmit: true,
      canReenter: false,
      remainingAdmissions: remaining,
      usedAdmissions: used,
      allowedAdmissions: allowed,
    };
  }

  return {
    status: 'VALID',
    canAdmit: true,
    canReenter: false,
    remainingAdmissions: remaining,
    usedAdmissions: used,
    allowedAdmissions: allowed,
  };
}
