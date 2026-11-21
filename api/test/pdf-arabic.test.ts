// T02-001: Arabic in the server PDFs. The helper (bidi order, runs, font switch) and every PDF kind
// rendered with Arabic names, addresses and labels: no throw, IBM Plex Sans Arabic embedded, French and
// Western digits still in Helvetica. No database: the renderers take plain data (routes.ts fills it).
import { describe, expect, it } from 'vitest';
import PDFDocument from 'pdfkit';
import { hasArabic, heightOf, text as arText, visualRuns } from '../src/pdf/arabic.js';
import { BORDEREAU_DRAFT_MARK, renderBordereau } from '../src/pdf/bordereau.js';
import { renderPdf, type PdfDoc } from '../src/pdf/render.js';

const AR_FONT = /\/BaseFont \/[A-Z]{6}\+IBMPlexSansArabic-Regular/;
const AR_FONT_BOLD = /\/BaseFont \/[A-Z]{6}\+IBMPlexSansArabic-Bold/;

/** A pdfkit document kept in memory (the helper is drawn on it, bytes ignored). */
function scratchDoc() {
  const doc = new PDFDocument({ size: 'A4', margin: 40, compress: false });
  doc.on('data', () => undefined);
  return doc;
}

describe('arabic helper', () => {
  it('pure Arabic: words right to left, each word one Arabic run in reading order (the font shapes and flips it)', () => {
    expect(hasArabic('شركة الأطلس')).toBe(true);
    expect(visualRuns('شركة الأطلس')).toEqual([
      { text: 'الأطلس', arabic: true },
      { text: ' ', arabic: false },
      { text: 'شركة', arabic: true },
    ]);
  });

  it('mixed Arabic + French + a number: French and Western digits stay Latin runs, in bidi order', () => {
    // Arabic first: right-to-left line, the French part and the number keep their own left-to-right order.
    const runs = visualRuns('فاتورة رقم 123 Table chêne');
    expect(runs).toEqual([
      { text: 'Table chêne 123 ', arabic: false },
      { text: 'رقم', arabic: true },
      { text: ' ', arabic: false },
      { text: 'فاتورة', arabic: true },
    ]);
    // French first: left-to-right line; brackets around Arabic are not mirrored.
    expect(visualRuns('Client (مقاولة) 2026')).toEqual([
      { text: 'Client (', arabic: false },
      { text: 'مقاولة', arabic: true },
      { text: ') 2026', arabic: false },
    ]);
    // Digits are never turned into Arabic-Indic ones.
    expect(runs.filter((r) => /\d/.test(r.text)).every((r) => !r.arabic)).toBe(true);
  });

  it('empty string: no runs, no Arabic, drawing it does not throw', () => {
    expect(visualRuns('')).toEqual([]);
    expect(hasArabic('')).toBe(false);
    expect(hasArabic(null)).toBe(false);
    const doc = scratchDoc();
    doc.font('Helvetica');
    expect(() => arText(doc, '', 40, 40, { width: 200 })).not.toThrow();
    doc.end();
  });

  it('shapes: lam + alef is one ligature, joined letters are narrower than the isolated ones', () => {
    const doc = scratchDoc();
    doc.font('Helvetica').fontSize(12);
    arText(doc, 'لا', 40, 40); // registers the Arabic font on this document
    doc.font('MosaidArabic').fontSize(12);
    expect(doc.widthOfString('لا')).toBeLessThan(doc.widthOfString('ل') + doc.widthOfString('ا'));
    expect(doc.widthOfString('سلام')).toBeLessThan(['س', 'ل', 'ا', 'م'].reduce((w, c) => w + doc.widthOfString(c), 0));
    doc.end();
  });

  it('wraps a long Arabic label on the given width and leaves doc.y under the last line', () => {
    const doc = scratchDoc();
    doc.font('Helvetica').fontSize(9);
    const long = 'نص طويل جدا لاختبار الالتفاف على عدة أسطر داخل خانة التسمية في جدول الفاتورة';
    const one = doc.currentLineHeight(true);
    const h = heightOf(doc, long, { width: 120 });
    expect(h).toBeGreaterThanOrEqual(2 * one);
    arText(doc, long, 40, 100, { width: 120 });
    expect(doc.y).toBeCloseTo(100 + h, 5);
    doc.end();
  });
});

