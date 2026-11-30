// Phone helpers shared by server and client.
// Normalises to E.164. Georgian context is the default: a bare 9-digit
// mobile number (5XXXXXXXX) or a 995-prefixed one becomes +995XXXXXXXXX.

export const DEFAULT_COUNTRY_CODE = '995';

export function normalizePhone(input: string, defaultCountryCode = DEFAULT_COUNTRY_CODE): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith('+');
  let digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;

  if (hasPlus) {
    // already international
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2);
  } else if (digits.startsWith(defaultCountryCode) && digits.length === defaultCountryCode.length + 9) {
    // 995599123456
  } else if (defaultCountryCode === '995' && digits.length === 10 && digits.startsWith('0')) {
    // legacy 0599123456
    digits = defaultCountryCode + digits.slice(1);
  } else if (defaultCountryCode === '995' && digits.length === 9) {
    digits = defaultCountryCode + digits;
  } else {
    return null;
  }

  if (digits.startsWith('995')) {
    // Georgian numbers: country code + exactly 9 digits
    if (digits.length !== 12) return null;
  } else if (digits.length < 8 || digits.length > 15) {
    return null;
  }
  return `+${digits}`;
}

export function maskPhone(e164: string): string {
  if (!e164) return '';
  if (e164.startsWith('+995') && e164.length === 13) {
    return `+995 ${e164.slice(4, 7)} *** ${e164.slice(10)}`;
  }
  if (e164.length <= 6) return e164;
  return `${e164.slice(0, 4)} *** ${e164.slice(-3)}`;
}

export function formatPhone(e164: string): string {
  if (e164.startsWith('+995') && e164.length === 13) {
    const n = e164.slice(4);
    return `+995 ${n.slice(0, 3)} ${n.slice(3, 5)} ${n.slice(5, 7)} ${n.slice(7)}`;
  }
  return e164;
}

/** Split a single "First Last" input into first and last name. */
export function splitFullName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  if (parts.length === 0) return { firstName: '', lastName: '' };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}
