/**
 * The handful of Firestore building blocks the app logic uses, implemented on
 * top of the EventFlow Worker (Cloudflare D1). Same names and behaviour, so the
 * API handlers did not have to change.
 *
 * Operations issued in the same moment (e.g. Promise.all) travel together in
 * one HTTP request and one D1 batch.
 */
import { ApiError } from './util';
import { apiCall } from './app';

export type DocumentData = Record<string, any>;

// ── query constraints ──────────────────────────────────────────────────────
export type WhereOp = '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in' | 'not-in' | 'array-contains' | 'array-contains-any';
export type QueryConstraint =
  | { kind: 'where'; field: string; op: WhereOp; value: unknown }
  | { kind: 'orderBy'; field: string; dir: 'asc' | 'desc' }
  | { kind: 'limit'; n: number };

export const where = (field: string, op: WhereOp, value: unknown): QueryConstraint => ({ kind: 'where', field, op, value });
export const orderBy = (field: string, dir: 'asc' | 'desc' = 'asc'): QueryConstraint => ({ kind: 'orderBy', field, dir });
export const limit = (n: number): QueryConstraint => ({ kind: 'limit', n });

/** Field transform: adds `n` to the stored number. */
export const increment = (n: number) => ({ __inc: n });

export class Timestamp {
  constructor(private readonly iso: string) {}
  static fromDate(d: Date) {
    return new Timestamp(d.toISOString());
  }
  toDate() {
    return new Date(this.iso);
  }
  toJSON() {
    return this.iso;
  }
}

// ── transport: batch everything issued in the same tick ─────────────────────
type Pending = { op: Record<string, unknown>; resolve: (v: any) => void; reject: (e: unknown) => void };
let queue: Pending[] = [];
let scheduled = false;

function toError(e: { code: string; message: string }) {
  if (e.code === 'not-found') return new ApiError(404, 'NOT_FOUND', 'ჩანაწერი ვერ მოიძებნა');
  const err = new Error(e.message) as Error & { code: string };
  err.code = e.code;
  return err;
}

async function flush() {
  scheduled = false;
  const items = queue;
  queue = [];
  // keep each request small (≤ 30 operations, ≤ 2 commits, ≤ ~600 documents),
  // so the Worker stays far below its CPU limit
  const weight = (op: Record<string, unknown>) =>
    op.t === 'get' ? (op.ids as unknown[]).length : op.t === 'query' ? Number(op.limit || 500) : op.t === 'commit' ? (op.writes as unknown[]).length : 1;
  const groups: Pending[][] = [];
  let cur: Pending[] = [];
  let commits = 0;
  let load = 0;
  for (const it of items) {
    const isCommit = it.op.t === 'commit';
    const w = weight(it.op);
    if (cur.length && (cur.length >= 30 || (isCommit && commits >= 2) || load + w > 600)) {
      groups.push(cur);
      cur = [];
      commits = 0;
      load = 0;
    }
    cur.push(it);
    load += w;
    if (isCommit) commits++;
  }
  if (cur.length) groups.push(cur);
  await Promise.all(
    groups.map(async (g) => {
      try {
        const res = await sendWithRetry(g.map((x) => x.op));
        g.forEach((x, i) => {
          const out = res.results[i];
          if (!out || out.e) x.reject(toError(out?.e || { code: 'internal', message: 'No result' }));
          else x.resolve(out.r);
        });
      } catch (err) {
        g.forEach((x) => x.reject(err));
      }
    })
  );
}

type DbResults = { results: Array<{ r?: unknown; e?: { code: string; message: string } }> };

/** A request may be sent again only if doing it twice changes nothing ("+1" counters are the exception). */
function safeToResend(ops: Array<Record<string, unknown>>) {
  return ops.every((op) =>
    op.t !== 'commit' ||
    (op.writes as Array<{ data?: Record<string, unknown> }>).every(
      (w) => !w.data || !Object.values(w.data).some((v) => v && typeof v === 'object' && !Array.isArray(v) && '__inc' in (v as object))
    )
  );
}

/**
 * Sends one batch of operations. A dropped connection or a server hiccup is
 * retried (up to 3 tries) when that is harmless: reads, and writes that put a
 * document in a given state. Transactions are safe too: if the first try had
 * in fact been saved, the retry sees the changed version and the transaction
 * re-reads and recognises its own work.
 */