const seller = { name: 'شركة موسعيد للنجارة SARL', lines: ['شارع محمد الخامس 12، الدار البيضاء', 'ICE : 001234567000089'] };
const buyer = { name: 'مقاولة الأطلس — Atlas BTP', lines: ['حي الرياض، الرباط', 'Rabat 10100'] };
const lines = [
  { description: 'طاولة خشب البلوط Table chêne 180 cm', qty: '2.000', unitPriceCentimes: 250000, vatRateBp: 2000, htCentimes: 500000 },
  { description: 'Chaise simple', qty: '4', unitPriceCentimes: 30000, vatRateBp: 2000, htCentimes: 120000 },
];
const base = (over: Partial<PdfDoc>): PdfDoc => ({
  title: 'Facture',
  number: 'FA-2026-0001',
  dates: [['Date', '21/11/2026']],
  draft: false,
  cancelled: false,
  seller,
  buyer,
  lines,
  totals: { ht: 620000, vat: 124000, ttc: 744000 },
  creationDate: new Date('2026-11-21T00:00:00Z'),
  ...over,
});

// Every kind routes.ts renders with renderPdf, with its own title and shape (prices or not, mark).
const kinds: [string, PdfDoc][] = [
  ['quote', base({ title: 'Devis', number: null, draft: true })],
  ['order', base({ title: 'Bon de commande', number: 'BC-2026-0001' })],
  ['delivery_note', base({ title: 'Bon de livraison', number: 'BL-2026-0001', totals: null })],
  ['delivery_return', base({ title: 'Bon de retour', number: 'BR-2026-0001', totals: null, cancelled: true })],
  ['invoice', base({})],
  ['credit_note', base({ title: 'Avoir', number: 'AV-2026-0001', totals: { ht: -620000, vat: -124000, ttc: -744000 } })],
  ['purchase_order', base({ title: 'Bon de commande', number: 'BCF-2026-0001', dates: [['Date', '21/11/2026'], ['Réf. fournisseur', 'مرجع 77']], lines: [{ ...lines[0]!, unitPriceCentimes: null, vatRateBp: null }] })],
  ['rfq', base({ title: 'Demande de prix', number: null, totals: null })],
];

describe('every PDF kind with Arabic names and labels', () => {
  for (const [kind, d] of kinds) {
    it(`${kind}: renders and embeds IBM Plex Sans Arabic (regular and bold)`, async () => {
      const bytes = await renderPdf(d);
      const s = bytes.toString('latin1');
      expect(s.startsWith('%PDF-')).toBe(true);
      expect(s).toMatch(AR_FONT);
      expect(s).toMatch(AR_FONT_BOLD); // seller and buyer names are bold
      expect(s).toContain('/BaseFont /Helvetica'); // French and figures as before
    });
  }

  it('tender (bordereau des prix): renders on several pages with Arabic company, buyer, object, lot and labels', async () => {
    const prix = (i: number) => ({
      kind: 'prix' as const,
      priceNo: String(i),
      designation: i % 2 ? `أشغال الحفر والردم رقم ${i} — terrassement` : `Béton armé lot ${i}`,
      unit: i % 2 ? 'م3' : 'm3',
      quantity: '10.000',
      unitPriceCentimes: 10000,
      htCentimes: 100000,
    });
    const fig = { htCentimes: 6000000, vatCentimes: 1200000, ttcCentimes: 7200000, vatByRate: [{ rateBp: 2000, htCentimes: 6000000, vatCentimes: 1200000 }], ttcWords: 'soixante-douze mille dirhams' };
    const bytes = await renderBordereau({
      company: seller,
      reference: 'AO-12/2026',
      object: 'بناء مدرسة ابتدائية — construction d’une école',
      buyerName: 'المديرية الإقليمية للتعليم',
      dates: [['Date limite de dépôt', '09/12/2026 à 10:00']],
      mark: BORDEREAU_DRAFT_MARK,
      groups: [
        { lotNo: 1, object: 'الأشغال الكبرى', lines: [{ kind: 'section', priceNo: null, designation: 'أشغال الأساسات', unit: null, quantity: null, unitPriceCentimes: null, htCentimes: null }, ...Array.from({ length: 40 }, (_, i) => prix(i + 1))], ...fig },
        { lotNo: 2, object: 'Menuiserie', lines: Array.from({ length: 20 }, (_, i) => prix(i + 41)), ...fig },
      ],
      total: fig,
      creationDate: new Date('2026-11-21T00:00:00Z'),
    });
    const s = bytes.toString('latin1');
    expect(s).toMatch(AR_FONT);
    expect(s).toMatch(AR_FONT_BOLD);
    expect((s.match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThan(1);
  });

  it('no Arabic anywhere: no Arabic font embedded (those PDFs stay as before)', async () => {
    const plain = { name: 'Client 1 SARL', lines: ['12 rue de Fès, Casablanca'] };
    const bytes = await renderPdf(base({ seller: plain, buyer: plain, lines: [lines[1]!], dates: [['Date', '21/11/2026']] }));
    expect(bytes.toString('latin1')).not.toContain('IBMPlexSansArabic');
  });

  it('same content, same bytes (posted invoice file ids rely on it)', async () => {
    const a = await renderPdf(base({}));
    const b = await renderPdf(base({}));
    expect(a.equals(b)).toBe(true);
  });
});
