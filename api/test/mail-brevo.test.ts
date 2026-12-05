// HTML / Brevo-template send path: ids from config, language choice with a French fallback, escaping of
// every param, the plain-text fallback, and each wired sender (security set through the recovery sender,
// m1 / c1 / collection through the mailer). No network: a recording fetcher stands in for Brevo.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authCodeSubject, authCodeText, httpRecoverySender, providerFromEnv, type Fetcher } from '../src/auth/recovery-http.js';
import type { AuthCodePurpose } from '../src/auth/recovery.js';
import { escapeHtml, escapeParam, parseTemplateIds, templateIdFor, type MailTemplate } from '../src/mail/brevo.js';
import { httpMailer } from '../src/mail/mailer.js';
import { authTemplate, c1Template, collectionTemplate, m1Template } from '../src/mail/template-params.js';
import { renderC1, renderM1 } from '../src/mail/templates.js';
import { loadConfig } from '../src/config.js';

const BASE = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'), FILES_MASTER_KEY_ID: 'k1' };
const IDS = JSON.stringify({
  'recovery-code-fr': 11,
  'recovery-code-ar': 12,
  'email-confirm-fr': 21,
  'email-confirm-ar': 22,
  'password-reset-fr': 31,
  'password-reset-ar': 32,
  'owner-transfer-requested-fr': 41,
  'owner-transfer-requested-ar': 42,
  'owner-transferred-fr': 51,
  'owner-transferred-ar': 52,
  'new-tenders-digest-fr': 61,
  'new-tenders-digest-ar': 62,
  'client-payment-reminder-fr': 71,
  'client-payment-reminder-ar': 72,
  'trial-ends-7d-fr': 99, // a template not wired yet: accepted, ignored
});
const BREVO_BODY =
  '{"sender":{"name":"{{fromName}}","email":"{{from}}"},"replyTo":{"email":"{{replyTo}}"},"to":[{"email":"{{to}}"}],"subject":"{{subject}}","textContent":"{{text}}"}';
const baseEnv: Record<string, string | undefined> = {
  RECOVERY_EMAIL_URL: 'https://api.brevo.example/v3/smtp/email',
  RECOVERY_EMAIL_KEY: 'test-key-not-real',
  RECOVERY_EMAIL_AUTH: 'api-key: {{key}}',
  RECOVERY_EMAIL_FROM: 'no-reply@mosaid.example',
  RECOVERY_EMAIL_BODY: BREVO_BODY,
};
const withTemplates = () => providerFromEnv('RECOVERY_EMAIL', { ...baseEnv, MAIL_TEMPLATE_IDS: IDS }, false)!;
const plainOnly = () => providerFromEnv('RECOVERY_EMAIL', baseEnv, false)!;

/** A Brevo stand-in answering the given statuses in turn (the last one repeats). */
function stub(...statuses: number[]) {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, any> }[] = [];
  const fetcher: Fetcher = async (url, init) => {
    const status = statuses[Math.min(calls.length, statuses.length - 1)] ?? 201;
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return { ok: status >= 200 && status < 300, status, body: null };
  };
  return { calls, fetcher };
}

