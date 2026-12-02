/**
 * EventFlow API on Cloudflare Workers + D1 (free plan).
 *
 * The app logic runs in the browser (it renders QR codes and tickets, which
 * would not fit the free plan's 10 ms CPU per request). This Worker is only:
 *   POST /db     a small document store (get / query / count+sum / atomic commit)
 *   /auth/*      e-mail + password login with session tokens
 *
 * Every collection is a table of JSON documents. Counts and sums used by the
 * dashboards are kept in a `counters` table that is updated in the same atomic
 * batch as the documents, so statistics read a handful of rows instead of
 * scanning thousands of tickets (D1 bills "rows read").
 */

export interface Env {
  DB: D1Database;
}

type Row = Record<string, any>;

const COLLECTIONS = [
  'orgs', 'members', 'meta', 'events', 'zones', 'gates', 'eventStaff', 'categories', 'guestLists', 'guests',
  'passes', 'templates', 'admissions', 'scanAttempts', 'zoneLogs', 'audit', 'artifacts', 'invites',
  'inviteLinks', 'registrations', 'batches', 'deletedMembers',
] as const;

// Secondary indexes: equality fields first, then the sort / range field.
const INDEXES: Record<string, string[][]> = {
  members: [['org_id']],
  events: [['organization_id']],
  eventStaff: [['user_id'], ['event_id'], ['org_id']],
  zones: [['event_id']],
  gates: [['event_id']],
  categories: [['event_id']],
  guestLists: [['event_id']],
  templates: [['event_id']],
  artifacts: [['event_id']],
  batches: [['event_id']],
  guests: [['event_id', 'created_at'], ['guest_list_id'], ['event_id', 'full_name']],
  passes: [['event_id', 'issued_at'], ['qr_hash'], ['ticket_number'], ['batch_id', 'batch_index'], ['guest_id'], ['category_id', 'status'], ['registration_id'], ['guest_list_id']],
  admissions: [['event_id', 'created_at'], ['pass_id']],
  scanAttempts: [['event_id', 'created_at']],
  zoneLogs: [['event_id', 'created_at'], ['zone_id']],
  audit: [['event_id', 'created_at'], ['target_id']],
  registrations: [['event_id', 'created_at']],
};

// Pre-aggregated counts/sums. A count query is answered from here when all its
// filters are equalities on a subset of `fields` that includes fields[0].
interface CounterSet { id: string; fields: string[]; sums: string[] }
const COUNTERS: Record<string, CounterSet[]> = {
  passes: [
    { id: 'p_ev', fields: ['event_id', 'status', 'used'], sums: ['allowed_admissions', 'used_admissions'] },
    { id: 'p_cat', fields: ['category_id', 'event_id', 'status', 'used'], sums: ['allowed_admissions', 'used_admissions'] },
    { id: 'p_batch', fields: ['batch_id', 'event_id', 'status'], sums: [] },
    { id: 'p_list', fields: ['guest_list_id', 'used'], sums: [] },
  ],
  admissions: [{ id: 'a_ev', fields: ['event_id', 'status', 'method', 'gate_id', 'hour_key'], sums: ['people_count'] }],
  scanAttempts: [{ id: 's_ev', fields: ['event_id', 'result_code'], sums: [] }],
  zoneLogs: [{ id: 'z_zone', fields: ['zone_id', 'result', 'direction'], sums: [] }],
  guests: [
    { id: 'g_ev', fields: ['event_id', 'is_vip'], sums: [] },
    { id: 'g_list', fields: ['guest_list_id'], sums: [] },
  ],
  registrations: [{ id: 'r_ev', fields: ['event_id', 'status'], sums: [] }],
};

class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

const FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;
function jx(field: string): string {
  if (!FIELD.test(field)) throw new HttpError(400, 'bad-request', `bad field ${field}`);
  return `json_extract(data, '$.${field}')`;
}
function table(col: string): string {
  if (!(COLLECTIONS as readonly string[]).includes(col)) throw new HttpError(400, 'bad-request', `unknown collection ${col}`);
  return `"${col}"`;
}
/** SQLite has no booleans: JSON true/false come back as 1/0. */
const norm = (v: unknown) => (v === true ? 1 : v === false ? 0 : v === undefined ? null : v);
const bindable = (v: unknown) => {
  const n = norm(v);
  return n !== null && typeof n === 'object' ? JSON.stringify(n) : n;
};

