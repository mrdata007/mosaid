// Parity tests for Arabic ('ar') automatic e-mails, auth code e-mails, and unsubscribe page.
// Verifies every French template has an Arabic counterpart with identical dynamic values,
// Western digits (0-9), valid Moroccan Business MSA, and French staying the default when lang is omitted.
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { authCodeSubject, authCodeText, httpRecoverySender, providerFromEnv, recoveryText, type Fetcher } from '../src/auth/recovery-http.js';
import { requestMailLang, type AuthCodePurpose } from '../src/auth/recovery.js';
import {
  formatDay,
  formatMad,
  formatMonth,
  MAX_LINES,
  renderC1,
  renderC2,
  renderC3,
  renderI1,
  renderM1,
  renderM2,
} from '../src/mail/templates.js';
import { signToken, type UnsubTarget } from '../src/mail/unsub.js';
import { MAIL_UNSUB_ROUTE, registerMailUnsubscribeRoute } from '../src/public/mail-unsubscribe.js';

const ARABIC_RE = /[\u0600-\u06FF]/;
const ARABIC_INDIC_DIGITS_RE = /[\u0660-\u0669\u06F0-\u06F9]/;
const unsubUrl = 'https://mosaid.example/v1/public/mail-unsubscribe?t=abc&lang=ar';

function expectValidArabic(subject: string, text: string, frSubject: string, frText: string) {
  expect(subject.trim().length).toBeGreaterThan(0);
  expect(text.trim().length).toBeGreaterThan(0);
  expect(subject).not.toMatch(/[\r\n]/);
  expect(subject).toMatch(ARABIC_RE);
  expect(text).toMatch(ARABIC_RE);
  expect(subject).not.toMatch(ARABIC_INDIC_DIGITS_RE);
  expect(text).not.toMatch(ARABIC_INDIC_DIGITS_RE);
  expect(subject).not.toBe(frSubject);
  expect(text).not.toBe(frText);
}

describe('formatting helpers (fr default vs ar)', () => {
  it('formatMad keeps MAD as default and uses درهم with Western digits in Arabic', () => {
    expect(formatMad('123450')).toBe('1 234,50 MAD');
    expect(formatMad('123450', 'fr')).toBe('1 234,50 MAD');
    expect(formatMad('123450', 'ar')).toBe('1 234,50 درهم');
    expect(formatMad('-500', 'ar')).toBe('-5,00 درهم');
    expect(formatMad('100000000', 'ar')).toBe('1 000 000,00 درهم');
    expect(formatMad('123450', 'ar')).not.toMatch(ARABIC_INDIC_DIGITS_RE);
  });

  it('formatMonth covers all 12 Moroccan Arabic months with Western year digits', () => {
    for (let m = 1; m <= 12; m += 1) {
      const ym = `2026-${String(m).padStart(2, '0')}`;
      const fr = formatMonth(ym);
      const ar = formatMonth(ym, 'ar');
      expect(formatMonth(ym, 'fr')).toBe(fr);
      expect(ar).toMatch(ARABIC_RE);
      expect(ar).toContain('2026');
      expect(ar).not.toMatch(ARABIC_INDIC_DIGITS_RE);
      expect(ar).not.toBe(fr);
    }
    expect(formatMonth('2026-07', 'ar')).toBe('يوليوز 2026');
    expect(formatMonth('2026-08', 'ar')).toBe('غشت 2026');
    expect(formatMonth('2026-10', 'ar')).toBe('أكتوبر 2026');
    expect(formatMonth('2026-12', 'ar')).toBe('دجنبر 2026');
  });

  it('formatDay stays DD/MM/YYYY with Western digits', () => {
    expect(formatDay('2026-11-16')).toBe('16/11/2026');
  });
});

