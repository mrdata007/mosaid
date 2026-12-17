// #444: the regular quote print in Arabic: right to left, Arabic labels, Western digits, money as before. No database:
// the language rule and the page are tested on plain data (the route half is in pdf.test.ts).
import { describe, expect, it } from 'vitest';
import PDFDocument from 'pdfkit';
import { heightOf, visualRuns } from '../src/pdf/arabic.js';
import { PDF_WORDS, renderPdf, type PdfDoc } from '../src/pdf/render.js';
import { renderPdf as renderPdfBefore } from './fixtures/render-main.js';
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

describe('non-fiscal pro forma attachment', () => {
  it.each(['quote_proforma', 'order_proforma'] as const)('labels %s in both languages and prints a source reference only', (kind) => {
    const source = kind === 'quote_proforma' ? 'DV-2026-0010' : 'BC-2026-0010';
    for (const lang of ['fr', 'ar'] as const) {
      const { doc, posted } = salesPdfDoc(kind, { ...header, status: kind === 'quote_proforma' ? 'sent' : 'open', displayNumber: source }, legal, NOW, lang);
      expect(posted).toBe(false);
      expect(doc.title).toBe(lang === 'fr' ? 'FACTURE PRO FORMA' : 'فاتورة أولية');
      expect(doc.lang ?? 'fr').toBe(lang);
      expect(doc.number).toBeNull();
      expect(doc.dates.some(([, value]) => value === source)).toBe(true);
      expect(doc.vatBreakdown).toBeNull();
      expect(doc.totals).toEqual(make().totals);
    }
  });
});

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
  it('uses the stored price basis in both languages', async () => {
    for (const lang of ['fr', 'ar'] as const) {
      for (const pricesIncludeVat of [false, true]) {
        const doc = salesPdfDoc('quote', { ...header, pricesIncludeVat }, legal, NOW, lang).doc;
        const basis = pricesIncludeVat ? 'TTC' : 'HT';
        expect(doc.unitPriceBasis).toBe(basis);
        const layer = pdfTextLayer(await renderPdf(doc));
        expect(hasWords(layer, `${PDF_WORDS[lang].unitPrice} ${basis}`)).toBe(true);
      }
    }
  });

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
    // The buyer block is at the page's left in Arabic (French: left-aligned in the box at 320).
    expect(fr.get('Kappa SA')).toBe(320);
    expect(ar.get('Kappa SA')!).toBeLessThan(275); // inside the left box (40 to 275), against its inner edge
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

// The French page must not move by a single byte (a posted invoice's stored PDF is compared by hash).
describe('French page is byte-identical to the renderer before #444', () => {
  const addressed: LegalAnswer = {
    ...legal,
    seller: { legal_name: 'R4 BTP SARL', address: '12 rue des Orangers', city: 'Casablanca', ice: '001234567000089', phone: '0522000000' },
    buyer: { legal_name: 'Client Test SA', address: '5 avenue Hassan II', city: 'Rabat', ice: '009876543000012', phone: '0537000000' },
    sellerSnapshot: { legal_name: 'R4 BTP SARL', address: '12 rue des Orangers', city: 'Casablanca' },
    buyerSnapshot: { legal_name: 'Client Test SA', address: '5 avenue Hassan II', city: 'Rabat' },
  };
  const rich: Header = {
    ...header,
    customerName: 'Client Test SA',
    dueDate: '2027-01-15',
    invoiceDate: '2026-12-06',
    deliveryDate: '2026-12-06',
    returnDate: '2026-12-06',
    orderDate: '2026-12-06',
    deliveryNoteNumber: 'BL-2026-0001',
    paymentTermsText: '30 jours fin de mois',
    vatBreakdown: [{ vatRateBp: 2000, htCentimes: 24690, vatCentimes: 4938 }],
    lines: [
      { description: 'Table chêne', qty: '2.500', unitPriceCentimes: 12345, listPriceCentimes: 15000, discountBp: 1000, vatRateBp: 2000, htCentimes: 24690 },
      { description: 'Prestation exonérée', qty: '1', unitPriceCentimes: 5000, vatRateBp: 0, htCentimes: 5000, vatExemptionArticle: '92', vatExemptionNote: 'Exonération art. 92 CGI' },
    ],
  };
  const kinds = ['quote', 'invoice', 'delivery_note', 'order', 'delivery_return'] as const;
  for (const kind of kinds) {
    for (const status of ['draft', 'sent', 'posted', 'cancelled']) {
      for (const [label, l] of [['addressed', addressed], ['no address', legal]] as const) {
        it(`${kind} / ${status} / ${label}`, async () => {
          const { doc } = salesPdfDoc(kind, { ...rich, status, displayNumber: 'X-2026-0001' }, l, NOW);
          const [now, before] = await Promise.all([renderPdf(doc), renderPdfBefore(doc)]);
          expect(Buffer.compare(now, before)).toBe(0);
        });
      }
    }
  }
  it('a credit note with the VAT per rate', async () => {
    const { doc } = salesPdfDoc('invoice', { ...rich, kind: 'credit_note', status: 'posted', displayNumber: 'AV-1', corrects: { displayNumber: 'FA-1', invoiceDate: '2026-11-01' } }, addressed, NOW);
    expect(Buffer.compare(await renderPdf(doc), await renderPdfBefore(doc))).toBe(0);
  });
});

