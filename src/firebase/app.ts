// Where the EventFlow API (Cloudflare Worker + D1) lives.
// Production: the deployed Worker. Local dev / tests: VITE_API_URL or EVENTFLOW_API.

export const PROD_API = 'https://eventflow-api.eventflow-ge.workers.dev';

export function apiBase(): string {
  if (typeof process !== 'undefined' && process.env?.EVENTFLOW_API) return process.env.EVENTFLOW_API.replace(/\/+$/, '');
  try {
    const v = import.meta.env?.VITE_API_URL as string | undefined;
    if (v) return v.replace(/\/+$/, '');
  } catch {
    // not running under Vite
  }
  return PROD_API;
}

// Session token: kept in localStorage in the browser, in memory under Node tests.
const KEY = 'eventflow.session';
let memoryToken = '';
const store = () => (typeof localStorage !== 'undefined' ? localStorage : null);
export function getToken(): string {
  try {
    return store()?.getItem(KEY) || memoryToken;
  } catch {
    return memoryToken;
  }
}
export function setToken(token: string) {
  memoryToken = token;
  try {
    if (token) store()?.setItem(KEY, token);
    else store()?.removeItem(KEY);
  } catch {
    // private mode: memory only
  }
}

export class NetworkError extends Error {
  code = 'unavailable';
}

/** POST/GET to the Worker. Rejects with { status, code, message } on errors. */
/** A request that gets no answer in this time is given up (a stalled connection must never freeze a screen). */
const TIMEOUT_MS = 12_000;

export async function apiCall<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  let res: Response;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null;
  try {
    res = await fetch(apiBase() + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller?.signal,
    });
  } catch {
    throw new NetworkError('ინტერნეტთან კავშირი ვერ დამყარდა. სცადეთ ხელახლა.');
  } finally {
    if (timer) clearTimeout(timer);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string } } & T;
  if (!res.ok || data.error) {
    const err = new Error(data.error?.message || `HTTP ${res.status}`) as Error & { status: number; code: string };
    err.status = res.status;
    err.code = data.error?.code || (res.status === 429 ? 'resource-exhausted' : 'internal');
    throw err;
  }
  return data;
}