describe('automatic e-mail templates FR <-> AR parity', () => {
  it('C1 payment reminder: all 3 levels, dynamic values, capping, Solde antérieur, default FR', () => {
    const base = {
      company: 'BTP Atlas SARL',
      customer: 'Entreprise Benali',
      invoices: [
        { number: 'FAC-2026-0011', due: '2026-10-01', openCentimes: '123450', overdueDays: 46 },
        { number: 'Solde antérieur', due: '2026-09-15', openCentimes: '50000', overdueDays: 62 },
      ],
      unsubUrl,
    };
    const arSubjects: string[] = [];
    for (const level of [1, 2, 3] as const) {
      const def = renderC1({ ...base, level });
      const fr = renderC1({ ...base, level, lang: 'fr' });
      const ar = renderC1({ ...base, level, lang: 'ar' });
      expect(def).toEqual(fr);
      expectValidArabic(ar.subject, ar.text, fr.subject, fr.text);
      arSubjects.push(ar.subject);
      for (const token of ['BTP Atlas SARL', 'Entreprise Benali', 'FAC-2026-0011', '1 234,50', '01/10/2026', '46', '1 734,50', unsubUrl]) {
        expect(ar.text).toContain(token);
      }
      expect(ar.text).toContain('رصيد افتتاحي');
      expect(ar.text).toContain('درهم');
    }
    expect(new Set(arSubjects).size).toBe(3);

    // Capping at MAX_LINES (25)
    const many = Array.from({ length: 30 }, (_, idx) => ({
      number: `FAC-2026-${String(idx + 1).padStart(4, '0')}`,
      due: '2026-10-01',
      openCentimes: '10000',
      overdueDays: 10,
    }));
    const cappedAr = renderC1({ ...base, level: 1, invoices: many, lang: 'ar' });
    expect(cappedAr.text.match(/FAC-2026-\d{4}/g)).toHaveLength(MAX_LINES);
    expect(cappedAr.text).toContain('و 5 أخرى');

    // Header injection guard in AR
    const safe = renderC1({ ...base, level: 1, company: 'A\r\nBcc: x@y.z', lang: 'ar' });
    expect(safe.subject).not.toMatch(/[\r\n]/);
  });

  it('C2 quote follow-up: both steps (d7 and exp), TTC wording, default FR', () => {
    const base = {
      company: 'BTP Atlas SARL',
      customer: 'Client Test',
      quoteNumber: 'DEV-2026-0007',
      quoteDate: '2026-11-02',
      validUntil: '2026-11-30',
      totalCentimes: '5000000',
      unsubUrl,
    };
    const d7Def = renderC2({ ...base, step: 'd7' });
    const d7Fr = renderC2({ ...base, step: 'd7', lang: 'fr' });
    const d7Ar = renderC2({ ...base, step: 'd7', lang: 'ar' });
    expect(d7Def).toEqual(d7Fr);
    expectValidArabic(d7Ar.subject, d7Ar.text, d7Fr.subject, d7Fr.text);
    for (const token of ['BTP Atlas SARL', 'Client Test', 'DEV-2026-0007', '02/11/2026', '50 000,00 درهم', 'TTC', unsubUrl]) {
      expect(d7Ar.text).toContain(token);
    }

    const expDef = renderC2({ ...base, step: 'exp' });
    const expFr = renderC2({ ...base, step: 'exp', lang: 'fr' });
    const expAr = renderC2({ ...base, step: 'exp', lang: 'ar' });
    expect(expDef).toEqual(expFr);
    expectValidArabic(expAr.subject, expAr.text, expFr.subject, expFr.text);
    expect(expAr.subject).not.toBe(d7Ar.subject);
    for (const token of ['DEV-2026-0007', '30/11/2026', '50 000,00 درهم', unsubUrl]) {
      expect(expAr.text).toContain(token);
    }
  });

  it('C3 monthly statement: invoices, payments, balance, empty lists, default FR', () => {
    const input = {
      company: 'BTP Atlas SARL',
      customer: 'Client Test',
      month: '2026-10',
      invoices: [{ number: 'FAC-2026-0001', date: '2026-10-03', due: '2026-11-02', totalCentimes: '200000', openCentimes: '50000' }],
      payments: [{ date: '2026-10-20', amountCentimes: '150000' }],
      balanceCentimes: '50000',
      unsubUrl,
    };
    const def = renderC3(input);
    const fr = renderC3({ ...input, lang: 'fr' });
    const ar = renderC3({ ...input, lang: 'ar' });
    expect(def).toEqual(fr);
    expectValidArabic(ar.subject, ar.text, fr.subject, fr.text);
    expect(ar.subject).toContain('أكتوبر 2026');
    for (const token of ['BTP Atlas SARL', 'Client Test', 'FAC-2026-0001', '03/10/2026', '02/11/2026', '2 000,00 درهم', '1 500,00 درهم', '500,00 درهم', unsubUrl]) {
      expect(ar.text).toContain(token);
    }

    const emptyAr = renderC3({ ...input, invoices: [], payments: [], balanceCentimes: '0', lang: 'ar' });
    expect(emptyAr.text).toContain('لا توجد فواتير');
    expect(emptyAr.text).toContain('لا توجد أداءات');
  });

  it('I1 owner summary: all 6 kind labels, overdue, attention flags, default FR', () => {
    const input = {
      company: 'BTP Atlas SARL',
      day: '2026-11-17',
      overdue: [{ customer: 'Client Retard', openCentimes: '123450', maxDays: 46 }],
      noEmailOwing: 2,
      optedOutOwing: { count: 1, openCentimes: '9900' },
      maxReached: 1,
      sentYesterday: {
        c1_reminder: 3,
        c2_quote: 2,
        c3_statement: 1,
        m1_new: 4,
        m2_deadlines: 1,
        i1_owner: 1,
      },
      failed: 1,
      unknown: 2,
      queued: 4,
      capped: true,
      unsubUrl,
    };
    const def = renderI1(input);
    const fr = renderI1({ ...input, lang: 'fr' });
    const ar = renderI1({ ...input, lang: 'ar' });
    expect(def).toEqual(fr);
    expectValidArabic(ar.subject, ar.text, fr.subject, fr.text);
    expect(ar.subject).toContain('17/11/2026');
    for (const token of [
      'Client Retard',
      '1 234,50 درهم',
      '46',
      '99,00 درهم',
      'تذكيرات بالأداء',
      'متابعات عروض الأثمان',
      'كشوفات الحساب',
      'ملخصات الصفقات العمومية',
      'آجال الصفقات العمومية',
      'ملخصات يومية',
      unsubUrl,
    ]) {
      expect(ar.text).toContain(token);
    }
  });

  it('M1 Marchés new notices & saved searches: notices, capping, alerts, default FR', () => {
    const input = {
      company: 'BTP Atlas SARL',
      person: 'Karim',
      notices: [
        {
          reference: 'AO-12/2026',
          object: 'Travaux de voirie',
          buyer: 'Commune de Rabat',
          deadline: '2026-11-25',
          score: 84,
          reasons: ['nature'],
          url: 'https://www.marchespublics.gov.ma/x12',
        },
      ],
      alerts: [{ label: 'Voirie Rabat', newCount: 3 }],
      unsubUrl,
    };
    const def = renderM1(input);
    const fr = renderM1({ ...input, lang: 'fr' });
    const ar = renderM1({ ...input, lang: 'ar' });
    expect(def).toEqual(fr);
    expectValidArabic(ar.subject, ar.text, fr.subject, fr.text);
    expect(ar.subject).toContain('الصفقات العمومية');
    for (const token of ['Karim', 'AO-12/2026', '84/100', 'Travaux de voirie', 'Commune de Rabat', '25/11/2026', 'https://www.marchespublics.gov.ma/x12', 'Voirie Rabat', '3', unsubUrl]) {
      expect(ar.text).toContain(token);
    }
  });

  it('M2 Marchés deadlines this week: items, empty list, default FR', () => {
    const input = {
      company: 'BTP Atlas SARL',
      person: 'Karim',
      items: [
        {
          reference: 'AO-1/2026',
          object: 'Travaux VRD',
          buyer: 'Commune',
          deadline: '2026-11-19',
          url: 'https://www.marchespublics.gov.ma/x1',
        },
      ],
      unsubUrl,
    };
    const def = renderM2(input);
    const fr = renderM2({ ...input, lang: 'fr' });
    const ar = renderM2({ ...input, lang: 'ar' });
    expect(def).toEqual(fr);
    expectValidArabic(ar.subject, ar.text, fr.subject, fr.text);
    expect(ar.subject).toContain('الصفقات العمومية');
    for (const token of ['Karim', '19/11/2026', 'AO-1/2026', 'Travaux VRD', 'Commune', 'https://www.marchespublics.gov.ma/x1', unsubUrl]) {
      expect(ar.text).toContain(token);
    }

    const emptyAr = renderM2({ ...input, items: [], lang: 'ar' });
    expect(emptyAr.text).toContain('لا يوجد');
  });
});