describe('Arabic legal lines and continuation pages (#457, #458)', () => {
  const full: LegalAnswer = {
    ...legal,
    seller: { legal_name: 'R4 BTP SARL', capital: '100 000 DH', ice: '001234567000089', if: '12345678', rc: '98765', rc_city: 'Casablanca', patente: '31000123', cnss: '5566778' },
    buyer: { legal_name: 'عميل تجريبي R4', ice: '009876543000012' },
  };
  it('Arabic quote: capital, ICE, IF, RC, professional tax and CNSS use Arabic labels, values unchanged, no French label', async () => {
    const text = pdfTextLayer(await renderPdf(salesPdfDoc('quote', header, full, NOW, 'ar').doc));
    for (const w of ['رأس المال', 'التعريف الموحد للمقاولة (ICE)', 'التعريف الضريبي (IF)', 'السجل التجاري (RC)', 'الرسم المهني (TP)', 'الوطني للضمان الاجتماعي']) expect([w, hasWords(text, w)]).toEqual([w, true]);
    for (const w of ['001234567000089', '100 000 DH', '12345678', '98765 Casablanca', '31000123', '5566778', '009876543000012']) expect([w, hasWords(text, w)]).toEqual([w, true]);
    for (const w of ['capital', 'Patente', 'CNSS :', 'ICE :', 'IF :', 'RC :']) expect([w, text.includes(w)]).toEqual([w, false]);
    expect(text).not.toMatch(/[٠-٩۰-۹]/);
  });
  it('French quote keeps its French legal labels', async () => {
    const text = pdfTextLayer(await renderPdf(salesPdfDoc('quote', header, full, NOW).doc));
    for (const w of ['capital 100 000 DH', 'Patente : 31000123', 'ICE : 001234567000089', 'IF : 12345678', 'RC : 98765 Casablanca', 'CNSS : 5566778']) expect([w, text.includes(w)]).toEqual([w, true]);
  });

  it('a number-and-unit value keeps its order inside an Arabic line (isolate marks draw nothing)', () => {
    const runs = visualRuns('رأس المال : ⁦100 000 DH⁩');
    expect(runs.filter((r) => !r.arabic).map((r) => r.text).join('')).toContain('100 000 DH');
    expect(runs.some((r) => /[⁦-⁩]/.test(r.text))).toBe(false);
  });

  const lines37 = Array.from({ length: 37 }, (_, i) => ({
    description: `Ligne ${i + 1}`,
    qty: '2.000',
    unitPriceCentimes: 11111,
    listPriceCentimes: 12345,
    discountBp: 1000,
    vatRateBp: i % 2 ? 1000 : 2000,
    htCentimes: 22222,
  }));
  const big = (lang?: 'ar'): PdfDoc => salesPdfDoc('quote', { ...header, lines: lines37 }, full, NOW, lang).doc;
  /** The content stream of each page (those that draw text), as latin1. */
  const pages = (bytes: Buffer) => bytes.toString('latin1').split('endstream').filter((c) => / Tm/.test(c));
  const tmXs = (c: string) => [...c.matchAll(/1 0 0 1 ([\d.]+) [\d.]+ Tm/g)].map((m) => Number(m[1]));

  it('Arabic 37-line quote: the heading row is repeated at the top of page 2, mirrored like page 1', async () => {
    const bytes = await renderPdf(big('ar'));
    const pg = pages(bytes);
    expect(pg.length).toBe(2);
    const head = (c: string) => c.slice(0, c.search(/\n40 \d+ m\n/));
    // Page 2: the rule under the heading sits right under the top margin (40 + 16 - 3), page 1 has its own further down.
    expect(pg[1]).toMatch(/\n40 53 m\n/);
    const h2 = tmXs(head(pg[1]!));
    expect(h2.length).toBeGreaterThanOrEqual(6); // one piece per heading word
    // Same x positions as the last pieces drawn before the rule of page 1.
    const h1 = tmXs(head(pg[0]!)).slice(-h2.length);
    expect(h2).toEqual(h1);
    // Mirrored: the designation heading is the right-most piece, the amount heading the left-most.
    expect(Math.max(...h2)).toBeGreaterThan(400);
    expect(Math.min(...h2)).toBeLessThan(100);
    // The text layer carries each heading word twice (once per page), and the totals stay below the last line.
    const text = pdfTextLayer(bytes);
    for (const w of ['البيان', 'الكمية', 'الوحدة', 'تخفيض', 'الضريبة', 'المبلغ']) expect([w, text.split(w).length - 1 >= 2]).toEqual([w, true]);
    expect(text).toContain('Ligne 37');
    expect(text.indexOf('المجموع')).toBeGreaterThan(text.lastIndexOf('Ligne 37'));
  });
  it('French 37-line quote is not changed by this fix (still no repeated heading: follow-up)', async () => {
    const { doc } = { doc: big() };
    const [now, before] = await Promise.all([renderPdf(doc), renderPdfBefore(doc)]);
    expect(Buffer.compare(now, before)).toBe(0);
    expect(pages(now).length).toBe(2);
    expect(pages(now)[1]).not.toMatch(/\n40 53 m\n/);
  });
});