// ── schema (created on first use, idempotent) ─────────────────────────────
let ready: Promise<unknown> | null = null;
function ensureSchema(env: Env) {
  if (!ready) {
    const stmts: string[] = [];
    for (const col of COLLECTIONS) {
      stmts.push(`CREATE TABLE IF NOT EXISTS "${col}" (id TEXT PRIMARY KEY NOT NULL, data TEXT NOT NULL, v INTEGER NOT NULL) WITHOUT ROWID`);
      for (const fields of INDEXES[col] || []) {
        stmts.push(`CREATE INDEX IF NOT EXISTS "ix_${col}_${fields.join('_')}" ON "${col}" (${fields.map(jx).join(', ')})`);
      }
    }
    stmts.push(
      `CREATE TABLE IF NOT EXISTS counters (col TEXT NOT NULL, ds TEXT NOT NULL, k0 TEXT NOT NULL, key TEXT NOT NULL, n REAL NOT NULL DEFAULT 0, a REAL NOT NULL DEFAULT 0, b REAL NOT NULL DEFAULT 0, PRIMARY KEY (col, ds, key)) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS ix_counters_k0 ON counters (col, ds, k0)`,
      `CREATE TABLE IF NOT EXISTS tx_guard (ok INTEGER CHECK (ok = 1))`,
      `CREATE TABLE IF NOT EXISTS auth_users (id TEXT PRIMARY KEY NOT NULL, email TEXT NOT NULL UNIQUE, hash TEXT NOT NULL, salt TEXT NOT NULL, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS auth_sessions (token TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`
    );
    // A fresh Worker instance only checks one row; the full layout runs once per schema version.
    const version = `v${stmts.length}-${COLLECTIONS.length}`;
    ready = (async () => {
      const row = await env.DB.prepare(`SELECT v FROM schema_info WHERE id = 1`).first<{ v: string }>().catch(() => null);
      if (row?.v === version) return;
      await env.DB.batch([
        ...stmts.map((s) => env.DB.prepare(s)),
        env.DB.prepare(`CREATE TABLE IF NOT EXISTS schema_info (id INTEGER PRIMARY KEY, v TEXT NOT NULL)`),
        env.DB.prepare(`INSERT INTO schema_info (id, v) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET v = excluded.v`).bind(version),
      ]);
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

// ── queries ───────────────────────────────────────────────────────────────
type Where = [string, string, unknown];
interface QueryOp { col: string; where?: Where[]; order?: Array<[string, 'asc' | 'desc']>; limit?: number; after?: string }

function whereSql(where: Where[] = []): { sql: string; args: unknown[] } {
  const parts: string[] = [];
  const args: unknown[] = [];
  for (const [f, op, v] of where) {
    const x = jx(f);
    switch (op) {
      case '==':
        if (v === null || v === undefined) parts.push(`${x} IS NULL`);
        else { parts.push(`${x} = ?`); args.push(bindable(v)); }
        break;
      case '!=':
        if (v === null || v === undefined) parts.push(`${x} IS NOT NULL`);
        else { parts.push(`(${x} IS NOT NULL AND ${x} != ?)`); args.push(bindable(v)); }
        break;
      case '<': case '<=': case '>': case '>=':
        parts.push(`${x} ${op} ?`); args.push(bindable(v));
        break;
      case 'in':
        parts.push(`${x} IN (SELECT value FROM json_each(?))`); args.push(JSON.stringify((v as unknown[]).map(norm)));
        break;
      case 'not-in':
        parts.push(`${x} NOT IN (SELECT value FROM json_each(?))`); args.push(JSON.stringify((v as unknown[]).map(norm)));
        break;
      case 'array-contains':
        parts.push(`EXISTS (SELECT 1 FROM json_each(data, '$.${f}') WHERE value = ?)`); args.push(bindable(v));
        break;
      case 'array-contains-any':
        parts.push(`EXISTS (SELECT 1 FROM json_each(data, '$.${f}') WHERE value IN (SELECT value FROM json_each(?)))`); args.push(JSON.stringify((v as unknown[]).map(norm)));
        break;
      default:
        throw new HttpError(400, 'bad-request', `bad operator ${op}`);
    }
  }
  return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', args };
}

function queryStmt(env: Env, q: QueryOp) {
  const where: Where[] = [...(q.where || [])];
  const w = whereSql(where);
  let sql = `SELECT id, data, v FROM ${table(q.col)} ${w.sql}`;
  const args = [...w.args];
  if (q.after !== undefined) {
    sql += `${w.sql ? ' AND' : ' WHERE'} id > ?`;
    args.push(q.after);
  }
  const order = (q.order || []).map(([f, dir]) => `${jx(f)} ${dir === 'desc' ? 'DESC' : 'ASC'}`);
  sql += ` ORDER BY ${[...order, 'id'].join(', ')}`;
  sql += ` LIMIT ${Math.max(1, Math.min(5000, Math.floor(Number(q.limit) || 1000)))}`;
  return env.DB.prepare(sql).bind(...args);
}

const getStmt = (env: Env, col: string, ids: string[]) =>
  env.DB.prepare(`SELECT id, data, v FROM ${table(col)} WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids));

interface AggOp { col: string; where?: Where[]; sums?: string[] }

function counterPlan(a: AggOp): { set: CounterSet; k0: string } | null {
  const sets = COUNTERS[a.col];
  if (!sets) return null;
  const where = a.where || [];
  if (!where.every(([, op]) => op === '==')) return null;
  const fields = where.map(([f]) => f);
  for (const set of sets) {
    if (!fields.includes(set.fields[0])) continue;
    if (!fields.every((f) => set.fields.includes(f))) continue;
    if (!(a.sums || []).every((s) => set.sums.includes(s))) continue;
    const v0 = where.find(([f]) => f === set.fields[0])![2];
    return { set, k0: JSON.stringify(norm(v0)) };
  }
  return null;
}

function aggStmt(env: Env, a: AggOp) {
  const plan = counterPlan(a);
  if (plan) {
    return env.DB.prepare(`SELECT key, n, a, b FROM counters WHERE col = ? AND ds = ? AND k0 = ?`).bind(a.col, plan.set.id, plan.k0);
  }
  const w = whereSql(a.where);
  const sums = (a.sums || []).map((s) => `TOTAL(${jx(s)})`);
  return env.DB.prepare(`SELECT COUNT(*) AS n${sums.map((s, i) => `, ${s} AS s${i}`).join('')} FROM ${table(a.col)} ${w.sql}`).bind(...w.args);
}

function aggResult(a: AggOp, rows: Row[]): { count: number; sums: Record<string, number> } {
  const plan = counterPlan(a);
  const sums: Record<string, number> = {};
  if (!plan) {
    const r = rows[0] || {};
    (a.sums || []).forEach((s, i) => (sums[s] = Number(r[`s${i}`] || 0)));
    return { count: Number(r.n || 0), sums };
  }
  const where = a.where || [];
  let count = 0;
  const totals = [0, 0];
  for (const r of rows) {
    const key = JSON.parse(String(r.key)) as unknown[];
    const match = where.every(([f, , v]) => JSON.stringify(key[plan.set.fields.indexOf(f)]) === JSON.stringify(norm(v)));
    if (!match) continue;
    count += Number(r.n);
    totals[0] += Number(r.a);
    totals[1] += Number(r.b);
  }
  (a.sums || []).forEach((s) => (sums[s] = totals[plan.set.sums.indexOf(s)]));
  return { count: Math.round(count), sums };
}

// ── commits ───────────────────────────────────────────────────────────────
interface Write { op: 'set' | 'update' | 'delete'; col: string; id: string; data?: Row; merge?: boolean }
interface CommitOp { writes: Write[]; guards?: Array<[string, string, number]> }

/** Field transforms sent by the client: { __inc: n } adds to the current value. */
function resolve(data: Row, base: Row | null): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && '__inc' in v) out[k] = Number(base?.[k] || 0) + Number((v as Row).__inc);
    else out[k] = v;
  }
  return out;
}
const needsBase = (w: Write) =>
  w.op === 'update' || (w.op === 'set' && w.merge) || Boolean(COUNTERS[w.col]) ||
  Object.values(w.data || {}).some((v) => v && typeof v === 'object' && !Array.isArray(v) && '__inc' in v);

function contributions(col: string, doc: Row | null, sign: number, out: Map<string, [string, string, string, string, number, number, number]>) {
  if (!doc) return;
  for (const set of COUNTERS[col] || []) {
    const keyVals = set.fields.map((f) => norm(doc[f]));
    if (keyVals[0] === null) continue; // e.g. a pass without a batch
    const key = JSON.stringify(keyVals);
    const id = `${set.id}|${key}`;
    const cur = out.get(id) || [col, set.id, JSON.stringify(keyVals[0]), key, 0, 0, 0];
    cur[4] += sign;
    cur[5] += sign * Number(doc[set.sums[0]] || 0);
    cur[6] += sign * Number(doc[set.sums[1]] || 0);
    out.set(id, cur);
  }
}

const GUARD_FAILED = /CHECK constraint failed/i;

async function commit(env: Env, c: CommitOp): Promise<{ ok: true } | { conflict: true }> {
  const writes = c.writes || [];
  // 1. current versions of everything this commit depends on, in one round trip
  const baseIds = new Map<string, Set<string>>();
  for (const w of writes) {
    table(w.col);
    if (!needsBase(w)) continue;
    if (!baseIds.has(w.col)) baseIds.set(w.col, new Set());
    baseIds.get(w.col)!.add(w.id);
  }
  const base = new Map<string, { data: Row; v: number } | null>(); // `${col}/${id}`
  const cols = [...baseIds.keys()];
  if (cols.length) {
    const res = await env.DB.batch(cols.map((col) => getStmt(env, col, [...baseIds.get(col)!])));
    cols.forEach((col, i) => {
      baseIds.get(col)!.forEach((id) => base.set(`${col}/${id}`, null));
      for (const r of res[i].results as Row[]) base.set(`${col}/${r.id}`, { data: JSON.parse(String(r.data)), v: Number(r.v) });
    });
  }

  // 2. apply the writes in order, in memory
  const state = new Map<string, Row | null>();
  const touched = new Map<string, Write>();
  for (const w of writes) {
    const k = `${w.col}/${w.id}`;
    const prev = state.has(k) ? state.get(k)! : base.get(k)?.data ?? null;
    if (w.op === 'delete') state.set(k, null);
    else if (w.op === 'update') {
      if (!prev) throw new HttpError(404, 'not-found', `No document to update: ${k}`);
      state.set(k, { ...prev, ...resolve(w.data || {}, prev) });
    } else if (w.merge) state.set(k, { ...(prev || {}), ...resolve(w.data || {}, prev) });
    else state.set(k, resolve(w.data || {}, prev));
    touched.set(k, w);
  }

  // 3. counter deltas: final state minus the state before this commit
  const deltas = new Map<string, [string, string, string, string, number, number, number]>();
  for (const [k, w] of touched) {
    if (!COUNTERS[w.col]) continue;
    contributions(w.col, base.get(k)?.data ?? null, -1, deltas);
    contributions(w.col, state.get(k) ?? null, +1, deltas);
  }

  // 4. one atomic batch: guards, upserts, deletes, counters
  const guards = new Map<string, Array<[string, number]>>();
  const addGuard = (col: string, id: string, v: number) => {
    if (!guards.has(col)) guards.set(col, []);
    guards.get(col)!.push([id, v]);
  };
  for (const [col, ids] of baseIds) ids.forEach((id) => addGuard(col, id, base.get(`${col}/${id}`)?.v ?? 0));
  for (const [col, id, v] of c.guards || []) addGuard(col, id, Number(v) || 0);

  const stmts: D1PreparedStatement[] = [];
  for (const [col, list] of guards) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO tx_guard (ok) SELECT 0 FROM json_each(?) j WHERE COALESCE((SELECT v FROM ${table(col)} WHERE id = json_extract(j.value, '$[0]')), 0) != json_extract(j.value, '$[1]')`
      ).bind(JSON.stringify(list))
    );
  }
  const upserts = new Map<string, Array<[string, string]>>();
  const deletes = new Map<string, string[]>();
  for (const [k, w] of touched) {
    const doc = state.get(k);
    if (doc) {
      if (!upserts.has(w.col)) upserts.set(w.col, []);
      const { id: _drop, ...clean } = doc;
      upserts.get(w.col)!.push([w.id, JSON.stringify(clean)]);
    } else {
      if (!deletes.has(w.col)) deletes.set(w.col, []);
      deletes.get(w.col)!.push(w.id);
    }
  }
  for (const [col, rows] of upserts) {
    // keep each bound JSON parameter well under D1's 2 MB value limit
    let part: Array<[string, string]> = [];
    let size = 0;
    const flush = () => {
      if (!part.length) return;
      stmts.push(
        env.DB.prepare(
          `INSERT INTO ${table(col)} (id, data, v) SELECT json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), 1 FROM json_each(?) j WHERE true ON CONFLICT (id) DO UPDATE SET data = excluded.data, v = ${table(col)}.v + 1`
        ).bind(JSON.stringify(part))
      );
      part = [];
      size = 0;
    };
    for (const r of rows) {
      if (size + r[1].length > 900_000) flush();
      part.push(r);
      size += r[1].length + r[0].length;
    }
    flush();
  }
  for (const [col, ids] of deletes) {
    stmts.push(env.DB.prepare(`DELETE FROM ${table(col)} WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)));
  }
  const counterRows = [...deltas.values()].filter((r) => r[4] !== 0 || r[5] !== 0 || r[6] !== 0);
  if (counterRows.length) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO counters (col, ds, k0, key, n, a, b) SELECT json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]'), json_extract(j.value, '$[4]'), json_extract(j.value, '$[5]'), json_extract(j.value, '$[6]') FROM json_each(?) j WHERE true ON CONFLICT (col, ds, key) DO UPDATE SET n = n + excluded.n, a = a + excluded.a, b = b + excluded.b`
      ).bind(JSON.stringify(counterRows))
    );
  }
  if (!stmts.length) return { ok: true };
  try {
    await env.DB.batch(stmts);
    return { ok: true };
  } catch (err) {
    if (GUARD_FAILED.test(String((err as Error)?.message || err))) return { conflict: true };
    throw err;
  }
}

// ── /db: many operations per request (reads share one D1 batch) ───────────
interface DbOp { t: 'get' | 'query' | 'agg' | 'commit'; [k: string]: any }

async function runOps(env: Env, ops: DbOp[]) {
  if (!Array.isArray(ops) || ops.length > 40) throw new HttpError(400, 'bad-request', 'ops');
  const out: unknown[] = new Array(ops.length);
  const reads: Array<{ i: number; stmt: D1PreparedStatement }> = [];
  ops.forEach((op, i) => {
    try {
      if (op.t === 'get') reads.push({ i, stmt: getStmt(env, op.col, (op.ids || []).map(String)) });
      else if (op.t === 'query') reads.push({ i, stmt: queryStmt(env, op as unknown as QueryOp) });
      else if (op.t === 'agg') reads.push({ i, stmt: aggStmt(env, op as unknown as AggOp) });
      else if (op.t !== 'commit') throw new HttpError(400, 'bad-request', 'op');
    } catch (err) {
      out[i] = errorBody(err);
    }
  });
  if (reads.length) {
    const res = await env.DB.batch(reads.map((r) => r.stmt));
    reads.forEach(({ i }, k) => {
      const rows = res[k].results as Row[];
      const op = ops[i];
      out[i] = op.t === 'agg' ? { r: aggResult(op as unknown as AggOp, rows) } : { r: rows.map((x) => [x.id, x.data, x.v]) };
    });
  }
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].t !== 'commit') continue;
    try {
      // a conflict caused only by a concurrent write between our read and write: just redo it
      let res = await commit(env, ops[i] as unknown as CommitOp);
      for (let n = 0; 'conflict' in res && !(ops[i].guards || []).length && n < 3; n++) res = await commit(env, ops[i] as unknown as CommitOp);
      out[i] = 'conflict' in res ? { e: { code: 'conflict', message: 'Concurrent change' } } : { r: true };
    } catch (err) {
      out[i] = errorBody(err);
    }
  }
  return out;
}