describe('auth code e-mails (recovery, email_verify, password_reset) FR <-> AR parity', () => {
  const purposes: AuthCodePurpose[] = ['recovery', 'email_verify', 'password_reset'];

  it('every auth code purpose has distinct FR and AR subjects and bodies with the code and 10-minute expiry', () => {
    const arSubjects = new Set<string>();
    const frSubjects = new Set<string>();
    for (const purpose of purposes) {
      const frSubject = authCodeSubject(purpose, 'fr');
      const arSubject = authCodeSubject(purpose, 'ar');
      const frText = authCodeText('482913', purpose, 'fr');
      const arText = authCodeText('482913', purpose, 'ar');
      expectValidArabic(arSubject, arText, frSubject, frText);
      expect(frText).toContain('482913');
      expect(arText).toContain('482913');
      expect(arText).toContain('10');
      arSubjects.add(arSubject);
      frSubjects.add(frSubject);
    }
    expect(arSubjects.size).toBe(3);
    expect(frSubjects.size).toBe(3);
    // Default stays French recovery
    expect(authCodeSubject()).toBe(authCodeSubject('recovery', 'fr'));
    expect(recoveryText('482913')).toBe(authCodeText('482913', 'recovery', 'fr'));
    expect(recoveryText('482913', 'ar')).toBe(authCodeText('482913', 'recovery', 'ar'));
  });

  it('httpRecoverySender sends Arabic when lang="ar" and defaults to French when omitted', async () => {
    const email = providerFromEnv('RECOVERY_EMAIL', { RECOVERY_EMAIL_URL: 'https://mail.example.test/send', RECOVERY_EMAIL_KEY: 'k' }, false)!;
    const sent: { subject: string; text: string }[] = [];
    const fetcher: Fetcher = (_url, init) => {
      sent.push(JSON.parse(init.body) as { subject: string; text: string });
      return Promise.resolve({ ok: true, status: 200 });
    };
    const sender = httpRecoverySender({ sms: null, email }, fetcher)!;

    await sender.send({ channel: 'email', to: 'a@example.test', code: '112233' });
    await sender.send({ channel: 'email', to: 'a@example.test', code: '112233', lang: 'ar', purpose: 'password_reset' });
    await sender.send({ channel: 'email', to: 'a@example.test', code: '445566', lang: 'ar', purpose: 'email_verify' });

    expect(sent[0]!.subject).toBe('Mosaid : code de récupération');
    expect(sent[1]!.subject).toBe(authCodeSubject('password_reset', 'ar'));
    expect(sent[1]!.text).toContain('112233');
    expect(sent[1]!.text).toMatch(ARABIC_RE);
    expect(sent[2]!.subject).toBe(authCodeSubject('email_verify', 'ar'));
    expect(sent[2]!.text).toContain('445566');
    expect(sent[2]!.text).toMatch(ARABIC_RE);
  });

  it('requestMailLang resolves Accept-Language ar/ar-MA to ar and defaults to fr', () => {
    const fakeReq = (al?: string) => ({ headers: al ? { 'accept-language': al } : {} }) as unknown as FastifyRequest;
    expect(requestMailLang(fakeReq())).toBe('fr');
    expect(requestMailLang(fakeReq('fr-FR,fr;q=0.9,ar;q=0.8'))).toBe('fr');
    expect(requestMailLang(fakeReq('ar-MA,fr;q=0.8'))).toBe('ar');
    expect(requestMailLang(fakeReq('ar'))).toBe('ar');
  });
});

