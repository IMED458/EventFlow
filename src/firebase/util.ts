import { normalizeSearchText } from '../lib/domain';

/** Error carrying an HTTP-like status and a machine code, so pages keep their old error handling. */
export class ApiError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const nowIso = () => new Date().toISOString();

export function genId(prefix: string): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const s = Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20);
  return `${prefix}_${s}`;
}

/** 128-bit random QR token. The QR carries only this — no name, phone or ids. */
export function newQrToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let b64 = '';
  bytes.forEach((b) => (b64 += String.fromCharCode(b)));
  return `EF2.${btoa(b64).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function ticketNumber(prefix = 'EF'): string {
  // 48 random bits → practically never repeats, even across tens of thousands of tickets.
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return `${prefix}-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

/**
 * Prefix tokens for search: every word and every prefix (2+ chars) of it, plus
 * digit-only phone fragments. Firestore can then answer `array-contains`.
 */
export function searchTokens(...parts: Array<string | null | undefined>): string[] {
  const out = new Set<string>();
  const text = normalizeSearchText(parts.filter(Boolean).join(' '));
  for (const word of text.split(/\s+/).filter(Boolean)) {
    for (let i = 2; i <= Math.min(word.length, 20); i++) out.add(word.slice(0, i));
    if (word.length === 1) out.add(word);
  }
  for (const p of parts) {
    const digits = String(p || '').replace(/\D/g, '');
    if (digits.length >= 6) {
      // last 4..9 digits of a phone number
      for (let n = 4; n <= Math.min(9, digits.length); n++) out.add(digits.slice(-n));
    }
  }
  return Array.from(out).slice(0, 120);
}

export function firstSearchToken(q: string): string {
  const norm = normalizeSearchText(q).trim();
  if (!norm) return '';
  const digits = q.replace(/\D/g, '');
  if (digits.length >= 4 && digits.length === q.replace(/[\s+-]/g, '').length) return digits.slice(-9);
  const longest = norm.split(/\s+/).sort((a, b) => b.length - a.length)[0] || '';
  return longest.slice(0, 20);
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export function safeDocId(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 140);
}
