// #444: the regular quote print in Arabic: right to left, Arabic labels, Western digits, money as before. No database:
// the language rule and the page are tested on plain data (the route half is in pdf.test.ts).
import { describe, expect, it } from 'vitest';
import { renderPdf, type PdfDoc } from '../src/pdf/render.js';
import { quoteLanguage, salesPdfDoc, type Header, type LegalAnswer } from '../src/pdf/routes.js';
import { pdfTextLayer } from './pdf-text.js';

const header: Header = {
  number: 1,
  year: 2026,
  status: 'sent',
  customerId: 'c1',
  customerName: 'عميل تجريبي R4',
  htCentimes: 24690,
  vatCentimes: 4938,
  ttcCentimes: 29628,
  quoteDate: '2026-12-06',
  validUntil: '2027-01-05',
  displayNumber: 'DV-2026-0001',
  lines: [{ description: 'مواد R4 20 متر', qty: '2.000', unitPriceCentimes: 12345, vatRateBp: 2000, htCentimes: 24690 }],
};
const legal: LegalAnswer = {
  companyName: 'R4 BTP',
  seller: { legal_name: 'R4 BTP SARL', ice: '001234567000089' },
  buyer: { legal_name: 'عميل تجريبي R4' },
  sellerSnapshot: null,
  buyerSnapshot: null,
};
const NOW = new Date('2026-12-06T10:00:00Z');
const make = (lang?: 'fr' | 'ar') => salesPdfDoc('quote', header, legal, NOW, lang).doc;

/** Where each Latin (Helvetica) text piece starts on the page: the x of the Tm before its TJ. Arabic pieces are skipped. */
function startsOf(bytes: Buffer): Map<string, number> {
  const out = new Map<string, number>();
  let x = 0;
  for (const m of bytes.toString('latin1').matchAll(/1 0 0 1 ([\d.]+) [\d.]+ Tm|\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
    if (m[1] !== undefined) x = Number(m[1]);
    else out.set([...m[2]!.matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1]!, 'hex').toString('latin1')).join(''), x);
  }
  return out;
}
/** A multi-word Arabic label is drawn word by word (visual order): it is on the page when each of its words is. */
const hasWords = (text: string, phrase: string) => phrase.split(/\s+/).every((w) => text.includes(w));

describe('which language a quote prints in', () => {
  it('Arabic customer wins; else the session; else French', () => {
    expect(quoteLanguage('ar', 'fr')).toBe('ar');
    expect(quoteLanguage('ar', null)).toBe('ar');
    expect(quoteLanguage('ar', 'ar')).toBe('ar');
    expect(quoteLanguage('fr', 'ar')).toBe('ar'); // 'fr' is the column default: it cannot beat the session
    expect(quoteLanguage(null, 'ar')).toBe('ar');
    expect(quoteLanguage('fr', 'fr')).toBe('fr');
    expect(quoteLanguage('fr', undefined)).toBe('fr');
    expect(quoteLanguage(undefined, undefined)).toBe('fr');
  });

  it('salesPdfDoc: Arabic title and date labels for a quote only; the other documents stay French', () => {
    const ar = make('ar');
    expect(ar.lang).toBe('ar');
    expect(ar.title).toBe('عرض أثمان');
    expect(ar.dates).toEqual([['التاريخ', '06/12/2026'], ['صالح إلى غاية', '05/01/2027']]);
    const fr = make();
    expect(fr.lang).toBeUndefined();
    expect(fr.title).toBe('Devis');
    expect(fr.dates[0]).toEqual(['Date', '06/12/2026']);
    const inv = salesPdfDoc('invoice', { ...header, status: 'posted', invoiceDate: '2026-12-06', dueDate: null }, legal, NOW, 'ar').doc;
    expect(inv.lang).toBeUndefined();
    expect(inv.title).toBe('Facture');
  });
});

describe('the quote page', () => {
  it('French page unchanged: French words, same bytes with or without lang fr', async () => {
    const a = await renderPdf(make());
    const b = await renderPdf({ ...make(), lang: 'fr' });
    expect(Buffer.compare(a, b)).toBe(0);
    const text = pdfTextLayer(a);
    for (const w of ['Devis DV-2026-0001', 'Désignation', 'Qté', 'Prix unitaire', 'TVA', 'Montant HT', 'Total HT', 'Total TTC']) expect(text).toContain(w);
  });

  it('Arabic page: Arabic headings and totals, no French labels, Western digits, money in the existing format', async () => {
    const bytes = await renderPdf(make('ar'));
    const text = pdfTextLayer(bytes);
    for (const w of ['عرض أثمان', 'البيان', 'الكمية', 'ثمن الوحدة', 'الضريبة', 'المبلغ دون ضريبة (HT)', 'المجموع شامل الضريبة (TTC)', 'التاريخ', 'صالح إلى غاية']) expect([w, hasWords(text, w)]).toEqual([w, true]);
    for (const w of ['Désignation', 'Qté', 'Prix unitaire', 'Total HT', 'Total TTC', "Valable jusqu'au"]) expect(text).not.toContain(w);
    for (const w of ['123,45', '246,90 DH', '49,38 DH', '296,28 DH', '20 %', '06/12/2026']) expect(text).toContain(w);
    expect(text).not.toMatch(/[٠-٩۰-۹]/);
    expect(bytes.toString('latin1')).toMatch(/IBMPlexSansArabic/);
  });

  it('Arabic page is mirrored: seller and designation at the right edge, amounts and the title block at the left', async () => {
    const latin = (lang?: 'fr' | 'ar'): PdfDoc => ({
      ...make(lang),
      seller: { name: 'Zeta SARL', lines: [] },
      buyer: { name: 'Kappa SA', lines: [] },
      lines: [{ description: 'Lambda', qty: '1', unitPriceCentimes: 100, vatRateBp: 2000, htCentimes: 100 }],
    });
    const fr = startsOf(await renderPdf(latin()));
    const ar = startsOf(await renderPdf(latin('ar')));
    // French: seller and designation start at the left margin, the amounts column is on the right.
    expect(fr.get('Zeta SARL')).toBe(40);
    expect(fr.get('Lambda')).toBe(40);
    expect(fr.get('1,00')!).toBeGreaterThan(450);
    // Arabic: seller and designation end at the right margin (they start far to the right), amounts sit at the left.
    expect(ar.get('Zeta SARL')!).toBeGreaterThan(400);
    expect(ar.get('Lambda')!).toBeGreaterThan(450);
    expect(ar.get('1,00')!).toBeLessThan(150);
    // The buyer block is at the page's left in Arabic (it is on the right in French).
    expect(fr.get('Kappa SA')!).toBeGreaterThan(400);
    expect(ar.get('Kappa SA')!).toBeLessThan(200);
  });

  it('Arabic draft and cancelled marks are Arabic', async () => {
    const draft: PdfDoc = { ...make('ar'), draft: true, number: null };
    expect(hasWords(pdfTextLayer(await renderPdf(draft)), 'مسودة بدون قيمة')).toBe(true);
    const cancelled: PdfDoc = { ...make('ar'), cancelled: true };
    const t = pdfTextLayer(await renderPdf(cancelled));
    expect(t).toContain('ملغى');
    expect(t).not.toContain('ANNULÉ');
  });
});