describe('MAIL_TEMPLATE_IDS', () => {
  it('parses a flat id map, empty = none, and names the variable (never the value) when it is bad', () => {
    expect(parseTemplateIds(undefined)).toEqual({});
    expect(parseTemplateIds('  ')).toEqual({});
    expect(parseTemplateIds('{"recovery-code-fr": 3, "recovery-code": 4}')).toEqual({ 'recovery-code-fr': 3, 'recovery-code': 4 });
    for (const bad of ['nope', '[1]', '{"a_b": 1}', '{"recovery-code-fr": "3"}', '{"recovery-code-fr": 0}', '{"recovery-code-fr": 1.5}', '{"x": null}', '"x"']) {
      expect(() => parseTemplateIds(bad)).toThrow(/^MAIL_TEMPLATE_IDS$/);
    }
  });

  it('picks the recipient language, then French, then the bare name; nothing when nothing matches', () => {
    const ids = parseTemplateIds('{"a-fr": 1, "a-ar": 2, "b-fr": 3, "c": 4}');
    expect(templateIdFor(ids, 'a', 'ar')).toBe(2);
    expect(templateIdFor(ids, 'a', 'fr')).toBe(1);
    expect(templateIdFor(ids, 'b', 'ar')).toBe(3); // French fallback
    expect(templateIdFor(ids, 'c', 'ar')).toBe(4);
    expect(templateIdFor(ids, 'zzz', 'fr')).toBeUndefined();
    expect(templateIdFor(ids, 'constructor', 'fr')).toBeUndefined();
    expect(templateIdFor(undefined, 'a', 'fr')).toBeUndefined();
  });

  it('the env file is read by loadConfig and a bad value stops the start with its name', () => {
    const cfg = loadConfig({ ...BASE, ...baseEnv, MAIL_TEMPLATE_IDS: IDS });
    expect(cfg.recovery?.email?.templates?.['recovery-code-ar']).toBe(12);
    expect(() => loadConfig({ ...BASE, ...baseEnv, MAIL_TEMPLATE_IDS: '{bad' })).toThrow(/MAIL_TEMPLATE_IDS/);
    expect(loadConfig({ ...BASE, ...baseEnv }).recovery?.email?.templates).toBeUndefined();
  });
});

