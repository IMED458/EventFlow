import { DocRef, DocumentData, QueryConstraint, RawRow, WriteBatch, dbOp, getRaw, orderBy, limit, where, writeBatch } from './fs';
import { chunk, genId, nowIso } from './util';

export type Row = Record<string, any>;

export const C = {
  orgs: 'orgs',
  members: 'members',
  meta: 'meta',
  events: 'events',
  zones: 'zones',
  gates: 'gates',
  eventStaff: 'eventStaff',
  categories: 'categories',
  guestLists: 'guestLists',
  guests: 'guests',
  passes: 'passes',
  templates: 'templates',
  admissions: 'admissions',
  scanAttempts: 'scanAttempts',
  zoneLogs: 'zoneLogs',
  audit: 'audit',
  artifacts: 'artifacts',
  invites: 'invites',
  inviteLinks: 'inviteLinks',
  registrations: 'registrations',
  batches: 'batches',
} as const;

export const db = () => null;
export const ref = (col: string, id: string): DocRef => ({ col, id });

export async function getRow(col: string, id: string | null | undefined): Promise<Row | null> {
  if (!id) return null;
  const hit = (await getRaw(col, [id])).get(id);
  return hit ? { id, ...hit.data } : null;
}

type Wire = { where: Array<[string, string, unknown]>; order: Array<[string, 'asc' | 'desc']>; limit?: number };
function toWire(constraints: QueryConstraint[]): Wire {
  const w: Wire = { where: [], order: [] };
  for (const c of constraints) {
    if (c.kind === 'where') w.where.push([c.field, c.op, c.value]);
    else if (c.kind === 'orderBy') w.order.push([c.field, c.dir]);
    else w.limit = c.n;
  }
  return w;
}
const toRows = (raw: RawRow[]): Row[] => raw.map(([id, data]) => ({ id, ...JSON.parse(data) }));

/** Query a collection. Without a limit every match is returned, 500 per request. */
export async function listRows(col: string, ...constraints: QueryConstraint[]): Promise<Row[]> {
  const w = toWire(constraints);
  if (w.limit !== undefined || w.order.length) {
    return toRows(await dbOp<RawRow[]>({ t: 'query', col, ...w, limit: w.limit ?? 5000 }));
  }
  const out: Row[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await dbOp<RawRow[]>({ t: 'query', col, where: w.where, order: [], limit: 500, ...(after !== undefined ? { after } : {}) });
    out.push(...toRows(page));
    if (page.length < 500) return out;
    after = page[page.length - 1][0];
  }
}

/** Newest-first list. */
export function listNewest(col: string, filters: QueryConstraint[], field: string, max: number): Promise<Row[]> {
  return listRows(col, ...filters, orderBy(field, 'desc'), limit(max));
}

/** Event-scoped word search (search_tokens array). */
export function searchByToken(col: string, eventId: string, token: string, max: number): Promise<Row[]> {
  return listRows(col, where('event_id', '==', eventId), where('search_tokens', 'array-contains', token), limit(max));
}

export const byEvent = (col: string, eventId: string, ...more: QueryConstraint[]) =>
  listRows(col, where('event_id', '==', eventId), ...more);

async function agg(col: string, constraints: QueryConstraint[], sums: string[]) {
  return dbOp<{ count: number; sums: Record<string, number> }>({ t: 'agg', col, where: toWire(constraints).where, sums });
}
export async function countWhere(col: string, ...constraints: QueryConstraint[]): Promise<number> {
  return (await agg(col, constraints, [])).count;
}
export async function sumWhere(col: string, field: string, ...constraints: QueryConstraint[]): Promise<number> {
  return Number((await agg(col, constraints, [field])).sums[field] || 0);
}

/** Fetch many docs by id in one request. */
export async function getMany(col: string, ids: Array<string | null | undefined>): Promise<Map<string, Row>> {
  const unique = Array.from(new Set(ids.filter(Boolean) as string[]));
  const out = new Map<string, Row>();
  const parts = await Promise.all(chunk(unique, 300).map((part) => getRaw(col, part)));
  parts.forEach((m) => m.forEach((hit, id) => out.set(id, { id, ...hit.data })));
  return out;
}

/** Writes in atomic chunks of ≤60 operations (keeps each request far below the Worker's CPU limit). */
export async function commitInChunks(ops: Array<(b: WriteBatch) => void>) {
  for (const part of chunk(ops, 60)) {
    const b = writeBatch();
    part.forEach((op) => op(b));
    await b.commit();
  }
}

export function auditOp(entry: {
  orgId: string;
  eventId?: string | null;
  actorId?: string | null;
  action: string;
  targetType: string;
  targetId: string;
  before?: unknown;
  after?: unknown;
}) {
  const id = genId('aud');
  const data: DocumentData = {
    org_id: entry.orgId,
    event_id: entry.eventId ?? null,
    actor_user_id: entry.actorId ?? null,
    action: entry.action,
    target_type: entry.targetType,
    target_id: entry.targetId,
    before_json: entry.before === undefined ? null : JSON.stringify(entry.before),
    after_json: entry.after === undefined ? null : JSON.stringify(entry.after),
    created_at: nowIso(),
  };
  return (b: WriteBatch) => b.set(ref(C.audit, id), data);
}

export function withoutId<T extends Row>(row: T): Omit<T, 'id'> {
  const { id: _id, ...rest } = row;
  return rest;
}
