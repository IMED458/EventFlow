var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// worker/index.ts
var COLLECTIONS = [
  "orgs",
  "members",
  "meta",
  "events",
  "zones",
  "gates",
  "eventStaff",
  "categories",
  "guestLists",
  "guests",
  "passes",
  "templates",
  "admissions",
  "scanAttempts",
  "zoneLogs",
  "audit",
  "artifacts",
  "invites",
  "inviteLinks",
  "registrations",
  "batches",
  "deletedMembers"
];
var INDEXES = {
  members: [["org_id"]],
  events: [["organization_id"]],
  eventStaff: [["user_id"], ["event_id"], ["org_id"]],
  zones: [["event_id"]],
  gates: [["event_id"]],
  categories: [["event_id"]],
  guestLists: [["event_id"]],
  templates: [["event_id"]],
  artifacts: [["event_id"]],
  batches: [["event_id"]],
  guests: [["event_id", "created_at"], ["guest_list_id"], ["event_id", "full_name"]],
  passes: [["event_id", "issued_at"], ["qr_hash"], ["ticket_number"], ["batch_id", "batch_index"], ["guest_id"], ["category_id", "status"], ["registration_id"], ["guest_list_id"]],
  admissions: [["event_id", "created_at"], ["pass_id"]],
  scanAttempts: [["event_id", "created_at"]],
  zoneLogs: [["event_id", "created_at"], ["zone_id"]],
  audit: [["event_id", "created_at"], ["target_id"]],
  registrations: [["event_id", "created_at"]]
};
var COUNTERS = {
  passes: [
    { id: "p_ev", fields: ["event_id", "status", "used"], sums: ["allowed_admissions", "used_admissions"] },
    { id: "p_cat", fields: ["category_id", "event_id", "status", "used"], sums: ["allowed_admissions", "used_admissions"] },
    { id: "p_batch", fields: ["batch_id", "event_id", "status"], sums: [] },
    { id: "p_list", fields: ["guest_list_id", "used"], sums: [] }
  ],
  admissions: [{ id: "a_ev", fields: ["event_id", "status", "method", "gate_id", "hour_key"], sums: ["people_count"] }],
  scanAttempts: [{ id: "s_ev", fields: ["event_id", "result_code"], sums: [] }],
  zoneLogs: [{ id: "z_zone", fields: ["zone_id", "result", "direction"], sums: [] }],
  guests: [
    { id: "g_ev", fields: ["event_id", "is_vip"], sums: [] },
    { id: "g_list", fields: ["guest_list_id"], sums: [] }
  ],
  registrations: [{ id: "r_ev", fields: ["event_id", "status"], sums: [] }]
};
var HttpError = class extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
  status;
  code;
  static {
    __name(this, "HttpError");
  }
};
var FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;
function jx(field) {
  if (!FIELD.test(field)) throw new HttpError(400, "bad-request", `bad field ${field}`);
  return `json_extract(data, '$.${field}')`;
}
__name(jx, "jx");
function table(col) {
  if (!COLLECTIONS.includes(col)) throw new HttpError(400, "bad-request", `unknown collection ${col}`);
  return `"${col}"`;
}
__name(table, "table");
var norm = /* @__PURE__ */ __name((v) => v === true ? 1 : v === false ? 0 : v === void 0 ? null : v, "norm");
var bindable = /* @__PURE__ */ __name((v) => {
  const n = norm(v);
  return n !== null && typeof n === "object" ? JSON.stringify(n) : n;
}, "bindable");
var ready = null;
function ensureSchema(env) {
  if (!ready) {
    const stmts = [];
    for (const col of COLLECTIONS) {
      stmts.push(`CREATE TABLE IF NOT EXISTS "${col}" (id TEXT PRIMARY KEY NOT NULL, data TEXT NOT NULL, v INTEGER NOT NULL) WITHOUT ROWID`);
      for (const fields of INDEXES[col] || []) {
        stmts.push(`CREATE INDEX IF NOT EXISTS "ix_${col}_${fields.join("_")}" ON "${col}" (${fields.map(jx).join(", ")})`);
      }
    }
    stmts.push(
      `CREATE TABLE IF NOT EXISTS counters (col TEXT NOT NULL, ds TEXT NOT NULL, k0 TEXT NOT NULL, key TEXT NOT NULL, n REAL NOT NULL DEFAULT 0, a REAL NOT NULL DEFAULT 0, b REAL NOT NULL DEFAULT 0, PRIMARY KEY (col, ds, key)) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS ix_counters_k0 ON counters (col, ds, k0)`,
      `CREATE TABLE IF NOT EXISTS tx_guard (ok INTEGER CHECK (ok = 1))`,
      `CREATE TABLE IF NOT EXISTS auth_users (id TEXT PRIMARY KEY NOT NULL, email TEXT NOT NULL UNIQUE, hash TEXT NOT NULL, salt TEXT NOT NULL, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS auth_sessions (token TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`
    );
    const version = `v${stmts.length}-${COLLECTIONS.length}`;
    ready = (async () => {
      const row = await env.DB.prepare(`SELECT v FROM schema_info WHERE id = 1`).first().catch(() => null);
      if (row?.v === version) return;
      await env.DB.batch([
        ...stmts.map((s) => env.DB.prepare(s)),
        env.DB.prepare(`CREATE TABLE IF NOT EXISTS schema_info (id INTEGER PRIMARY KEY, v TEXT NOT NULL)`),
        env.DB.prepare(`INSERT INTO schema_info (id, v) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET v = excluded.v`).bind(version)
      ]);
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}
__name(ensureSchema, "ensureSchema");
function whereSql(where = []) {
  const parts = [];
  const args = [];
  for (const [f, op, v] of where) {
    const x = jx(f);
    switch (op) {
      case "==":
        if (v === null || v === void 0) parts.push(`${x} IS NULL`);
        else {
          parts.push(`${x} = ?`);
          args.push(bindable(v));
        }
        break;
      case "!=":
        if (v === null || v === void 0) parts.push(`${x} IS NOT NULL`);
        else {
          parts.push(`(${x} IS NOT NULL AND ${x} != ?)`);
          args.push(bindable(v));
        }
        break;
      case "<":
      case "<=":
      case ">":
      case ">=":
        parts.push(`${x} ${op} ?`);
        args.push(bindable(v));
        break;
      case "in":
        parts.push(`${x} IN (SELECT value FROM json_each(?))`);
        args.push(JSON.stringify(v.map(norm)));
        break;
      case "not-in":
        parts.push(`${x} NOT IN (SELECT value FROM json_each(?))`);
        args.push(JSON.stringify(v.map(norm)));
        break;
      case "array-contains":
        parts.push(`EXISTS (SELECT 1 FROM json_each(data, '$.${f}') WHERE value = ?)`);
        args.push(bindable(v));
        break;
      case "array-contains-any":
        parts.push(`EXISTS (SELECT 1 FROM json_each(data, '$.${f}') WHERE value IN (SELECT value FROM json_each(?)))`);
        args.push(JSON.stringify(v.map(norm)));
        break;
      default:
        throw new HttpError(400, "bad-request", `bad operator ${op}`);
    }
  }
  return { sql: parts.length ? `WHERE ${parts.join(" AND ")}` : "", args };
}
__name(whereSql, "whereSql");
function queryStmt(env, q) {
  const where = [...q.where || []];
  const w = whereSql(where);
  let sql = `SELECT id, data, v FROM ${table(q.col)} ${w.sql}`;
  const args = [...w.args];
  if (q.after !== void 0) {
    sql += `${w.sql ? " AND" : " WHERE"} id > ?`;
    args.push(q.after);
  }
  const order = (q.order || []).map(([f, dir]) => `${jx(f)} ${dir === "desc" ? "DESC" : "ASC"}`);
  sql += ` ORDER BY ${[...order, "id"].join(", ")}`;
  sql += ` LIMIT ${Math.max(1, Math.min(5e3, Math.floor(Number(q.limit) || 1e3)))}`;
  return env.DB.prepare(sql).bind(...args);
}
__name(queryStmt, "queryStmt");
var getStmt = /* @__PURE__ */ __name((env, col, ids) => env.DB.prepare(`SELECT id, data, v FROM ${table(col)} WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)), "getStmt");
function counterPlan(a) {
  const sets = COUNTERS[a.col];
  if (!sets) return null;
  const where = a.where || [];
  if (!where.every(([, op]) => op === "==")) return null;
  const fields = where.map(([f]) => f);
  for (const set of sets) {
    if (!fields.includes(set.fields[0])) continue;
    if (!fields.every((f) => set.fields.includes(f))) continue;
    if (!(a.sums || []).every((s) => set.sums.includes(s))) continue;
    const v0 = where.find(([f]) => f === set.fields[0])[2];
    return { set, k0: JSON.stringify(norm(v0)) };
  }
  return null;
}
__name(counterPlan, "counterPlan");
function aggStmt(env, a) {
  const plan = counterPlan(a);
  if (plan) {
    return env.DB.prepare(`SELECT key, n, a, b FROM counters WHERE col = ? AND ds = ? AND k0 = ?`).bind(a.col, plan.set.id, plan.k0);
  }
  const w = whereSql(a.where);
  const sums = (a.sums || []).map((s) => `TOTAL(${jx(s)})`);
  return env.DB.prepare(`SELECT COUNT(*) AS n${sums.map((s, i) => `, ${s} AS s${i}`).join("")} FROM ${table(a.col)} ${w.sql}`).bind(...w.args);
}
__name(aggStmt, "aggStmt");
function aggResult(a, rows) {
  const plan = counterPlan(a);
  const sums = {};
  if (!plan) {
    const r = rows[0] || {};
    (a.sums || []).forEach((s, i) => sums[s] = Number(r[`s${i}`] || 0));
    return { count: Number(r.n || 0), sums };
  }
  const where = a.where || [];
  let count = 0;
  const totals = [0, 0];
  for (const r of rows) {
    const key = JSON.parse(String(r.key));
    const match = where.every(([f, , v]) => JSON.stringify(key[plan.set.fields.indexOf(f)]) === JSON.stringify(norm(v)));
    if (!match) continue;
    count += Number(r.n);
    totals[0] += Number(r.a);
    totals[1] += Number(r.b);
  }
  (a.sums || []).forEach((s) => sums[s] = totals[plan.set.sums.indexOf(s)]);
  return { count: Math.round(count), sums };
}
__name(aggResult, "aggResult");
function resolve(data, base) {
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === "object" && !Array.isArray(v) && "__inc" in v) out[k] = Number(base?.[k] || 0) + Number(v.__inc);
    else out[k] = v;
  }
  return out;
}
__name(resolve, "resolve");
var needsBase = /* @__PURE__ */ __name((w) => w.op === "update" || w.op === "set" && w.merge || Boolean(COUNTERS[w.col]) || Object.values(w.data || {}).some((v) => v && typeof v === "object" && !Array.isArray(v) && "__inc" in v), "needsBase");
function contributions(col, doc, sign, out) {
  if (!doc) return;
  for (const set of COUNTERS[col] || []) {
    const keyVals = set.fields.map((f) => norm(doc[f]));
    if (keyVals[0] === null) continue;
    const key = JSON.stringify(keyVals);
    const id = `${set.id}|${key}`;
    const cur = out.get(id) || [col, set.id, JSON.stringify(keyVals[0]), key, 0, 0, 0];
    cur[4] += sign;
    cur[5] += sign * Number(doc[set.sums[0]] || 0);
    cur[6] += sign * Number(doc[set.sums[1]] || 0);
    out.set(id, cur);
  }
}
__name(contributions, "contributions");
var GUARD_FAILED = /CHECK constraint failed/i;
async function commit(env, c) {
  const writes = c.writes || [];
  const baseIds = /* @__PURE__ */ new Map();
  for (const w of writes) {
    table(w.col);
    if (!needsBase(w)) continue;
    if (!baseIds.has(w.col)) baseIds.set(w.col, /* @__PURE__ */ new Set());
    baseIds.get(w.col).add(w.id);
  }
  const base = /* @__PURE__ */ new Map();
  const cols = [...baseIds.keys()];
  if (cols.length) {
    const res = await env.DB.batch(cols.map((col) => getStmt(env, col, [...baseIds.get(col)])));
    cols.forEach((col, i) => {
      baseIds.get(col).forEach((id) => base.set(`${col}/${id}`, null));
      for (const r of res[i].results) base.set(`${col}/${r.id}`, { data: JSON.parse(String(r.data)), v: Number(r.v) });
    });
  }
  const state = /* @__PURE__ */ new Map();
  const touched = /* @__PURE__ */ new Map();
  for (const w of writes) {
    const k = `${w.col}/${w.id}`;
    const prev = state.has(k) ? state.get(k) : base.get(k)?.data ?? null;
    if (w.op === "delete") state.set(k, null);
    else if (w.op === "update") {
      if (!prev) throw new HttpError(404, "not-found", `No document to update: ${k}`);
      state.set(k, { ...prev, ...resolve(w.data || {}, prev) });
    } else if (w.merge) state.set(k, { ...prev || {}, ...resolve(w.data || {}, prev) });
    else state.set(k, resolve(w.data || {}, prev));
    touched.set(k, w);
  }
  const deltas = /* @__PURE__ */ new Map();
  for (const [k, w] of touched) {
    if (!COUNTERS[w.col]) continue;
    contributions(w.col, base.get(k)?.data ?? null, -1, deltas);
    contributions(w.col, state.get(k) ?? null, 1, deltas);
  }
  const guards = /* @__PURE__ */ new Map();
  const addGuard = /* @__PURE__ */ __name((col, id, v) => {
    if (!guards.has(col)) guards.set(col, []);
    guards.get(col).push([id, v]);
  }, "addGuard");
  for (const [col, ids] of baseIds) ids.forEach((id) => addGuard(col, id, base.get(`${col}/${id}`)?.v ?? 0));
  for (const [col, id, v] of c.guards || []) addGuard(col, id, Number(v) || 0);
  const stmts = [];
  for (const [col, list] of guards) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO tx_guard (ok) SELECT 0 FROM json_each(?) j WHERE COALESCE((SELECT v FROM ${table(col)} WHERE id = json_extract(j.value, '$[0]')), 0) != json_extract(j.value, '$[1]')`
      ).bind(JSON.stringify(list))
    );
  }
  const upserts = /* @__PURE__ */ new Map();
  const deletes = /* @__PURE__ */ new Map();
  for (const [k, w] of touched) {
    const doc = state.get(k);
    if (doc) {
      if (!upserts.has(w.col)) upserts.set(w.col, []);
      const { id: _drop, ...clean } = doc;
      upserts.get(w.col).push([w.id, JSON.stringify(clean)]);
    } else {
      if (!deletes.has(w.col)) deletes.set(w.col, []);
      deletes.get(w.col).push(w.id);
    }
  }
  for (const [col, rows] of upserts) {
    let part = [];
    let size = 0;
    const flush = /* @__PURE__ */ __name(() => {
      if (!part.length) return;
      stmts.push(
        env.DB.prepare(
          `INSERT INTO ${table(col)} (id, data, v) SELECT json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), 1 FROM json_each(?) j WHERE true ON CONFLICT (id) DO UPDATE SET data = excluded.data, v = ${table(col)}.v + 1`
        ).bind(JSON.stringify(part))
      );
      part = [];
      size = 0;
    }, "flush");
    for (const r of rows) {
      if (size + r[1].length > 9e5) flush();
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
    if (GUARD_FAILED.test(String(err?.message || err))) return { conflict: true };
    throw err;
  }
}
__name(commit, "commit");
async function runOps(env, ops) {
  if (!Array.isArray(ops) || ops.length > 40) throw new HttpError(400, "bad-request", "ops");
  const out = new Array(ops.length);
  const reads = [];
  ops.forEach((op, i) => {
    try {
      if (op.t === "get") reads.push({ i, stmt: getStmt(env, op.col, (op.ids || []).map(String)) });
      else if (op.t === "query") reads.push({ i, stmt: queryStmt(env, op) });
      else if (op.t === "agg") reads.push({ i, stmt: aggStmt(env, op) });
      else if (op.t !== "commit") throw new HttpError(400, "bad-request", "op");
    } catch (err) {
      out[i] = errorBody(err);
    }
  });
  if (reads.length) {
    const res = await env.DB.batch(reads.map((r) => r.stmt));
    reads.forEach(({ i }, k) => {
      const rows = res[k].results;
      const op = ops[i];
      out[i] = op.t === "agg" ? { r: aggResult(op, rows) } : { r: rows.map((x) => [x.id, x.data, x.v]) };
    });
  }
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].t !== "commit") continue;
    try {
      let res = await commit(env, ops[i]);
      for (let n = 0; "conflict" in res && !(ops[i].guards || []).length && n < 3; n++) res = await commit(env, ops[i]);
      out[i] = "conflict" in res ? { e: { code: "conflict", message: "Concurrent change" } } : { r: true };
    } catch (err) {
      out[i] = errorBody(err);
    }
  }
  return out;
}
__name(runOps, "runOps");
function errorBody(err) {
  if (err instanceof HttpError) return { e: { code: err.code, message: err.message } };
  console.error(err);
  return { e: { code: "internal", message: String(err?.message || err) } };
}
__name(errorBody, "errorBody");
var enc = new TextEncoder();
var b64 = /* @__PURE__ */ __name((buf) => btoa(String.fromCharCode(...new Uint8Array(buf instanceof Uint8Array ? buf : new Uint8Array(buf)))), "b64");
function randomToken(bytes = 24) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return b64(a).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
__name(randomToken, "randomToken");
async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 2e4 }, key, 256);
  return b64(bits);
}
__name(hashPassword, "hashPassword");
function sameString(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
__name(sameString, "sameString");
var SESSION_DAYS = 30;
async function sessionUser(env, req) {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.email FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?`
  ).bind(token, Date.now()).first();
  return row || null;
}
__name(sessionUser, "sessionUser");
async function requireSession(env, req) {
  const u = await sessionUser(env, req);
  if (!u) throw new HttpError(401, "unauthenticated", "Not signed in");
  return u;
}
__name(requireSession, "requireSession");
async function newSession(env, userId) {
  const token = randomToken();
  await env.DB.prepare(`INSERT INTO auth_sessions (token, user_id, expires_at) VALUES (?, ?, ?)`).bind(token, userId, Date.now() + SESSION_DAYS * 864e5).run();
  return token;
}
__name(newSession, "newSession");
function checkPassword(pw) {
  if (typeof pw !== "string" || pw.length < 8) throw new HttpError(400, "weak-password", "Password must be at least 8 characters");
  return pw;
}
__name(checkPassword, "checkPassword");
var cleanEmail = /* @__PURE__ */ __name((e) => String(e || "").trim().toLowerCase(), "cleanEmail");
async function auth(env, req, path, body) {
  switch (path) {
    case "/auth/signup": {
      const email = cleanEmail(body.email);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, "invalid-email", "Invalid e-mail");
      const password = checkPassword(body.password);
      if (body.mode === "setup") {
        const any = await env.DB.prepare(`SELECT 1 FROM auth_users LIMIT 1`).first();
        if (any) throw new HttpError(403, "already-setup", "Already set up");
      } else {
        await requireSession(env, req);
      }
      const exists = await env.DB.prepare(`SELECT 1 FROM auth_users WHERE email = ?`).bind(email).first();
      if (exists) throw new HttpError(409, "email-already-in-use", "E-mail already in use");
      const id = `usr_${randomToken(12)}`;
      const salt = randomToken(16);
      await env.DB.prepare(`INSERT INTO auth_users (id, email, hash, salt, created_at) VALUES (?, ?, ?, ?, ?)`).bind(id, email, await hashPassword(password, salt), salt, (/* @__PURE__ */ new Date()).toISOString()).run();
      return body.mode === "setup" ? { uid: id, email, token: await newSession(env, id) } : { uid: id, email };
    }
    case "/auth/login": {
      const email = cleanEmail(body.email);
      const u = await env.DB.prepare(`SELECT id, email, hash, salt FROM auth_users WHERE email = ?`).bind(email).first();
      const ok = u && sameString(await hashPassword(String(body.password || ""), String(u.salt)), String(u.hash));
      if (!ok) throw new HttpError(401, "invalid-credential", "Wrong e-mail or password");
      return { uid: u.id, email: u.email, token: await newSession(env, String(u.id)) };
    }
    case "/auth/logout": {
      const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      if (token) await env.DB.prepare(`DELETE FROM auth_sessions WHERE token = ? OR expires_at < ?`).bind(token, Date.now()).run();
      return { ok: true };
    }
    case "/auth/me": {
      const u = await requireSession(env, req);
      return { uid: u.id, email: u.email };
    }
    case "/auth/password": {
      const u = await requireSession(env, req);
      const salt = randomToken(16);
      await env.DB.prepare(`UPDATE auth_users SET hash = ?, salt = ? WHERE id = ?`).bind(await hashPassword(checkPassword(body.newPassword), salt), salt, u.id).run();
      return { ok: true };
    }
    case "/auth/admin-password": {
      await requireSession(env, req);
      const salt = randomToken(16);
      const res = await env.DB.prepare(`UPDATE auth_users SET hash = ?, salt = ? WHERE id = ?`).bind(await hashPassword(checkPassword(body.newPassword), salt), salt, String(body.uid)).run();
      if (!res.meta.changes) throw new HttpError(404, "user-not-found", "No such login");
      await env.DB.prepare(`DELETE FROM auth_sessions WHERE user_id = ?`).bind(String(body.uid)).run();
      return { ok: true };
    }
    default:
      throw new HttpError(404, "not-found", "No such route");
  }
}
__name(auth, "auth");
var CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400"
};
var json = /* @__PURE__ */ __name((body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...CORS } }), "json");
var worker_default = {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    const path = new URL(req.url).pathname.replace(/\/+$/, "");
    try {
      if (path === "" || path === "/health") return json({ ok: true, service: "eventflow-api" });
      await ensureSchema(env);
      const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
      if (path === "/db" && req.method === "POST") return json({ results: await runOps(env, body.ops) });
      if (path.startsWith("/auth/")) return json(await auth(env, req, path, body));
      throw new HttpError(404, "not-found", "No such route");
    } catch (err) {
      if (err instanceof HttpError) return json({ error: { code: err.code, message: err.message } }, err.status);
      console.error(err);
      return json({ error: { code: "internal", message: String(err?.message || err) } }, 500);
    }
  }
};

// node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;

// node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    const body = JSON.stringify(error);
    const headers = {
      "Content-Type": "application/json",
      "MF-Experimental-Error-Stack": "true"
    };
    const encoded = encodeURIComponent(body);
    if (encoded.length <= 8192) {
      headers["MF-Experimental-Error-Stack-Payload"] = encoded;
    }
    return new Response(body, { status: 500, headers });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;

// .wrangler/tmp/bundle-qOFVM4/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = worker_default;

// node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");

// .wrangler/tmp/bundle-qOFVM4/middleware-loader.entry.ts
var __Facade_ScheduledController__ = class ___Facade_ScheduledController__ {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  static {
    __name(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;
export {
  __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default as default
};
//# sourceMappingURL=index.js.map