describe('HTML escaping of params', () => {
  it('escapes & < > " \' in strings at any depth; numbers and booleans pass through', () => {
    expect(escapeHtml(`A & B <x> "q" 'z'`)).toBe('A &amp; B &lt;x&gt; &quot;q&quot; &#39;z&#39;');
    expect(escapeParam({ N: 'A & B <x>', C: 3, F: true, L: [{ s: '<b>' }, 'x&y'] })).toEqual({ N: 'A &amp; B &lt;x&gt;', C: 3, F: true, L: [{ s: '&lt;b&gt;' }, 'x&amp;y'] });
  });

  it('names like `A & B <x>` arrive escaped in the Brevo params; the plain text is untouched', async () => {
    const s = stub();
    const hostile = 'A & B <x><script>alert(1)</script>';
    const t = c1Template({
      company: hostile,
      customer: hostile,
      level: 1,
      invoices: [{ number: `F-"1"<2>`, due: '2026-11-01', openCentimes: '10000', overdueDays: 10 }],
      unsubUrl: 'https://mosaid.example/u?t=abc&lang=ar',
      lang: 'fr',
    });
    await httpMailer(withTemplates(), s.fetcher).send({ to: 'c@exemple.ma', subject: 's', text: 'plain A & B <x>', template: t });
    const sent = JSON.stringify(s.calls[0]!.body.params);
    expect(sent).not.toContain('<x>');
    expect(sent).not.toContain('<script>');
    expect(s.calls[0]!.body.params.COMPANY_NAME).toBe('A &amp; B &lt;x&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(s.calls[0]!.body.params.CUSTOMER_NAME).toBe('A &amp; B &lt;x&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(s.calls[0]!.body.params.INVOICES[0].number).toBe('F-&quot;1&quot;&lt;2&gt;');
    expect(s.calls[0]!.body.params.UNSUB_URL).toBe('https://mosaid.example/u?t=abc&amp;lang=ar');
    // the template object itself is not changed (a retry as plain text sees the raw text)
    expect(t.params.COMPANY_NAME).toBe(hostile);
  });
});

describe('mailer: template path and plain-text fallback', () => {
  const t: MailTemplate = { name: 'client-payment-reminder', lang: 'ar', params: { COMPANY_NAME: 'Atlas', MORE_COUNT: 0 } };

  it('template id found: Brevo gets templateId + params + subject + sender, no textContent; key in the header only', async () => {
    const s = stub();
    await httpMailer(withTemplates(), s.fetcher).send({
      to: 'client@exemple.ma',
      subject: 'Rappel - Atlas',
      text: 'plain',
      template: t,
      fromName: 'BTP Atlas SARL',
      replyTo: 'contact@atlas.example',
      headers: { 'List-Unsubscribe': '<https://x.example/u>' },
      attachments: [{ name: 'FA-1.pdf', content: 'QUJD' }],
    });
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]!.body).toEqual({
      sender: { name: 'BTP Atlas SARL', email: 'no-reply@mosaid.example' },
      replyTo: { email: 'contact@atlas.example' },
      to: [{ email: 'client@exemple.ma' }],
      subject: 'Rappel - Atlas',
      templateId: 72, // the Arabic one
      params: { COMPANY_NAME: 'Atlas', MORE_COUNT: 0 },
      headers: { 'List-Unsubscribe': '<https://x.example/u>' },
      attachment: [{ name: 'FA-1.pdf', content: 'QUJD' }],
    });
    expect(s.calls[0]!.headers['api-key']).toBe('test-key-not-real');
    expect(JSON.stringify(s.calls[0]!.body)).not.toContain('test-key-not-real');
  });

  it('no Arabic template configured: the French one; the sender defaults to Mosaid', async () => {
    const p = providerFromEnv('RECOVERY_EMAIL', { ...baseEnv, MAIL_TEMPLATE_IDS: '{"client-payment-reminder-fr": 70}' }, false)!;
    const s = stub();
    await httpMailer(p, s.fetcher).send({ to: 'a@b.ma', subject: 's', text: 't', template: t });
    expect(s.calls[0]!.body.templateId).toBe(70);
    expect(s.calls[0]!.body.sender.name).toBe('Mosaid');
    expect(s.calls[0]!.body.replyTo.email).toBe('no-reply@mosaid.example');
  });

  it('fallback: no MAIL_TEMPLATE_IDS, or none for this template: today\'s plain text body, byte for byte', async () => {
    const a = stub();
    await httpMailer(plainOnly(), a.fetcher).send({ to: 'a@b.ma', subject: 'Sujet', text: 'Bonjour "x"', template: t, fromName: 'Atlas' });
    expect(a.calls[0]!.body).toEqual({
      sender: { name: 'Atlas', email: 'no-reply@mosaid.example' },
      replyTo: { email: 'no-reply@mosaid.example' },
      to: [{ email: 'a@b.ma' }],
      subject: 'Sujet',
      textContent: 'Bonjour "x"',
    });
    const other = providerFromEnv('RECOVERY_EMAIL', { ...baseEnv, MAIL_TEMPLATE_IDS: '{"new-tenders-digest-fr": 5}' }, false)!;
    const b = stub();
    await httpMailer(other, b.fetcher).send({ to: 'a@b.ma', subject: 'Sujet', text: 'T', template: t });
    expect(b.calls[0]!.body.textContent).toBe('T');
    expect(b.calls[0]!.body.templateId).toBeUndefined();
    // a message with no template at all is unchanged even when ids are configured
    const c = stub();
    await httpMailer(withTemplates(), c.fetcher).send({ to: 'a@b.ma', subject: 'Sujet', text: 'T' });
    expect(c.calls[0]!.body.textContent).toBe('T');
  });

  it('a template Brevo refuses (400 / 404) is retried once as plain text; other failures are not', async () => {
    for (const refused of [400, 404]) {
      const s = stub(refused, 201);
      await httpMailer(withTemplates(), s.fetcher).send({ to: 'a@b.ma', subject: 'S', text: 'plain', template: t });
      expect(s.calls.map((c) => c.body.templateId !== undefined)).toEqual([true, false]);
      expect(s.calls[1]!.body.textContent).toBe('plain');
    }
    const down = stub(502, 201);
    await expect(httpMailer(withTemplates(), down.fetcher).send({ to: 'a@b.ma', subject: 'S', text: 'p', template: t })).rejects.toThrow('mail_send_status:502');
    expect(down.calls).toHaveLength(1);
    const both = stub(400, 400);
    await expect(httpMailer(withTemplates(), both.fetcher).send({ to: 'a@b.ma', subject: 'S', text: 'p', template: t })).rejects.toThrow('mail_send_status:400');
    expect(both.calls).toHaveLength(2);
    // no answer: it may have left, never sent twice
    let n = 0;
    const boom: Fetcher = async () => {
      n += 1;
      throw new Error('ECONNRESET');
    };
    await expect(httpMailer(withTemplates(), boom).send({ to: 'a@b.ma', subject: 'S', text: 'p', template: t })).rejects.toThrow('mail_send_unknown');
    expect(n).toBe(1);
  });

  it('a form-encoded provider never gets a template (plain text only)', async () => {
    const p = providerFromEnv(
      'RECOVERY_EMAIL',
      { ...baseEnv, RECOVERY_EMAIL_FORMAT: 'form', RECOVERY_EMAIL_BODY: 'to={{to}}&subject={{subject}}&text={{text}}', MAIL_TEMPLATE_IDS: IDS },
      false,
    )!;
    let body = '';
    await httpMailer(p, async (_u, i) => {
      body = i.body;
      return { ok: true, status: 200, body: null };
    }).send({ to: 'a@b.ma', subject: 'S', text: 'plain', template: t });
    expect(body).toBe('to=a%40b.ma&subject=S&text=plain');
  });
});