describe('public mail-unsubscribe page FR default vs AR', () => {
  const SECRET = 'x'.repeat(40);
  const target: UnsubTarget = { kind: 'customer', company: randomUUID(), id: randomUUID() };

  it('renders RTL Arabic confirmation and success pages when lang=ar or Accept-Language: ar-MA', async () => {
    const applied: UnsubTarget[] = [];
    const app = Fastify();
    await app.register(async (scope) =>
      registerMailUnsubscribeRoute(scope, {
        secret: SECRET,
        apply: async (p) => {
          applied.push(p);
        },
      }),
    );
    await app.ready();
    try {
      const t = signToken(target, SECRET);
      const getAr = await app.inject({ method: 'GET', url: `${MAIL_UNSUB_ROUTE}?t=${encodeURIComponent(t)}&lang=ar` });
      expect(getAr.statusCode).toBe(200);
      expect(getAr.body).toContain('<html lang="ar" dir="rtl">');
      expect(getAr.body).toContain('name="lang" value="ar"');
      expect(getAr.body).toMatch(ARABIC_RE);

      const getHeaderAr = await app.inject({
        method: 'GET',
        url: `${MAIL_UNSUB_ROUTE}?t=${encodeURIComponent(t)}`,
        headers: { 'accept-language': 'ar-MA,fr;q=0.8' },
      });
      expect(getHeaderAr.statusCode).toBe(200);
      expect(getHeaderAr.body).toContain('<html lang="ar" dir="rtl">');

      const postAr = await app.inject({
        method: 'POST',
        url: MAIL_UNSUB_ROUTE,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: `t=${encodeURIComponent(t)}&lang=ar`,
      });
      expect(postAr.statusCode).toBe(200);
      expect(postAr.body).toContain('<html lang="ar" dir="rtl">');
      expect(postAr.body).toMatch(ARABIC_RE);
      expect(applied).toEqual([target]);
    } finally {
      await app.close();
    }
  });
});