describe('Arabic column headings fit their column on one line (no overprint of the first row)', () => {
  it('each heading is one line high in the narrowest column it gets', () => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, compress: false });
    doc.on('data', () => undefined);
    doc.font('Helvetica-Bold').fontSize(9);
    const W = doc.page.width;
    const one = doc.currentLineHeight(true);
    // widths from renderPdf: [designation, qty, unit price, (discount), vat, amount]; the narrowest of both layouts
    const cols: [string, number][] = [
      [PDF_WORDS.ar.designation, 215],
      [PDF_WORDS.ar.qty, 40],
      [PDF_WORDS.ar.unitPrice, 75],
      [`${PDF_WORDS.ar.unitPrice} TTC`, 75],
      [`${PDF_WORDS.ar.unitPrice} HT`, 75],
      [`${PDF_WORDS.fr.unitPrice} TTC`, 75],
      [`${PDF_WORDS.fr.unitPrice} HT`, 75],
      [PDF_WORDS.ar.discount, 50],
      [PDF_WORDS.ar.vat, 45],
      [PDF_WORDS.ar.amountHt, W - 530],
    ];
    for (const [label, width] of cols) expect([label, heightOf(doc, label, { width }) < one * 1.5]).toEqual([label, true]);
    // the totals labels sit in a 130 pt box, 15 pt above the next row
    doc.font('Helvetica').fontSize(9);
    for (const label of [PDF_WORDS.ar.totalHt, PDF_WORDS.ar.vat, PDF_WORDS.ar.totalTtc]) expect([label, heightOf(doc, label, { width: 130 }) < one * 1.5]).toEqual([label, true]);
    doc.end();
  });
});