describe('security set through the recovery sender (one path)', () => {
  const cases: { purpose: AuthCodePurpose; name: string; ids: [number, number]; withCode: boolean }[] = [
    { purpose: 'recovery', name: 'recovery-code', ids: [11, 12], withCode: true },
    { purpose: 'email_verify', name: 'email-confirm', ids: [21, 22], withCode: true },
    { purpose: 'password_reset', name: 'password-reset', ids: [31, 32], withCode: true },
    { purpose: 'owner_transfer_requested', name: 'owner-transfer-requested', ids: [41, 42], withCode: false },
    { purpose: 'owner_transferred', name: 'owner-transferred', ids: [51, 52], withCode: false },
  ];

  it.each(cases)('$purpose: template path, FR and AR', async ({ purpose, name, ids, withCode }) => {
    for (const [i, lang] of (['fr', 'ar'] as const).entries()) {
      expect(authTemplate('123456', purpose, lang)).toEqual({ name, lang, params: withCode ? { CODE: '123456' } : {} });
      const s = stub();
      const sender = httpRecoverySender({ sms: null, email: withTemplates() }, s.fetcher)!;
      await sender.send({ channel: 'email', to: 'owner@exemple.ma', code: '123456', lang, purpose });
      const b = s.calls[0]!.body;
      expect(b.templateId).toBe(ids[i]);
      expect(b.params).toEqual(withCode ? { CODE: '123456' } : {});
      expect(b.to).toEqual([{ email: 'owner@exemple.ma' }]);
      expect(b.textContent).toBeUndefined();
      expect(b.subject).not.toMatch(/[\r\n]/);
      expect(s.calls[0]!.headers['api-key']).toBe('test-key-not-real');
      // the transfer mails are one language per template (plain text stays bilingual)
      if (!withCode) expect(/[؀-ۿ]/.test(b.subject)).toBe(lang === 'ar');
    }
  });

  it.each(cases)('$purpose: fallback path is today\'s plain text', async ({ purpose }) => {
    // 1. no ids configured
    const a = stub();
    await httpRecoverySender({ sms: null, email: plainOnly() }, a.fetcher)!.send({ channel: 'email', to: 'o@e.ma', code: '654321', lang: 'ar', purpose });
    expect(a.calls[0]!.body.templateId).toBeUndefined();
    expect(a.calls[0]!.body.textContent).toBe(authCodeText('654321', purpose, 'ar'));
    expect(a.calls[0]!.body.subject).toBe(authCodeSubject(purpose, 'ar'));
    // 2. Brevo refuses the template: the text goes out in a second call, the code is not lost
    const b = stub(404, 201);
    await httpRecoverySender({ sms: null, email: withTemplates() }, b.fetcher)!.send({ channel: 'email', to: 'o@e.ma', code: '654321', lang: 'fr', purpose });
    expect(b.calls).toHaveLength(2);
    expect(b.calls[1]!.body.textContent).toBe(authCodeText('654321', purpose, 'fr'));
    // 3. any other refusal is the failure, sent once
    const c = stub(500);
    await expect(httpRecoverySender({ sms: null, email: withTemplates() }, c.fetcher)!.send({ channel: 'email', to: 'o@e.ma', code: '1', purpose })).rejects.toThrow('recovery_send_status:500');
    expect(c.calls).toHaveLength(1);
  });

  it('a default-language message (no lang) uses the French template; SMS never uses a template', async () => {
    const s = stub();
    await httpRecoverySender({ sms: null, email: withTemplates() }, s.fetcher)!.send({ channel: 'email', to: 'o@e.ma', code: '111111' });
    expect(s.calls[0]!.body.templateId).toBe(11);
    const sms = providerFromEnv(
      'RECOVERY_SMS',
      { RECOVERY_SMS_URL: 'https://sms.example/send', RECOVERY_SMS_KEY: 'k', MAIL_TEMPLATE_IDS: IDS },
      false,
    )!;
    expect(sms.templates).toBeUndefined();
    const q = stub();
    await httpRecoverySender({ sms, email: withTemplates() }, q.fetcher)!.send({ channel: 'sms', to: '+212600000000', code: '222222' });
    expect(q.calls[0]!.body).toEqual({ to: '+212600000000', text: authCodeText('222222') });
  });
});

