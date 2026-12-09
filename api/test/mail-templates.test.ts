// French text of the automatic e-mails (design 2026-11-20 §2; plan Task 2). Draft wording for Ali.
import { describe, expect, it } from 'vitest';
import { formatDay, formatMad, renderC1, renderC2, renderC3, renderI1, renderInstrumentDue, renderM1, renderM2 } from '../src/mail/templates.js';

const unsubUrl = 'https://mosaid.example/mail/unsubscribe?t=abc';
const inv = (n: number) => ({ number: `FAC-2026-${String(n).padStart(4, '0')}`, due: '2026-10-01', openCentimes: '123450', overdueDays: 46 });

describe('formatting', () => {
  it('money in MAD with a space every three digits and a decimal comma', () => {
    expect(formatMad('123450')).toBe('1 234,50 MAD');
    expect(formatMad(5)).toBe('0,05 MAD');
    expect(formatMad('100000000')).toBe('1 000 000,00 MAD');
  });
  it('a day as DD/MM/YYYY', () => {
    expect(formatDay('2026-11-16')).toBe('16/11/2026');
  });
});

describe('C1 payment reminder', () => {
  const base = { company: 'BTP Atlas SARL', customer: 'Client Inventé', level: 1 as const, invoices: [inv(1)], unsubUrl };

  it('lists at most 25 invoices, then "et N autres"', () => {
    const r = renderC1({ ...base, invoices: Array.from({ length: 40 }, (_, i) => inv(i + 1)) });
    expect(r.text.match(/FAC-2026-\d{4}/g)).toHaveLength(25);
    expect(r.text).toContain('et 15 autres');
  });
  it('three levels, three subjects; the third says it is the last reminder', () => {
    const s = ([1, 2, 3] as const).map((level) => renderC1({ ...base, level }).subject);
    expect(new Set(s).size).toBe(3);
    expect(s[2]!.toLowerCase()).toContain('dernier rappel');
  });
  it('ends with the unsubscribe line', () => {
    const lines = renderC1(base).text.trimEnd().split('\n');
    expect(lines[lines.length - 1]).toContain(unsubUrl);
    expect(renderC1(base).text).toContain('ne plus recevoir');
  });
  it('a name with a line break or a template marker stays on one subject line, as plain text', () => {
    const r = renderC1({ ...base, company: 'A\r\nBcc: x@y.z', customer: '{{text}}' });
    expect(r.subject).not.toMatch(/[\r\n]/);
    expect(r.text).toContain('{{text}}');
  });
  it('shows only the invoices it was given (and the amounts)', () => {
    const r = renderC1(base);
    expect(r.text.match(/FAC-\d{4}-\d{4}/g)).toEqual(['FAC-2026-0001']);
    expect(r.text).toContain('1 234,50 MAD');
    expect(r.text).toContain('01/10/2026');
  });
});

describe('the other e-mails', () => {
  it('C2 follow-up and the expiry reminder differ', () => {
    const q = { company: 'BTP Atlas SARL', customer: 'Client Inventé', quoteNumber: 'DEV-2026-0007', quoteDate: '2026-11-02', validUntil: '2026-11-30', totalCentimes: '5000000', unsubUrl };
    const d7 = renderC2({ ...q, step: 'd7' });
    const exp = renderC2({ ...q, step: 'exp' });
    expect(d7.subject).not.toBe(exp.subject);
    expect(exp.text).toContain('30/11/2026');
    expect(d7.text).toContain('50 000,00 MAD');
    expect(d7.text).toContain(unsubUrl);
  });
  it('C3 statement: invoices, payments, balance, month', () => {
    const r = renderC3({
      company: 'BTP Atlas SARL', customer: 'Client Inventé', month: '2026-10',
      invoices: [{ number: 'FAC-2026-0001', date: '2026-10-03', due: '2026-11-02', totalCentimes: '200000', openCentimes: '50000' }],
      payments: [{ date: '2026-10-20', amountCentimes: '150000' }], balanceCentimes: '50000', unsubUrl,
    });
    expect(r.subject).toContain('octobre 2026');
    expect(r.text).toContain('FAC-2026-0001');
    expect(r.text).toContain('1 500,00 MAD');
    expect(r.text).toContain('500,00 MAD');
    expect(r.text).toContain(unsubUrl);
  });
  it('I1 owner summary counts what needs a person', () => {
    const r = renderI1({
      company: 'BTP Atlas SARL', day: '2026-11-17', overdue: [{ customer: 'Client Inventé', openCentimes: '123450', maxDays: 46 }],
      noEmailOwing: 2, optedOutOwing: { count: 1, openCentimes: '9900' }, maxReached: 1, sentYesterday: { c1_reminder: 3 }, failed: 1, unknown: 0, queued: 4, capped: true, unsubUrl,
    });
    expect(r.text).toContain('déjà reçu 3 rappels sans payer');
    expect(r.text).toContain('Client Inventé');
    expect(r.text).toMatch(/2 clients? .*sans e-mail/);
    expect(r.text).toContain('99,00 MAD');
    expect(r.text).toContain('plafond');
  });
  it('M1 lists at most 25 notices with score and link; M2 lists deadlines', () => {
    const n = (i: number) => ({ reference: `AO-${i}/2026`, object: 'Travaux de voirie', buyer: 'Commune inventée', deadline: '2026-11-25', score: 80, reasons: ['nature'], url: `https://www.marchespublics.gov.ma/x${i}` });
    const m1 = renderM1({ company: 'BTP Atlas SARL', person: 'Personne Test', notices: Array.from({ length: 30 }, (_, i) => n(i)), alerts: [{ label: 'Voirie Rabat', newCount: 2 }], unsubUrl });
    expect(m1.text.match(/AO-\d+\/2026/g)).toHaveLength(25);
    expect(m1.text).toContain('et 5 autres');
    expect(m1.text).toContain('80/100');
    expect(m1.text).toContain('Voirie Rabat');
    const m2 = renderM2({ company: 'BTP Atlas SARL', person: 'Personne Test', items: [{ reference: 'AO-1/2026', object: 'Voirie', buyer: 'Commune', deadline: '2026-11-19', url: 'https://www.marchespublics.gov.ma/x' }], unsubUrl });
    expect(m2.text).toContain('19/11/2026');
    expect(m2.text).toContain(unsubUrl);
  });
});

