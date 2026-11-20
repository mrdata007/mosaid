// 0157: the SMS / e-mail providers of owner recovery, from the environment only. A stub stands for the
// provider (no network); fake keys and placeholder contacts only.
import { describe, expect, it } from 'vitest';
import { fill, httpRecoverySender, providerFromEnv, type Fetcher } from '../src/auth/recovery-http.js';
import { senderChannels } from '../src/auth/recovery.js';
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

  it('SMS alone is refused: the e-mail routes would have no sender', () => {
    expect(() => loadConfig({ ...BASE, RECOVERY_SMS_URL: 'https://sms.example.test', RECOVERY_SMS_KEY: 'k' })).toThrow('RECOVERY_EMAIL_URL');
  });

  it('e-mail alone is allowed (Ali 2026-11-20): the sender offers e-mail only', () => {
    const c = loadConfig({ ...BASE, RECOVERY_EMAIL_URL: 'https://m.example.test', RECOVERY_EMAIL_KEY: 'k' });
    expect(c.recovery?.sms).toBeNull();
    expect(c.recovery?.email).toMatchObject({ url: 'https://m.example.test' });
    const s = httpRecoverySender(c.recovery!, stub().fetcher, null)!;
    expect([...s.channels]).toEqual(['email']);
    expect(senderChannels(s)).toEqual({ sms: false, email: true });
  });

  it('both providers still load', () => {
    const c = loadConfig({ ...BASE, RECOVERY_SMS_URL: 'https://s.example.test', RECOVERY_SMS_KEY: 'k', RECOVERY_EMAIL_URL: 'https://m.example.test', RECOVERY_EMAIL_KEY: 'k' });
    expect(senderChannels(httpRecoverySender(c.recovery!, stub().fetcher, null))).toEqual({ sms: true, email: true });
    expect(senderChannels(null)).toEqual({ sms: false, email: false });
  });

  it('a control character (CR / LF) in a key, header line or sender is refused', () => {
    const CRLF = String.fromCharCode(13, 10);
    expect(() => providerFromEnv('RECOVERY_SMS', { RECOVERY_SMS_URL: 'https://s.example.test', RECOVERY_SMS_KEY: `k${CRLF}X-Evil: 1` }, false)).toThrow('RECOVERY_SMS_KEY');
    expect(() =>
      providerFromEnv('RECOVERY_SMS', { RECOVERY_SMS_URL: 'https://s.example.test', RECOVERY_SMS_KEY: 'k', RECOVERY_SMS_AUTH: `X-Key: {{key}}${CRLF}X: y` }, false),
    ).toThrow('RECOVERY_SMS_AUTH');
    expect(() =>
      providerFromEnv('RECOVERY_EMAIL', { RECOVERY_EMAIL_URL: 'https://m.example.test', RECOVERY_EMAIL_KEY: 'k', RECOVERY_EMAIL_FROM: `a@b.test${CRLF}Bcc: x` }, false),
    ).toThrow('RECOVERY_EMAIL_FROM');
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

  it('Twilio preset (SMS): form body, HTTP Basic of "Sid:Token", To / From / Body URL-encoded', async () => {
    const sms = providerFromEnv(
      'RECOVERY_SMS',
      {
        RECOVERY_SMS_URL: 'https://api.twilio.com/2010-04-01/Accounts/ACfake000/Messages.json',
        RECOVERY_SMS_KEY: 'ACfake000:fake-token',
        RECOVERY_SMS_AUTH: 'Authorization: Basic {{key64}}',
        RECOVERY_SMS_FORMAT: 'form',
        RECOVERY_SMS_FROM: '+15005550006',
        RECOVERY_SMS_BODY: 'To={{to}}&From={{from}}&Body={{text}}',
      },
      false,
    )!;
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fetcher: Fetcher = (url, init) => (calls.push({ url, headers: init.headers, body: init.body }), Promise.resolve({ ok: true, status: 201 }));
    await httpRecoverySender({ sms, email: null }, fetcher)!.send({ channel: 'sms', to: '+212600112233', code: '048213' });
    expect(calls[0]!.url).toBe('https://api.twilio.com/2010-04-01/Accounts/ACfake000/Messages.json');
    expect(calls[0]!.headers).toEqual({
      'content-type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${Buffer.from('ACfake000:fake-token').toString('base64')}`,
    });
    const form = new URLSearchParams(calls[0]!.body);
    expect(form.get('To')).toBe('+212600112233');
    expect(form.get('From')).toBe('+15005550006');
    expect(form.get('Body')).toContain('048213');
    expect([...form.keys()]).toEqual(['To', 'From', 'Body']);
  });

  it('Brevo preset (e-mail): api-key header, sender / to / subject / textContent JSON', async () => {
    const email = providerFromEnv(
      'RECOVERY_EMAIL',
      {
        RECOVERY_EMAIL_URL: 'https://api.brevo.com/v3/smtp/email',
        RECOVERY_EMAIL_KEY: 'xkeysib-fake',
        RECOVERY_EMAIL_AUTH: 'api-key: {{key}}',
        RECOVERY_EMAIL_FROM: 'no-reply@example.test',
        RECOVERY_EMAIL_BODY: '{"sender":{"name":"Mosaid","email":"{{from}}"},"to":[{"email":"{{to}}"}],"subject":"{{subject}}","textContent":"{{text}}"}',
      },
      false,
    )!;
    const s = stub(201);
    await httpRecoverySender({ sms: null, email }, s.fetcher)!.send({ channel: 'email', to: 'patron@example.test', code: '771100' });
    expect(s.calls[0]!.url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(s.calls[0]!.headers).toEqual({ 'content-type': 'application/json', 'api-key': 'xkeysib-fake' });
    expect(s.calls[0]!.body).toEqual({
      sender: { name: 'Mosaid', email: 'no-reply@example.test' },
      to: [{ email: 'patron@example.test' }],
      subject: 'Mosaid : code de récupération',
      textContent: expect.stringContaining('771100'),
    });
  });

  it('form values are URL-encoded: an & or = in a value cannot add a field; a bad format or form template is refused', () => {
    const out = fill('To={{to}}&Body={{text}}', { to: '+2126&From=evil', text: 'a b=c', subject: '', from: '', key: '' }, 'form');
    expect([...new URLSearchParams(out).entries()]).toEqual([
      ['To', '+2126&From=evil'],
      ['Body', 'a b=c'],
    ]);
    expect(() => providerFromEnv('RECOVERY_SMS', { RECOVERY_SMS_URL: 'https://s.example.test', RECOVERY_SMS_KEY: 'k', RECOVERY_SMS_FORMAT: 'xml' }, false)).toThrow('RECOVERY_SMS_FORMAT');
    expect(() =>
      providerFromEnv('RECOVERY_SMS', { RECOVERY_SMS_URL: 'https://s.example.test', RECOVERY_SMS_KEY: 'k', RECOVERY_SMS_FORMAT: 'form', RECOVERY_SMS_BODY: '{"to":"{{to}}","text":"{{text}}"}' }, false),
    ).toThrow('RECOVERY_SMS_BODY');
  });

  it('the presets load through the config (both channels on)', () => {
    const c = loadConfig({
      ...BASE,
      RECOVERY_SMS_URL: 'https://api.twilio.com/2010-04-01/Accounts/ACfake000/Messages.json',
      RECOVERY_SMS_KEY: 'ACfake000:fake-token',
      RECOVERY_SMS_AUTH: 'Authorization: Basic {{key64}}',
      RECOVERY_SMS_FORMAT: 'form',
      RECOVERY_SMS_FROM: '+15005550006',
      RECOVERY_SMS_BODY: 'To={{to}}&From={{from}}&Body={{text}}',
      RECOVERY_EMAIL_URL: 'https://api.brevo.com/v3/smtp/email',
      RECOVERY_EMAIL_KEY: 'xkeysib-fake',
      RECOVERY_EMAIL_AUTH: 'api-key: {{key}}',
      RECOVERY_EMAIL_FROM: 'no-reply@example.test',
      RECOVERY_EMAIL_BODY: '{"sender":{"name":"Mosaid","email":"{{from}}"},"to":[{"email":"{{to}}"}],"subject":"{{subject}}","textContent":"{{text}}"}',
    });
    expect(c.recovery?.sms).toMatchObject({ format: 'form', from: '+15005550006' });
    expect(c.recovery?.email).toMatchObject({ format: 'json', authHeader: 'api-key' });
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

  it('the key goes raw into the header (not JSON-escaped); the answer body is released', async () => {
    const sms = providerFromEnv('RECOVERY_SMS', { RECOVERY_SMS_URL: 'https://s.example.test', RECOVERY_SMS_KEY: 'ab"c'+String.fromCharCode(92)+'d' }, false)!;
    let cancelled = 0;
    const headers: Record<string, string>[] = [];
    const fetcher: Fetcher = (_u, init) => {
      headers.push(init.headers);
      return Promise.resolve({ ok: true, status: 200, body: { cancel: () => ((cancelled += 1), Promise.resolve()) } });
    };
    await httpRecoverySender({ sms, email: null }, fetcher)!.send({ channel: 'sms', to: '+212600112233', code: '1' });
    expect(headers[0]!.Authorization).toBe('Bearer ab"c'+String.fromCharCode(92)+'d');
    expect(cancelled).toBe(1);
  });

  it('dev fallback: a channel with no provider goes to the fallback (the dev log), never silently nowhere', async () => {
    const got: string[] = [];
    const s = httpRecoverySender({ sms: null, email: null }, undefined, { send: (m) => (got.push(m.channel), Promise.resolve()) })!;
    expect([...s.channels].sort()).toEqual(['email', 'sms']);
    await s.send({ channel: 'email', to: 'a@example.test', code: '1' });
    expect(got).toEqual(['email']);
  });
});