describe('engagement set: params built from the data of the text renderers', () => {
  const m1 = {
    company: 'BTP Atlas & Fils',
    person: 'Amina <b>',
    notices: [
      { reference: 'AO-1', object: 'Voirie "A"', buyer: 'Commune X', deadline: '2026-12-20', score: 87, reasons: [], url: 'https://www.marchespublics.gov.ma/n/1' },
      { reference: 'AO-2', object: 'Réseau', buyer: 'Région Y', deadline: null, score: 60, reasons: [], url: '' },
    ],
    alerts: [
      { label: 'Voirie', newCount: 2 },
      { label: 'Eau', newCount: 0 },
    ],
    unsubUrl: 'https://mosaid.example/v1/public/mail-unsubscribe?t=a&lang=ar',
    lang: 'ar' as const,
  };

  it('m1 new-tenders-digest: exact param map; no deadline / no link = key absent; zero alerts hidden', () => {
    const t = m1Template(m1);
    expect(t).toEqual({
      name: 'new-tenders-digest',
      lang: 'ar',
      params: {
        PERSON_NAME: 'Amina <b>',
        COMPANY_NAME: 'BTP Atlas & Fils',
        NOTICES_COUNT: 2,
        NOTICES: [
          { reference: 'AO-1', object: 'Voirie "A"', buyer: 'Commune X', score: 87, deadline: '20/12/2026', url: 'https://www.marchespublics.gov.ma/n/1' },
          { reference: 'AO-2', object: 'Réseau', buyer: 'Région Y', score: 60 },
        ],
        MORE_COUNT: 0,
        ALERTS_COUNT: 1,
        ALERTS: [{ label: 'Voirie', new_count: 2 }],
        UNSUB_URL: m1.unsubUrl,
      },
    });
    const many = m1Template({ ...m1, notices: Array.from({ length: 30 }, (_, i) => ({ ...m1.notices[0]!, reference: `R${i}` })) });
    expect((many.params.NOTICES as unknown[]).length).toBe(25);
    expect(many.params.MORE_COUNT).toBe(5);
    expect(many.params.NOTICES_COUNT).toBe(30);
  });

  it('c1 client-payment-reminder: levels 1/2/3, amounts in MAD / درهم, 26 invoices = MORE_COUNT 1', () => {
    const inv = (i: number) => ({ number: `F-${i}`, due: '2026-11-01', openCentimes: '150000', overdueDays: 20 });
    for (const level of [1, 2, 3] as const) {
      const t = c1Template({ company: 'Atlas', customer: 'Client', level, invoices: [inv(1), inv(2)], unsubUrl: 'https://u', lang: 'fr' });
      expect(t.params).toMatchObject({
        COMPANY_NAME: 'Atlas',
        CUSTOMER_NAME: 'Client',
        LEVEL: String(level),
        TOTAL_DUE: '3 000,00 MAD',
        MORE_COUNT: 0,
        UNSUB_URL: 'https://u',
        INVOICES: [
          { number: 'F-1', due: '01/11/2026', days_late: 20, open: '1 500,00 MAD' },
          { number: 'F-2', due: '01/11/2026', days_late: 20, open: '1 500,00 MAD' },
        ],
      });
    }
    const ar = c1Template({ company: 'Atlas', customer: 'Client', level: 1, invoices: [inv(1)], unsubUrl: 'https://u', lang: 'ar' });
    expect(ar.lang).toBe('ar');
    expect(ar.params.TOTAL_DUE).toBe('1 500,00 درهم');
    const big = c1Template({ company: 'A', customer: 'C', level: 1, invoices: Array.from({ length: 26 }, (_, i) => inv(i)), unsubUrl: 'u' });
    expect((big.params.INVOICES as unknown[]).length).toBe(25);
    expect(big.params.MORE_COUNT).toBe(1);
  });

  it('collection: DH amounts, no LEVEL, no UNSUB_URL, ATTACHED only with attachments', () => {
    const invoices = [{ number: 'F-9', dueDate: '2026-10-15', openCentimes: 250050, daysLate: 31 }];
    const t = collectionTemplate({ companyName: 'Atlas', customerName: 'Client', invoices, lang: 'fr', attached: true });
    expect(t).toEqual({
      name: 'client-payment-reminder',
      lang: 'fr',
      params: {
        COMPANY_NAME: 'Atlas',
        CUSTOMER_NAME: 'Client',
        INVOICES: [{ number: 'F-9', due: '15/10/2026', days_late: 31, open: '2 500,50 DH' }],
        TOTAL_DUE: '2 500,50 DH',
        MORE_COUNT: 0,
        ATTACHED: true,
      },
    });
    const none = collectionTemplate({ companyName: 'A', customerName: 'C', invoices, lang: 'ar', attached: false });
    expect(none.params).not.toHaveProperty('ATTACHED');
    expect(none.params).not.toHaveProperty('LEVEL');
    expect(none.params).not.toHaveProperty('UNSUB_URL');
    expect(none.params.TOTAL_DUE).toBe('2 500,50 درهم');
  });

  it('m1 and c1 through the mailer: template path and plain-text fallback with the real renderers', async () => {
    const c1 = {
      company: 'Atlas',
      customer: 'Client',
      level: 2 as const,
      invoices: [{ number: 'F-1', due: '2026-11-01', openCentimes: '10000', overdueDays: 5 }],
      unsubUrl: 'https://mosaid.example/u?t=1',
      lang: 'fr' as const,
    };
    for (const [render, tpl, id] of [
      [renderM1(m1), m1Template(m1), 62],
      [renderC1(c1), c1Template(c1), 71],
    ] as const) {
      const on = stub();
      await httpMailer(withTemplates(), on.fetcher).send({ to: 'x@y.ma', subject: render.subject, text: render.text, template: tpl });
      expect(on.calls[0]!.body.templateId).toBe(id);
      expect(on.calls[0]!.body.subject).toBe(render.subject);
      const off = stub();
      await httpMailer(plainOnly(), off.fetcher).send({ to: 'x@y.ma', subject: render.subject, text: render.text, template: tpl });
      expect(off.calls[0]!.body.textContent).toBe(render.text);
      expect(off.calls[0]!.body.templateId).toBeUndefined();
    }
  });
});