describe('cheque / LCN due-date reminders', () => {
  const items = [
    { direction: 'out' as const, kind: 'cheque' as const, number: '0009001', party: 'Fournisseur Test', amountCentimes: '1250000', dueDate: '2026-12-12', daysLeft: 0 },
    { direction: 'in' as const, kind: 'lcn' as const, number: 'LC-77', party: 'Client Test', amountCentimes: '480050', dueDate: '2026-12-15', daysLeft: 3 },
    { direction: 'in' as const, kind: 'cheque' as const, number: 'RC-1', party: 'Autre Client', amountCentimes: '9900', dueDate: '2026-12-19', daysLeft: 7 },
  ];
  const link = 'https://app.mosaid.example/a/comptabilite/portefeuille';
  it('FR: amount, number, beneficiary or drawer, due date, grouped by days left, with the link', () => {
    const r = renderInstrumentDue({ company: 'BTP Atlas SARL', person: 'Samir', items, link });
    expect(r.subject).toBe('Échéances de chèques et LCN : 3 - BTP Atlas SARL');
    expect(r.text).toContain("Aujourd'hui :");
    expect(r.text).toContain('Dans 3 jours :');
    expect(r.text).toContain('Dans 7 jours :');
    expect(r.text).toContain('- Chèque n° 0009001 à Fournisseur Test : 12 500,00 MAD, échéance le 12/12/2026');
    expect(r.text).toContain('- LCN n° LC-77 de Client Test : 4 800,50 MAD, échéance le 15/12/2026');
    expect(r.text).toContain('Émis (à provisionner) :');
    expect(r.text).toContain('Reçus (à encaisser) :');
    expect(r.text).toContain(link);
    expect(r.text.indexOf("Aujourd'hui")).toBeLessThan(r.text.indexOf('Dans 3 jours'));
    expect(r.text.indexOf('Dans 3 jours')).toBeLessThan(r.text.indexOf('Dans 7 jours'));
  });
  it('AR: Arabic text, Western digits, no link line when there is no link', () => {
    const r = renderInstrumentDue({ company: 'BTP Atlas SARL', person: 'سمير', items, link: '', lang: 'ar' });
    expect(r.subject).toBe('استحقاقات الشيكات وكمبيالات LCN: 3 - BTP Atlas SARL');
    expect(r.text).toContain('اليوم:');
    expect(r.text).toContain('بعد 3 أيام:');
    expect(r.text).toContain('بعد 7 أيام:');
    expect(r.text).toContain('شيك رقم 0009001 لفائدة Fournisseur Test : 12 500,00 درهم');
    expect(r.text).toContain('12/12/2026');
    expect(r.text).not.toMatch(/[\u0660-\u0669]/);
    expect(r.text).not.toContain('https://');
  });
  it('AR uses standard dual بعد يومين for daysLeft === 2, preserving 0 / 1 / 3+ (#511)', () => {
    const weekendItems = [
      { ...items[0]!, daysLeft: 0 },
      { ...items[0]!, number: '0009002', daysLeft: 1 },
      { ...items[0]!, number: '0009003', daysLeft: 2 },
      { ...items[1]!, daysLeft: 3 },
      { ...items[2]!, daysLeft: 7 },
    ];
    const ar = renderInstrumentDue({ company: 'BTP Atlas SARL', person: 'سمير', items: weekendItems, link: '', lang: 'ar' });
    expect(ar.text).toContain('اليوم:');
    expect(ar.text).toContain('غداً:');
    expect(ar.text).toContain('بعد يومين:');
    expect(ar.text).not.toContain('بعد 2 أيام');
    expect(ar.text).toContain('بعد 3 أيام:');
    expect(ar.text).toContain('بعد 7 أيام:');
    expect(ar.text.indexOf('غداً:')).toBeLessThan(ar.text.indexOf('بعد يومين:'));
    expect(ar.text.indexOf('بعد يومين:')).toBeLessThan(ar.text.indexOf('بعد 3 أيام:'));
    const fr = renderInstrumentDue({ company: 'BTP Atlas SARL', person: 'Samir', items: weekendItems, link: '', lang: 'fr' });
    expect(fr.text).toContain("Aujourd'hui :");
    expect(fr.text).toContain('Demain :');
    expect(fr.text).toContain('Dans 2 jours :');
    expect(fr.text).toContain('Dans 3 jours :');
  });
  it('a name can never add a line, and a long list is cut at 25 per group', () => {
    const r = renderInstrumentDue({ company: 'Atlas\nSARL', person: 'Samir', items: [{ ...items[0]!, party: 'Faux\nBonjour' }], link: '' });
    expect(r.subject).not.toContain('\n');
    expect(r.text).toContain('à Faux Bonjour :');
    const many = Array.from({ length: 30 }, (_, i) => ({ ...items[1]!, number: `N${i}` }));
    const big = renderInstrumentDue({ company: 'Atlas', person: 'Samir', items: many, link: '' });
    expect(big.text.match(/- LCN n° N\d+/g)).toHaveLength(25);
    expect(big.text).toContain('et 5 autres');
  });
});
