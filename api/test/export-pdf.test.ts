import { inflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { column } from '../src/export/columns.js';
import { reportPdf } from '../src/export/pdf.js';

const stamp = {
  company: 'Atlas SARL',
  ice: '001234567000089',
  taxId: '0076',
  rc: '123',
  who: 'Salma',
  when: new Date('2026-11-25T10:00Z'),
  today: '2026-11-25',
};
function streams(pdf: Buffer) {
  const text = pdf.toString('latin1');
  const commands = [];
  for (const m of text.matchAll(/<<[^<>]*\/Filter \/FlateDecode[^<>]*>>\s*stream\r?\n/g)) {
    const start = m.index + m[0].length,
      end = text.indexOf('endstream', start);
    commands.push(inflateSync(pdf.subarray(start, end)).toString('latin1'));
  }
  return commands.join('\n');
}
it.each(['fr', 'ar'] as const)('wraps long partner names and numbers each A4 landscape page (%s)', async (lang) => {
  const rows = Array.from({ length: 80 }, (_, i) => ({
    partner: 'Établissements Atlas شركة الأطلس '.repeat(4) + i,
    amount: 1,
  }));
  const pdf = await reportPdf(
    {
      title: 'Balance âgée',
      period: '2026-11-25',
      columns: [column('partner', 'Client', 'الزبون'), column('amount', 'Montant', 'المبلغ', 'money')],
      rows,
      footerRows: [{ partner: lang === 'fr' ? 'Total' : 'المجموع', amount: 80 }],
    },
    'aged_customers',
    lang,
    stamp,
  );
  const doc = pdf.toString('latin1');
  const pages = [...doc.matchAll(/\/Type \/Page\b/g)].length;
  expect(pages).toBeGreaterThan(1);
  expect(doc).toContain('/MediaBox [0 0 841.89 595.28]');
  const digits = streams(pdf).replace(/>\s*-?[\d.]*\s*</g, '');
  expect(digits.includes(Buffer.from('0,80').toString('hex'))).toBe(true);
  for (let n = 1; n <= pages; n++)
    expect(digits.includes(Buffer.from(n + ' / ' + pages).toString('hex')), 'footer ' + n + ' / ' + pages).toBe(true);
});

// Relevé client: nine columns on portrait A4 used to give a `code` column the same weight as the others,
// so « FA-2026-0048 » was cut over two lines (« FA-2026-004 » / « 8 »).
it.each(['fr', 'ar'] as const)('keeps a document number on one line in the customer statement (%s)', async (lang) => {
  const number = 'FA-2026-0048';
  const long = 'BL-2026-123456789';
  const money = (id: string) => column(id, id, id, 'money');
  const pdf = await reportPdf(
    {
      title: 'Relevé client',
      period: '2026-01-01 – 2026-11-25',
      columns: [
        column('date', 'Date', 'التاريخ', 'date'),
        column('kind', 'Pièce', 'الوثيقة', 'text'),
        column('number', 'Numéro', 'الرقم', 'code'),
        column('method', 'Mode', 'الطريقة', 'enum'),
        column('instrumentNumber', 'Instrument', 'رقم السند', 'code'),
        column('dueDate', 'Échéance', 'تاريخ الاستحقاق', 'date'),
        money('debitCentimes'),
        money('creditCentimes'),
        money('balanceCentimes'),
      ],
      rows: [
        { date: '2026-03-01', kind: 'Facture', number, instrumentNumber: long, debitCentimes: 123456 },
        { date: '2026-03-02', kind: 'Facture', number: long, balanceCentimes: 5 },
      ],
      footerRows: [],
    },
    'customer_statement',
    lang,
    stamp,
  );
  const joined = streams(pdf).replace(/>\s*-?[\d.]*\s*</g, '');
  const hex = (s: string) => Buffer.from(s).toString('hex');
  expect(joined.includes(hex(number)), number + ' on one line').toBe(true);
  expect(joined.includes(hex(long)), long + ' on one line').toBe(true);
});
