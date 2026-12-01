import {
  DocumentData,
  QueryConstraint,
  collection,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  where,
  getAggregateFromServer,
  sum,
  writeBatch,
  WriteBatch,
} from 'firebase/firestore';
import { getFirebase } from './app';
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

export const db = () => getFirebase().db;
export const ref = (col: string, id: string) => doc(db(), col, id);
export const colRef = (col: string) => collection(db(), col);

export async function getRow(col: string, id: string | null | undefined): Promise<Row | null> {
  if (!id) return null;
  const snap = await getDoc(ref(col, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function listRows(col: string, ...constraints: QueryConstraint[]): Promise<Row[]> {
  const snap = await getDocs(query(colRef(col), ...constraints));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/**
 * Newest-first list. Uses the composite index when it exists; until then
 * (index not deployed / still building) it falls back to an unsorted read
 * sorted in the browser, so screens keep working.
 */
export async function listNewest(col: string, filters: QueryConstraint[], field: string, max: number): Promise<Row[]> {
  try {
    return await listRows(col, ...filters, orderBy(field, 'desc'), limit(max));
  } catch (err) {
    if (!missingIndex(err, `sorted list(${col})`)) throw err;
    const rows = await listRows(col, ...filters, limit(Math.max(max, 1000)));
    return rows.sort((a, b) => String(b[field] ?? '').localeCompare(String(a[field] ?? ''))).slice(0, max);
  }
}

/** Event-scoped `array-contains` search with the same no-index fallback. */
export async function searchByToken(col: string, eventId: string, token: string, max: number): Promise<Row[]> {
  try {
    return await listRows(col, where('event_id', '==', eventId), where('search_tokens', 'array-contains', token), limit(max));
  } catch (err) {
    if (!missingIndex(err, `search(${col})`)) throw err;
    return (await listRows(col, where('search_tokens', 'array-contains', token), limit(max * 3))).filter((r) => r.event_id === eventId).slice(0, max);
  }
}

export const byEvent = (col: string, eventId: string, ...more: QueryConstraint[]) =>
  listRows(col, where('event_id', '==', eventId), ...more);

/**
 * Statistics must never block a screen. If Firestore still builds an index
 * (or it was not deployed yet) the numbers are computed from the documents
 * instead, and a console warning carries the link that creates the index.
 */
const warned = new Set<string>();
function missingIndex(err: unknown, what: string): boolean {
  const code = (err as { code?: string })?.code;
  if (code !== 'failed-precondition') return false;
  if (!warned.has(what)) {
    warned.add(what);
    console.warn(`[EventFlow] Firestore index missing for ${what} — run "npm run deploy:rules" or open the link below.`, (err as Error).message);
  }
  return true;
}

export async function countWhere(col: string, ...constraints: QueryConstraint[]): Promise<number> {
  try {
    const snap = await getCountFromServer(query(colRef(col), ...constraints));
    return snap.data().count;
  } catch (err) {
    if (!missingIndex(err, `count(${col})`)) throw err;
    // no index yet: count the documents directly (costs reads, but correct)
    try {
      return (await getDocs(query(colRef(col), ...constraints))).size;
    } catch {
      return 0;
    }
  }
}

export async function sumWhere(col: string, field: string, ...constraints: QueryConstraint[]): Promise<number> {
  try {
    const snap = await getAggregateFromServer(query(colRef(col), ...constraints), { total: sum(field) });
    return Number(snap.data().total || 0);
  } catch (err) {
    if (!missingIndex(err, `sum(${col}.${field})`)) throw err;
    // no index yet: add the field up in the browser (costs reads, but correct)
    try {
      const snap = await getDocs(query(colRef(col), ...constraints));
      return snap.docs.reduce((t, d) => t + Number(d.get(field) || 0), 0);
    } catch {
      return 0;
    }
  }
}

/** Fetch many docs by id (in parallel, de-duplicated). */
export async function getMany(col: string, ids: Array<string | null | undefined>): Promise<Map<string, Row>> {
  const unique = Array.from(new Set(ids.filter(Boolean) as string[]));
  const out = new Map<string, Row>();
  for (const part of chunk(unique, 30)) {
    const rows = await Promise.all(part.map((id) => getRow(col, id)));
    rows.forEach((r) => r && out.set(r.id, r));
  }
  return out;
}

/** Writes in batches of ≤450 operations (Firestore limit is 500). */
export async function commitInChunks(ops: Array<(b: WriteBatch) => void>) {
  for (const part of chunk(ops, 450)) {
    const b = writeBatch(db());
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
