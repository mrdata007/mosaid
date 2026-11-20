// 0157: the SMS / e-mail providers of owner recovery, from the environment only. A stub stands for the
// provider (no network); fake keys and placeholder contacts only.
import { describe, expect, it } from 'vitest';
import { fill, httpRecoverySender, providerFromEnv, type Fetcher } from '../src/auth/recovery-http.js';
import { loadConfig } from '../src/config.js';

const BASE = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'), FILES_MASTER_KEY_ID: 'k1' };

function stub(status = 200) {
  const calls: { url: string; headers: Record<string, string>; body: unknown }[] = [];
  const fetcher: Fetcher = (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return Promise.resolve({ ok: status >= 200 && status < 300, status });
  };
  return { calls, fetcher };
}

describe('provider config (env only)', () => {
  it('none set -> both channels off; the config still loads', () => {
    const c = loadConfig({ ...BASE });
    expect(c.recovery).toEqual({ sms: null, email: null });
  });

  it('defaults: Bearer key, {"to","text"} for SMS, {"to","subject","text"} for e-mail', () => {
    const c = loadConfig({ ...BASE, RECOVERY_SMS_URL: 'https://sms.example.test/send', RECOVERY_SMS_KEY: 'fake-sms-key', RECOVERY_EMAIL_URL: 'https://mail.example.test/v1/send', RECOVERY_EMAIL_KEY: 'fake-mail-key' });
    expect(c.recovery?.sms).toMatchObject({ url: 'https://sms.example.test/send', authHeader: 'Authorization', authValue: 'Bearer {{key}}' });
    expect(c.recovery?.email?.body).toContain('{{subject}}');
  });

  it('bad values are named, never echoed: http URL, missing key, bad header, body not JSON or without {{to}}', () => {
    const bad = (extra: Record<string, string>) => {
      try {
        loadConfig({ ...BASE, ...extra });
        return '';
      } catch (e) {
        return (e as Error).message;
      }
    };
    expect(bad({ RECOVERY_SMS_URL: 'http://sms.example.test', RECOVERY_SMS_KEY: 'k' })).toContain('RECOVERY_SMS_URL');
    expect(bad({ RECOVERY_SMS_URL: 'https://sms.example.test' })).toContain('RECOVERY_SMS_KEY');
    expect(bad({ RECOVERY_EMAIL_URL: 'https://m.example.test', RECOVERY_EMAIL_KEY: 'secret-value-123', RECOVERY_EMAIL_AUTH: 'no colon here' })).toContain('RECOVERY_EMAIL_AUTH');
    const notJson = bad({ RECOVERY_EMAIL_URL: 'https://m.example.test', RECOVERY_EMAIL_KEY: 'secret-value-123', RECOVERY_EMAIL_BODY: '{"to":{{to}}' });
    expect(notJson).toContain('RECOVERY_EMAIL_BODY');
    expect(notJson).not.toContain('secret-value-123');
    expect(bad({ RECOVERY_SMS_URL: 'https://s.example.test', RECOVERY_SMS_KEY: 'k', RECOVERY_SMS_BODY: '{"text":"{{text}}"}' })).toContain('RECOVERY_SMS_BODY');
    expect(bad({ RECOVERY_SMS_URL: 'https://user:pw@s.example.test', RECOVERY_SMS_KEY: 'k' })).toContain('RECOVERY_SMS_URL');
  });
});

describe('the sender', () => {
  it('SMS with the defaults: POST JSON, Authorization: Bearer <key>, the French text with the code', async () => {
    const sms = providerFromEnv('RECOVERY_SMS', { RECOVERY_SMS_URL: 'https://sms.example.test/send', RECOVERY_SMS_KEY: 'fake-key' }, false)!;
    const s = stub();
    const sender = httpRecoverySender({ sms, email: null }, s.fetcher)!;
    expect([...sender.channels]).toEqual(['sms']);
    await sender.send({ channel: 'sms', to: '+212600112233', code: '048213' });
    expect(s.calls).toEqual([
      {
        url: 'https://sms.example.test/send',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer fake-key' },
        body: { to: '+212600112233', text: expect.stringContaining('048213') },
      },
    ]);
    // A channel that is not configured: refused, nothing sent.
    await expect(sender.send({ channel: 'email', to: 'a@example.test', code: '1' })).rejects.toThrow('recovery_channel_off:email');
    expect(s.calls).toHaveLength(1);
  });

  it("a provider's own shape (header and body) by configuration only", async () => {
    const email = providerFromEnv(
      'RECOVERY_EMAIL',
      {
        RECOVERY_EMAIL_URL: 'https://api.mail.example.test/v3/smtp/email',
        RECOVERY_EMAIL_KEY: 'fake-mail-key',
        RECOVERY_EMAIL_AUTH: 'api-key: {{key}}',
        RECOVERY_EMAIL_FROM: 'no-reply@mosaid.example.test',
        RECOVERY_EMAIL_BODY: '{"sender":{"email":"{{from}}"},"to":[{"email":"{{to}}"}],"subject":"{{subject}}","textContent":"{{text}}"}',
      },
      false,
    )!;
    const s = stub(201);
    await httpRecoverySender({ sms: null, email }, s.fetcher)!.send({ channel: 'email', to: 'patron@example.test', code: '771100' });
    expect(s.calls[0]!.headers['api-key']).toBe('fake-mail-key');
    expect(s.calls[0]!.body).toEqual({
      sender: { email: 'no-reply@mosaid.example.test' },
      to: [{ email: 'patron@example.test' }],
      subject: 'Mosaid : code de récupération',
      textContent: expect.stringContaining('771100'),
    });
  });

  it('values are JSON-escaped: a quote in a value cannot add a field', () => {
    const out = fill('{"to":"{{to}}","text":"{{text}}"}', { to: 'x","admin":"true', text: 'a\nb', subject: '', from: '', key: '' });
    expect(JSON.parse(out)).toEqual({ to: 'x","admin":"true', text: 'a\nb' });
  });

  it('a non-2xx answer is a failure (the route logs it); none configured -> no sender at all', async () => {
    const sms = providerFromEnv('RECOVERY_SMS', { RECOVERY_SMS_URL: 'https://sms.example.test', RECOVERY_SMS_KEY: 'k' }, false)!;
    await expect(httpRecoverySender({ sms, email: null }, stub(500).fetcher)!.send({ channel: 'sms', to: '+212600112233', code: '1' })).rejects.toThrow(
      'recovery_send_status:500',
    );
    expect(httpRecoverySender({ sms: null, email: null })).toBeNull();
  });
});