function errorBody(err: unknown) {
  if (err instanceof HttpError) return { e: { code: err.code, message: err.message } };
  console.error(err);
  return { e: { code: 'internal', message: String((err as Error)?.message || err) } };
}

// ── auth ──────────────────────────────────────────────────────────────────
const enc = new TextEncoder();
const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf instanceof Uint8Array ? buf : new Uint8Array(buf))));
function randomToken(bytes = 24) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return b64(a).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function hashPassword(password: string, salt: string) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 20_000 }, key, 256);
  return b64(bits);
}
function sameString(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const SESSION_DAYS = 30;

async function sessionUser(env: Env, req: Request): Promise<{ id: string; email: string } | null> {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.email FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?`
  ).bind(token, Date.now()).first<{ id: string; email: string }>();
  return row || null;
}
async function requireSession(env: Env, req: Request) {
  const u = await sessionUser(env, req);
  if (!u) throw new HttpError(401, 'unauthenticated', 'Not signed in');
  return u;
}
async function newSession(env: Env, userId: string) {
  const token = randomToken();
  await env.DB.prepare(`INSERT INTO auth_sessions (token, user_id, expires_at) VALUES (?, ?, ?)`).bind(token, userId, Date.now() + SESSION_DAYS * 86_400_000).run();
  return token;
}
function checkPassword(pw: unknown) {
  if (typeof pw !== 'string' || pw.length < 8) throw new HttpError(400, 'weak-password', 'Password must be at least 8 characters');
  return pw;
}
const cleanEmail = (e: unknown) => String(e || '').trim().toLowerCase();

async function auth(env: Env, req: Request, path: string, body: Row) {
  switch (path) {
    case '/auth/signup': {
      const email = cleanEmail(body.email);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'invalid-email', 'Invalid e-mail');
      const password = checkPassword(body.password);
      if (body.mode === 'setup') {
        const any = await env.DB.prepare(`SELECT 1 FROM auth_users LIMIT 1`).first();
        if (any) throw new HttpError(403, 'already-setup', 'Already set up');
      } else {
        await requireSession(env, req);
      }
      const exists = await env.DB.prepare(`SELECT 1 FROM auth_users WHERE email = ?`).bind(email).first();
      if (exists) throw new HttpError(409, 'email-already-in-use', 'E-mail already in use');
      const id = `usr_${randomToken(12)}`;
      const salt = randomToken(16);
      await env.DB.prepare(`INSERT INTO auth_users (id, email, hash, salt, created_at) VALUES (?, ?, ?, ?, ?)`)
        .bind(id, email, await hashPassword(password, salt), salt, new Date().toISOString()).run();
      return body.mode === 'setup' ? { uid: id, email, token: await newSession(env, id) } : { uid: id, email };
    }
    case '/auth/login': {
      const email = cleanEmail(body.email);
      const u = await env.DB.prepare(`SELECT id, email, hash, salt FROM auth_users WHERE email = ?`).bind(email).first<Row>();
      const ok = u && sameString(await hashPassword(String(body.password || ''), String(u.salt)), String(u.hash));
      if (!ok) throw new HttpError(401, 'invalid-credential', 'Wrong e-mail or password');
      return { uid: u!.id, email: u!.email, token: await newSession(env, String(u!.id)) };
    }
    case '/auth/logout': {
      const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      if (token) await env.DB.prepare(`DELETE FROM auth_sessions WHERE token = ? OR expires_at < ?`).bind(token, Date.now()).run();
      return { ok: true };
    }
    case '/auth/me': {
      const u = await requireSession(env, req);
      return { uid: u.id, email: u.email };
    }
    case '/auth/password': {
      const u = await requireSession(env, req);
      const salt = randomToken(16);
      await env.DB.prepare(`UPDATE auth_users SET hash = ?, salt = ? WHERE id = ?`).bind(await hashPassword(checkPassword(body.newPassword), salt), salt, u.id).run();
      return { ok: true };
    }
    case '/auth/admin-password': {
      // an organiser sets a staff member's password (permissions are checked by the app)
      await requireSession(env, req);
      const salt = randomToken(16);
      const res = await env.DB.prepare(`UPDATE auth_users SET hash = ?, salt = ? WHERE id = ?`).bind(await hashPassword(checkPassword(body.newPassword), salt), salt, String(body.uid)).run();
      if (!res.meta.changes) throw new HttpError(404, 'user-not-found', 'No such login');
      await env.DB.prepare(`DELETE FROM auth_sessions WHERE user_id = ?`).bind(String(body.uid)).run();
      return { ok: true };
    }
    default:
      throw new HttpError(404, 'not-found', 'No such route');
  }
}

// ── HTTP ──────────────────────────────────────────────────────────────────
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...CORS } });

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const path = new URL(req.url).pathname.replace(/\/+$/, '');
    try {
      if (path === '' || path === '/health') return json({ ok: true, service: 'eventflow-api' });
      await ensureSchema(env);
      const body = req.method === 'POST' ? ((await req.json().catch(() => ({}))) as Row) : {};
      if (path === '/db' && req.method === 'POST') return json({ results: await runOps(env, body.ops) });
      if (path.startsWith('/auth/')) return json(await auth(env, req, path, body));
      throw new HttpError(404, 'not-found', 'No such route');
    } catch (err) {
      if (err instanceof HttpError) return json({ error: { code: err.code, message: err.message } }, err.status);
      console.error(err);
      return json({ error: { code: 'internal', message: String((err as Error)?.message || err) } }, 500);
    }
  },
};
