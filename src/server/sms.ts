// SMS provider abstraction for OTP delivery.
// Configure with environment variables (see .env.example):
//   SMS_PROVIDER=test | twilio | smsoffice
// `test` never sends anything: the code is written to the server log and,
// outside production, returned to the browser so the flow can be tried.
// A number is only ever marked verified after the correct code is entered.

export interface SmsSendResult {
  delivered: boolean;
  provider: string;
  /** Only set in test mode outside production. */
  devCode?: string;
}

export function getSmsProviderName(): string {
  return (process.env.SMS_PROVIDER || 'test').toLowerCase();
}

export function isSmsTestMode(): boolean {
  return getSmsProviderName() === 'test';
}

export async function sendOtpSms(phoneE164: string, code: string, eventName: string): Promise<SmsSendResult> {
  const provider = getSmsProviderName();
  const text = `${code} — ${eventName} მოსაწვევის კოდი / invitation code. 5 წთ.`;

  if (provider === 'twilio') {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const from = process.env.TWILIO_FROM_NUMBER;
    if (!sid || !token || !from) throw new Error('SMS provider is not configured (TWILIO_*)');
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: phoneE164, From: from, Body: text }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`SMS delivery failed (${res.status})`);
    return { delivered: true, provider };
  }

  if (provider === 'smsoffice') {
    // smsoffice.ge — Georgian SMS gateway
    const key = process.env.SMSOFFICE_API_KEY;
    const sender = process.env.SMSOFFICE_SENDER || 'EventFlow';
    if (!key) throw new Error('SMS provider is not configured (SMSOFFICE_API_KEY)');
    const params = new URLSearchParams({
      key,
      destination: phoneE164.replace('+', ''),
      sender,
      content: text,
      urgent: 'true',
    });
    const res = await fetch(`https://smsoffice.ge/api/v2/send/?${params.toString()}`, {
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as { Success?: boolean };
    if (!res.ok || body.Success === false) throw new Error('SMS delivery failed');
    return { delivered: true, provider };
  }

  // test mode
  console.log(`[sms:test] OTP for ${phoneE164.slice(0, 7)}***: ${code}`);
  return {
    delivered: false,
    provider: 'test',
    devCode: process.env.NODE_ENV === 'production' ? undefined : code,
  };
}
