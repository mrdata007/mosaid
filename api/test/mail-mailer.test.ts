// The general mailer of the automatic e-mails, on Ali's Brevo settings (RECOVERY_EMAIL_*; plan Task 4).
import { describe, expect, it } from 'vitest';
import { fill, httpRecoverySender, providerFromEnv, type Fetcher } from '../src/auth/recovery-http.js';
import { httpMailer, recordingMailer } from '../src/mail/mailer.js';

// The Brevo template recommended in deploy/mosaid.env.example.
const BREVO_BODY =
  '{"sender":{"name":"{{fromName}}","email":"{{from}}"},"replyTo":{"email":"{{replyTo}}"},"to":[{"email":"{{to}}"}],"subject":"{{subject}}","textContent":"{{text}}"}';
const env = {
  RECOVERY_EMAIL_URL: 'https://api.brevo.example/v3/smtp/email',
  RECOVERY_EMAIL_KEY: 'test-key-not-real',
  RECOVERY_EMAIL_AUTH: 'api-key: {{key}}',
  RECOVERY_EMAIL_FROM: 'no-reply@mosaid.example',
  RECOVERY_EMAIL_BODY: BREVO_BODY,
};
const provider = () => providerFromEnv('RECOVERY_EMAIL', env, false)!;

function stub(status = 201) {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const fetcher: Fetcher = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    return { ok: status >= 200 && status < 300, status, body: null };
  };
  return { calls, fetcher };
}

describe('httpMailer', () => {
  it('fills the Brevo body: to, subject, text, sender name, reply-to; key in the header only', async () => {
    const s = stub();
    const m = httpMailer(provider(), s.fetcher);
    expect(m.live).toBe(true);
    await m.send({ to: 'client@exemple.ma', subject: 'Rappel', text: 'Bonjour,\n"merci"\\', fromName: 'BTP Atlas SARL', replyTo: 'contact@atlas.example' });
    const body = JSON.parse(s.calls[0]!.body);
    expect(body).toEqual({
      sender: { name: 'BTP Atlas SARL', email: 'no-reply@mosaid.example' },
      replyTo: { email: 'contact@atlas.example' },
      to: [{ email: 'client@exemple.ma' }],
      subject: 'Rappel',
      textContent: 'Bonjour,\n"merci"\\',
    });
    expect(s.calls[0]!.headers['api-key']).toBe('test-key-not-real');
    expect(s.calls[0]!.body).not.toContain('test-key-not-real');
  });
  it('sender name defaults to Mosaid and reply-to to the sender address', async () => {
    const s = stub();
    await httpMailer(provider(), s.fetcher).send({ to: 'a@b.ma', subject: 's', text: 't' });
    const body = JSON.parse(s.calls[0]!.body);
    expect(body.sender.name).toBe('Mosaid');
    expect(body.replyTo.email).toBe('no-reply@mosaid.example');
  });
  it('a subject or sender name with a line break goes out on one line', async () => {
    const s = stub();
    await httpMailer(provider(), s.fetcher).send({ to: 'a@b.ma', subject: 'x\r\nBcc: evil@x.y', text: 't', fromName: 'A\nB' });
    const body = JSON.parse(s.calls[0]!.body);
    expect(body.subject).not.toMatch(/[\r\n]/);
    expect(body.sender.name).not.toMatch(/[\r\n]/);
  });
  it('a refused answer is a status failure; a network error or timeout is "unknown"', async () => {
    await expect(httpMailer(provider(), stub(502).fetcher).send({ to: 'a@b.ma', subject: 's', text: 't' })).rejects.toThrow('mail_send_status:502');
    const boom: Fetcher = async () => {
      throw new Error('ECONNRESET');
    };
    await expect(httpMailer(provider(), boom).send({ to: 'a@b.ma', subject: 's', text: 't' })).rejects.toThrow('mail_send_unknown');
  });
  it('no provider: not live, and sending is refused', async () => {
    const m = httpMailer(null);
    expect(m.live).toBe(false);
    await expect(m.send({ to: 'a@b.ma', subject: 's', text: 't' })).rejects.toThrow('mail_off');
  });
});

describe('recordingMailer (tests and previews)', () => {
  it('keeps what it was given, never reaches the network', async () => {
    const r = recordingMailer();
    await r.send({ to: 'a@b.ma', subject: 's', text: 't' });
    expect(r.sent).toEqual([{ to: 'a@b.ma', subject: 's', text: 't' }]);
    expect(recordingMailer(false).live).toBe(false);
  });
});

describe('the owner-recovery sender is unchanged by the shared template', () => {
  it('renders the Brevo template for a recovery code with no placeholder left', async () => {
    const s = stub();
    const sender = httpRecoverySender({ sms: null, email: provider() }, s.fetcher)!;
    await sender.send({ channel: 'email', to: 'owner@exemple.ma', code: '123456' });
    expect(s.calls[0]!.body).not.toContain('{{');
    const body = JSON.parse(s.calls[0]!.body);
    expect(body.sender.name).toBe('Mosaid');
    expect(body.textContent).toContain('123456');
  });
  it('fill without the new values still works for the old placeholders', () => {
    expect(fill('{"t":"{{text}}"}', { to: 'a', text: 'x"y', subject: 's', from: 'f', key: 'k' })).toBe('{"t":"x\\"y"}');
  });
});