async function sendWithRetry(ops: Array<Record<string, unknown>>): Promise<DbResults> {
  const resend = safeToResend(ops);
  for (let attempt = 0; ; attempt++) {
    try {
      return await apiCall<DbResults>('/db', { ops });
    } catch (err) {
      const status = Number((err as { status?: number }).status || 0);
      const transient = (err as { code?: string }).code === 'unavailable' || status === 429 || status >= 500;
      if (!resend || !transient || attempt >= 2) throw err;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1) + Math.random() * 300));
    }
  }
}

export function dbOp<T>(op: Record<string, unknown>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    queue.push({ op, resolve, reject });
    if (!scheduled) {
      scheduled = true;
      setTimeout(flush, 0);
    }
  });
}

// ── documents ──────────────────────────────────────────────────────────────
export interface DocRef {
  col: string;
  id: string;
}
export const doc = (_db: unknown, col: string, id: string): DocRef => ({ col, id });

export type RawRow = [string, string, number]; // id, JSON data, version

export class DocSnapshot {
  readonly id: string;
  readonly ref: DocRef;
  constructor(ref: DocRef, private readonly raw: Record<string, any> | null, readonly version = 0) {
    this.id = ref.id;
    this.ref = ref;
  }
  exists() {
    return this.raw !== null;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data(): any {
    return this.raw ? { ...this.raw } : undefined;
  }
  get(field: string) {
    return this.raw?.[field];
  }
}

export async function getRaw(col: string, ids: string[]): Promise<Map<string, { data: Record<string, any>; v: number }>> {
  const rows = ids.length ? await dbOp<RawRow[]>({ t: 'get', col, ids }) : [];
  return new Map(rows.map(([id, data, v]) => [id, { data: JSON.parse(data), v }]));
}

export async function getDoc(ref: DocRef): Promise<DocSnapshot> {
  const hit = (await getRaw(ref.col, [ref.id])).get(ref.id);
  return new DocSnapshot(ref, hit ? hit.data : null, hit?.v ?? 0);
}

// ── writes ─────────────────────────────────────────────────────────────────
type Write = { op: 'set' | 'update' | 'delete'; col: string; id: string; data?: DocumentData; merge?: boolean };
const clean = (data: DocumentData) => JSON.parse(JSON.stringify(data)) as DocumentData; // drops undefined, Timestamp → ISO

export class WriteBatch {
  protected writes: Write[] = [];
  set(ref: DocRef, data: DocumentData, opts?: { merge?: boolean }) {
    this.writes.push({ op: 'set', col: ref.col, id: ref.id, data: clean(data), merge: Boolean(opts?.merge) });
    return this;
  }
  update(ref: DocRef, data: DocumentData) {
    this.writes.push({ op: 'update', col: ref.col, id: ref.id, data: clean(data) });
    return this;
  }
  delete(ref: DocRef) {
    this.writes.push({ op: 'delete', col: ref.col, id: ref.id });
    return this;
  }
  get size() {
    return this.writes.length;
  }
  async commit() {
    if (this.writes.length) await dbOp({ t: 'commit', writes: this.writes });
  }
}
export const writeBatch = (_db?: unknown) => new WriteBatch();

export async function deleteDoc(ref: DocRef) {
  await new WriteBatch().delete(ref).commit();
}

// ── transactions: optimistic, retried on conflict ──────────────────────────
class Transaction extends WriteBatch {
  readonly guards: Array<[string, string, number]> = [];
  async get(ref: DocRef) {
    const snap = await getDoc(ref);
    this.guards.push([ref.col, ref.id, snap.version]);
    return snap;
  }
  pending() {
    return this.writes;
  }
}

export async function runTransaction<T>(_db: unknown, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const tx = new Transaction();
    const result = await fn(tx);
    if (!tx.pending().length) return result;
    try {
      await dbOp({ t: 'commit', writes: tx.pending(), guards: tx.guards });
      return result;
    } catch (err) {
      if ((err as { code?: string })?.code !== 'conflict') throw err;
      await new Promise((r) => setTimeout(r, 15 + Math.random() * 60 * (attempt + 1)));
    }
  }
  throw new ApiError(409, 'CONFLICT', 'ერთდროული ცვლილება — სცადეთ ხელახლა');
}
