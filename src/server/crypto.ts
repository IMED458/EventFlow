import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

const SESSION_SECRET = process.env.SESSION_SECRET || 'eventflow-dev-session-secret-change-in-prod';
const QR_HMAC_SECRET = process.env.QR_HMAC_SECRET || 'eventflow-dev-qr-hmac-secret-change-in-prod';
const QR_ENC_KEY_RAW = process.env.QR_ENCRYPTION_KEY || 'eventflow-dev-32byte-aes-enc-key';

function getAesKey(): Buffer {
  return crypto.createHash('sha256').update(QR_ENC_KEY_RAW).digest();
}

export function generateId(prefix = ''): string {
  const id = crypto.randomUUID();
  return prefix ? `${prefix}_${id}` : id;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function hashToken(token: string): string {
  return crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(token)
    .digest('hex');
}

export function generateSessionToken(): { raw: string; hash: string } {
  const raw = crypto.randomBytes(32).toString('base64url');
  return { raw, hash: hashToken(raw) };
}

export function hashQrToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function encryptQrToken(rawToken: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getAesKey(), iv);
  const encrypted = Buffer.concat([cipher.update(rawToken, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptQrToken(ciphertext: string): string {
  const [ivStr, tagStr, encStr] = ciphertext.split('.');
  if (!ivStr || !tagStr || !encStr) {
    throw new Error('Malformed encrypted token');
  }
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    getAesKey(),
    Buffer.from(ivStr, 'base64url')
  );
  decipher.setAuthTag(Buffer.from(tagStr, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encStr, 'base64url')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function createQrCredentialPayload(eventId: string, passId: string) {
  const nonce = crypto.randomBytes(16).toString('base64url');
  const body = `EF1.${nonce}`;
  const sig = crypto
    .createHmac('sha256', QR_HMAC_SECRET)
    .update(`${body}:${eventId}:${passId}`)
    .digest('base64url')
    .slice(0, 16);
  const rawToken = `${body}.${sig}`;
  return {
    rawToken,
    tokenHash: hashQrToken(rawToken),
    tokenCiphertext: encryptQrToken(rawToken),
    tokenPrefix: rawToken.slice(0, 12),
  };
}

export function verifyQrTokenHmac(rawToken: string, eventId: string, passId: string): boolean {
  const parts = rawToken.split('.');
  if (parts.length !== 3 || parts[0] !== 'EF1') return false;
  const body = `${parts[0]}.${parts[1]}`;
  const expectedSig = crypto
    .createHmac('sha256', QR_HMAC_SECRET)
    .update(`${body}:${eventId}:${passId}`)
    .digest('base64url')
    .slice(0, 16);
  const a = Buffer.from(parts[2]);
  const b = Buffer.from(expectedSig);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