describe('review fixes (QA #370)', () => {
  afterEach(() => vi.restoreAllMocks());
  const t: MailTemplate = { name: 'client-payment-reminder', lang: 'fr', params: { COMPANY_NAME: 'Atlas' } };

  it('a refused template is reported with its name and status only, then plain text goes out (mailer)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const s = stub(404, 201);
    await httpMailer(withTemplates(), s.fetcher).send({ to: 'secret@exemple.ma', subject: 'S', text: 'plain-secret-text', template: { ...t, params: { COMPANY_NAME: 'Atlas-private' } } });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('mail_template_refused:404:client-payment-reminder');
    expect(String(warn.mock.calls[0])).not.toMatch(/secret|Atlas-private|@/);
    // no report on success, and none on a plain failure
    warn.mockClear();
    await httpMailer(withTemplates(), stub(201).fetcher).send({ to: 'a@b.ma', subject: 'S', text: 'p', template: t });
    await expect(httpMailer(withTemplates(), stub(500).fetcher).send({ to: 'a@b.ma', subject: 'S', text: 'p', template: t })).rejects.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it('a refused template is reported with its name and status only, never the code (recovery sender)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const s = stub(400, 201);
    await httpRecoverySender({ sms: null, email: withTemplates() }, s.fetcher)!.send({ channel: 'email', to: 'o@e.ma', code: '987654', lang: 'ar', purpose: 'password_reset' });
    expect(warn).toHaveBeenCalledWith('mail_template_refused:400:password-reset');
    expect(String(warn.mock.calls[0])).not.toMatch(/987654|o@e\.ma/);
    expect(s.calls).toHaveLength(2);
  });

  it('the tender link reaches the template only as http(s); javascript: / data: / junk is dropped', () => {
    const notice = (url: string) => ({ reference: 'R', object: 'O', buyer: 'B', deadline: null, score: 1, reasons: [], url });
    const urls = ['https://www.marchespublics.gov.ma/n/1', 'http://x.ma/n', 'javascript:alert(1)', ' JAVASCRIPT:alert(1)', 'data:text/html,<b>', '//evil.example/x', 'ftp://x', 'marchespublics.gov.ma'];
    const tpl = m1Template({ company: 'C', person: 'P', notices: urls.map(notice), alerts: [], unsubUrl: 'https://u', lang: 'fr' });
    const got = (tpl.params.NOTICES as { url?: string }[]).map((n) => n.url);
    expect(got).toEqual(['https://www.marchespublics.gov.ma/n/1', 'http://x.ma/n', undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  it('{{ }} and {% %} from a name cannot reach the subject or the sender name (Brevo renders them)', async () => {
    const s = stub();
    await httpMailer(withTemplates(), s.fetcher).send({
      to: 'a@b.ma',
      subject: 'Rappel - {{ params.X }}{% if 1 %}',
      text: 'p',
      template: t,
      fromName: '{{ contact.EMAIL }} SARL',
    });
    expect(s.calls[0]!.body.subject).not.toMatch(/\{\{|\}\}|\{%|%\}/);
    expect(s.calls[0]!.body.sender.name).not.toMatch(/\{\{|\}\}|\{%|%\}/);
    expect(s.calls[0]!.body.sender.name).toContain('SARL');
    const only = stub();
    await httpMailer(withTemplates(), only.fetcher).send({ to: 'a@b.ma', subject: 's', text: 'p', template: t, fromName: '{{}}' });
    expect(only.calls[0]!.body.sender.name).toBe('Mosaid');
  });

  it('MAIL_TEMPLATE_IDS="" (the compose default) = no templates: config, mailer and plain text unchanged', async () => {
    const cfg = loadConfig({ ...BASE, ...baseEnv, MAIL_TEMPLATE_IDS: '' });
    expect(cfg.recovery?.email).not.toBeNull();
    expect(cfg.recovery?.email?.templates).toBeUndefined();
    const s = stub();
    await httpMailer(cfg.recovery!.email, s.fetcher).send({ to: 'a@b.ma', subject: 'S', text: 'plain', template: t });
    expect(s.calls[0]!.body.textContent).toBe('plain');
    expect(s.calls[0]!.body.templateId).toBeUndefined();
  });
});
