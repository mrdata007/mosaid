// 1605: a company letterhead behind the printed documents (renderers and picture check only; no database).
// The artwork is made up here (a plain picture), never a real company's.
import { deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { reportPdf } from '../src/export/pdf.js';
import type { Report } from '../src/export/reports.js';
import { letterheadImage } from '../src/files/letterhead-image.js';
import { voucherPdf } from '../src/payroll/occasional-documents.js';
import { renderAdvanceReceiptPdf } from '../src/pdf/advance-receipt.js';
import { renderBankLetter } from '../src/pdf/bank-letter.js';
import { renderBordereau } from '../src/pdf/bordereau.js';
import { renderAnnex, type AnnexDoc } from '../src/pdf/calc-annex.js';
import { LETTERHEAD_SAFE, type Letterhead } from '../src/pdf/letterhead.js';
import { partyOf, renderPdf, type PdfDoc } from '../src/pdf/render.js';
import { postedInvoiceFileId } from '../src/pdf/routes.js';
import { a4Jpeg, a4Png } from './letterhead-pictures.js';
import { pdfTextLayer } from './pdf-text.js';

const H = 841.89;
const LEGAL = {
  legal_name: 'Atelier Exemple SARL', legal_form: 'SARL', capital: '100 000 DH', ice: '009999999000099', if: '99999999', rc: '12345',
  trade_register_city: 'Agadir', patente: '88888888', cnss: '7777777', address: '1 rue des Essais', city: 'Agadir', phone: '05 00 00 00 00', email: 'contact@exemple.test',
};
const letterhead = async (): Promise<Letterhead> => ({
  id: '11111111-1111-4111-8111-111111111111', image: (await letterheadImage(a4Png({ alpha: true }))).data, companyName: 'Atelier Exemple', legal: LEGAL,
});
const WHEN = new Date('2026-12-22T00:00:00Z');

const quote = (over: Partial<PdfDoc> = {}, n = 90): PdfDoc => ({
  title: 'Devis', number: 'DV-2026-0001', dates: [['Date', '22/12/2026'], ["Valable jusqu'au", '22/01/2027']], draft: false, cancelled: false,
  seller: partyOf(LEGAL, 'Atelier Exemple', over.lang), buyer: { name: 'Client Fictif SA', lines: ['2 avenue du Test, Rabat', 'ICE : 001111111000011'] },
  lines: Array.from({ length: n }, (_, i) => ({ description: `Article numéro ${i + 1}`, qty: '2', unitPriceCentimes: 10000, vatRateBp: 2000, htCentimes: 20000 })),
  totals: { ht: 1800000, vat: 360000, ttc: 2160000 }, creationDate: WHEN, ...over,
});

/** Page streams, in order: each page's own drawing. */
function pages(pdf: Buffer): string[] {
  const s = pdf.toString('latin1');
  return [...s.matchAll(/\/Type \/Page\n[\s\S]*?\/Contents (\d+) 0 R/g)].map((m) => {
    const at = s.indexOf(`\n${m[1]} 0 obj`);
    const body = s.slice(s.indexOf('stream\n', at) + 7, s.indexOf('\nendstream', at));
    return /FlateDecode/.test(s.slice(at, s.indexOf('stream\n', at))) ? inflateSync(Buffer.from(body, 'latin1')).toString('latin1') : body;
  });
}
/** Baselines of the text drawn on a page, in points from the top (marks drawn turned are left out). */
const baselines = (page: string) => [...page.matchAll(/\n1 0 0 1 (-?[\d.]+) (-?[\d.]+) Tm/g)].map((m) => H - Number(m[2]));

function expectOnLetterhead(pdf: Buffer, atLeast = 1): void {
  const list = pages(pdf);
  expect(list.length).toBeGreaterThanOrEqual(atLeast);
  expect(pdf.toString('latin1').match(/\/Subtype \/Image/g)).toHaveLength(1); // stored once, whatever the pages
  for (const p of list) {
    const picture = p.indexOf('/I1 Do');
    expect(picture).toBeGreaterThan(-1);
    expect(picture).toBeLessThan(p.indexOf(' Tm')); // behind the text
    const ys = baselines(p);
    const footer = ys.filter((y) => y > H - 84);
    expect(footer.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...footer)).toBeLessThan(H - 10);
    // nothing between the page edge and the safe area, nor between the safe area and the footer band
    const body = ys.filter((y) => y <= H - 84);
    expect(Math.min(...body)).toBeGreaterThan(LETTERHEAD_SAFE.top);
    expect(Math.max(...body)).toBeLessThan(H - 88);
  }
}

describe('documents on a letterhead', () => {
  it('quote over several pages: picture behind every page, text in the safe area, legal mentions in each footer', async () => {
    const pdf = await renderPdf(quote({ letterhead: await letterhead() }));
    expectOnLetterhead(pdf, 3);
    const text = pdfTextLayer(pdf);
    for (const s of ['ICE : 009999999000099', 'IF : 99999999', 'RC : 12345 Agadir', 'Patente : 88888888', '1 rue des Essais', '05 00 00 00 00', 'contact@exemple.test']) {
      expect(text.split(s).length - 1, s).toBe(pages(pdf).length);
    }
    for (let i = 1; i <= 90; i++) expect(text).toContain(`Article numéro ${i}`);
    expect(text).toContain('21 600,00 DH');
  });

  it('same content, same bytes; without a letterhead the bytes do not change', async () => {
    const lh = await letterhead();
    expect(Buffer.compare(await renderPdf(quote({ letterhead: lh })), await renderPdf(quote({ letterhead: lh })))).toBe(0);
    expect(Buffer.compare(await renderPdf(quote({ letterhead: null })), await renderPdf(quote()))).toBe(0);
  });

  it('Arabic quote, delivery note without prices, draft invoice with the VAT table and a JPEG', async () => {
    const lh = await letterhead();
    expectOnLetterhead(await renderPdf(quote({ letterhead: lh, lang: 'ar', title: 'عرض أثمان' })), 3);
    expectOnLetterhead(await renderPdf(quote({ letterhead: lh, title: 'Bon de livraison', totals: null }, 120)), 3);
    const jpeg = { ...lh, image: (await letterheadImage(a4Jpeg())).data };
    const vat = [{ rateBp: 2000, htCentimes: 1800000, vatCentimes: 360000 }];
    expectOnLetterhead(await renderPdf(quote({ letterhead: jpeg, title: 'Facture', draft: true, vatBreakdown: vat }, 3)));
  });

  it('Arabic footer: a French address keeps its street number beside the street', async () => {
    const text = pdfTextLayer(await renderPdf(quote({ letterhead: await letterhead(), lang: 'ar' }, 1)));
    expect(text).toContain('1 rue des Essais, Agadir');
    expect(text).toMatch(/009999999000099/);
  });

  it('a very long name and address: cut into rows inside the band, never over the legal numbers (fr, ar)', async () => {
    const long = (n: number, words: string) => words.repeat(Math.ceil(n / words.length)).slice(0, n).trim();
    const cases = [
      { legal_name: long(200, 'Société Générale des Travaux Fictifs '), address: long(300, 'Lotissement Exemple immeuble 12 bis étage 3 ') },
      { legal_name: long(200, 'شركة الأشغال الوهمية للتجارة '), address: long(300, 'تجزئة المثال عمارة 12 الطابق الثالث ') },
      { legal_name: 'X'.repeat(200), address: 'W'.repeat(300) }, // no space to cut at
    ];
    for (const over of cases) {
      for (const lang of ['fr', 'ar'] as const) {
        const pdf = await renderPdf(quote({ letterhead: await letterhead(), lang, seller: partyOf({ ...LEGAL, ...over }, 'x', lang) }, 1));
        expectOnLetterhead(pdf);
        const page = pages(pdf)[0]!;
        const rows = [...new Set(baselines(page).filter((y) => y > H - 84).map((y) => y.toFixed(1)))].map(Number).sort((a, b) => a - b);
        const size = Math.max(...[...page.slice(0, page.indexOf('\nQ\n', page.indexOf('/I1 Do') + 20)).matchAll(/\/F\d+ ([\d.]+) Tf/g)].map((m) => Number(m[1])));
        expect(rows.length).toBeGreaterThanOrEqual(6); // name 2+, address 2+, numbers, phone and e-mail
        for (let i = 1; i < rows.length; i++) expect(rows[i]! - rows[i - 1]!, `${lang} ${over.legal_name.slice(0, 10)}`).toBeGreaterThanOrEqual(size);
        const text = pdfTextLayer(pdf);
        expect(text).toContain('009999999000099');
        expect(text).toContain('contact@exemple.test');
        if (over.address.startsWith('Lot')) expect(text.split('Lotissement').length - 1).toBe(over.address.split('Lotissement').length - 1); // nothing lost
      }
    }
  });

  it('every other paper the company hands out', async () => {
    const lh = await letterhead();
    const party = partyOf(LEGAL, 'Atelier Exemple');
    const transfer = Array.from({ length: 45 }, (_, i) => ({ beneficiary: `Fournisseur ${i + 1}`, bankName: 'Banque Exemple', rib: '011519000001205000534921', reference: `PF-${i + 1}`, amountCentimes: 100000 }));
    const common = { displayNumber: 'OV-2026-0001', companyName: 'Atelier Exemple', company: LEGAL, city: 'Agadir', letterDate: '2026-12-22', bankName: 'Banque Exemple', agency: 'Centre', debitRib: '011519000001205000534921', creationDate: WHEN, letterhead: lh };
    expectOnLetterhead(await renderBankLetter({ ...common, kind: 'transfer_order', lines: transfer, totalCentimes: 4500000, totalWordsFr: 'quarante-cinq mille dirhams' }), 3);
    expectOnLetterhead(await renderBankLetter({ ...common, kind: 'book_request', bookKind: 'cheque', quantity: 1, series: 'AA', firstNumber: '1', lastNumber: '25', freeLeaves: 2 }));

    const line = { description: 'Pose', qty: '1', unit: 'm2', unitPriceCentimes: 100, listPriceCentimes: null, discountBp: null, htCentimes: 100 };
    const annex: AnnexDoc = {
      lang: 'fr', company: party, buyer: { name: 'Client Fictif', lines: [] }, number: 'DV-2026-0001', dates: [['Date', '22/12/2026']], draft: true, cancelled: false,
      groups: [{ title: 'Lot 1', totalCentimes: 100, sections: Array.from({ length: 40 }, (_, i) => ({ title: `Section ${i}`, priceNo: null, compact: false, totalCentimes: 200, lines: [line, line] })) }],
      totals: { ht: 100, vat: 20, ttc: 120 }, creationDate: WHEN, letterhead: lh,
    };
    expectOnLetterhead(await renderAnnex(annex), 3);
    expectOnLetterhead(await renderAnnex({ ...annex, lang: 'ar' }), 3);

    const figures = { htCentimes: 100, vatCentimes: 20, ttcCentimes: 120, vatByRate: [{ rateBp: 2000, htCentimes: 100, vatCentimes: 20 }], ttcWords: 'un dirham vingt centimes' };
    expectOnLetterhead(await renderBordereau({
      company: party, reference: 'AO-1', object: 'Travaux fictifs', buyerName: 'Commune Exemple', dates: [], mark: null, creationDate: WHEN, total: figures, letterhead: lh,
      groups: [{ ...figures, lotNo: null, object: null, lines: Array.from({ length: 100 }, (_, i) => ({ kind: 'prix' as const, priceNo: String(i), designation: `Prix ${i}`, unit: 'u', quantity: '1', unitPriceCentimes: 1, htCentimes: 1 })) }],
    }), 2);

    const report: Report = {
      title: 'Relevé client — Client Fictif', period: '2026', footerRows: [], notes: ['Note'],
      columns: [{ id: 'a', fr: 'Pièce', ar: 'وثيقة', type: 'text', get: (r: Record<string, unknown>) => r.a }] as unknown as Report['columns'],
      rows: Array.from({ length: 90 }, (_, i) => ({ a: `FA-${i}` })),
    };
    expectOnLetterhead(await reportPdf(report, 'customer_statement', 'fr', { company: 'Atelier Exemple', ice: null, taxId: null, rc: null, who: 'Testeur', when: WHEN, today: '2026-12-22' }, lh), 2);

    const company = { name: 'Atelier Exemple', ice: null, taxId: null, rc: null, address: null, city: null };
    const payment = {
      status: 'confirme', number: 'PO-2026-0001', paidOn: '2026-12-22', company, description: 'Pose', grossCentimes: 100000, rateBp: 3000, withholdingCentimes: 30000, netCentimes: 70000,
      netWordsFr: 'sept cents dirhams', method: 'virement', cancelReason: null, payee: { fullName: 'Personne Fictive', cin: 'X000', address: '3 rue Test', ribLast4: '1234' },
    } as unknown as Parameters<typeof voucherPdf>[0];
    for (const lang of ['fr', 'ar'] as const) expectOnLetterhead(await voucherPdf(payment, lang, WHEN, lh));
    expectOnLetterhead(await renderAdvanceReceiptPdf({
      id: 'x', displayNumber: 'AV-2026-0001', givenOn: '2026-12-22', amountCentimes: 50000, method: 'especes', bankAccountLabel: null, cashRegisterName: 'Caisse', recoverMode: 'next', recoverCentimes: null,
      note: 'Note', createdAt: WHEN.toISOString(), employee: { displayName: 'Personne Fictive', idNumber: 'X000', cnssNumber: '111' }, company: { name: 'Atelier Exemple', address: null, city: null, ice: null, rc: null, cnss: null },
    }, lh));
  });

  it('a posted invoice has one file per letterhead, and its own without any', () => {
    const key = Buffer.alloc(32, 1);
    const id = '22222222-2222-4222-8222-222222222222';
    const a = postedInvoiceFileId(id, key);
    const b = postedInvoiceFileId(id, key, 'v4', '11111111-1111-4111-8111-111111111111');
    const c = postedInvoiceFileId(id, key, 'v4', '33333333-3333-4333-8333-333333333333');
    expect(new Set([a, b, c]).size).toBe(3);
    expect(postedInvoiceFileId(id, key, 'v4', null)).toBe(a);
  });
});

describe('the letterhead picture', () => {
  const refused = async (b: Buffer, code = 'invalid_file') => expect(letterheadImage(b)).rejects.toMatchObject({ code });

  it('keeps a plain PNG, lays a transparent one on white, drops the metadata, same bytes each time', async () => {
    const plain = await letterheadImage(a4Png({ text: 'Secret' }));
    expect(plain.mime).toBe('image/png');
    expect(plain.data.includes('Secret')).toBe(false);
    const flat = await letterheadImage(a4Png({ alpha: true }));
    expect(flat.data[25]).toBe(2); // plain colour
    const at = flat.data.indexOf('IDAT');
    const raw = inflateSync(flat.data.subarray(at + 4, at + 4 + flat.data.readUInt32BE(at - 4)));
    expect([...raw.subarray(1, 4)]).toEqual([255, 255, 255]); // the clear corner
    expect(Buffer.compare(flat.data, (await letterheadImage(a4Png({ alpha: true }))).data)).toBe(0);
    const palette = await letterheadImage(a4Png({ palette: true }));
    expect(palette.data[25]).toBe(2);
  });

  it('a full-size transparent picture lets the other requests go on while it is laid on white', async () => {
    let turns = 0;
    let done = false;
    const others = (async () => {
      while (!done) {
        await new Promise((r) => setImmediate(r));
        turns += 1;
      }
    })();
    await letterheadImage(a4Png({ alpha: true, width: 2480, height: 3508 }));
    done = true;
    await others;
    expect(turns).toBeGreaterThan(150); // 3508 rows, 32 at a time, twice
  });

  it('JPEG: EXIF and comments dropped, CMYK refused', async () => {
    const out = await letterheadImage(a4Jpeg({ exif: 'GPS-Secret' }));
    expect(out.mime).toBe('image/jpeg');
    expect(out.data.includes('GPS-Secret')).toBe(false);
    await refused(a4Jpeg({ channels: 4 }));
  });

  it('refuses SVG, PDF, WebP, a cut file, another shape, too many or too few pixels, a file that unpacks to more than it says', async () => {
    await refused(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    await refused(Buffer.from('%PDF-1.4'));
    await refused(Buffer.from('RIFF0000WEBPVP8 '));
    await refused(a4Png({ bits: 16 }));
    await refused(a4Png({ interlaced: true }));
    await refused(a4Png().subarray(0, 200));
    await refused(a4Png({ width: 1123, height: 794 }));
    await refused(a4Png({ width: 1000, height: 1000 }));
    await refused(a4Png({ width: 400, height: 566 }));
    await refused(a4Png({ width: 3508, height: 4961, idat: deflateSync(Buffer.alloc(10)) }));
    await refused(a4Png({ idat: deflateSync(Buffer.alloc(30_000_000)) }));
    await refused(a4Jpeg({ width: 5000, height: 7071 }));
    await refused(a4Jpeg().subarray(0, 40));
  });

  it('refuses a picture over 2 MB', async () => {
    await refused(a4Jpeg({ pad: 2 * 1024 * 1024 }), 'too_large');
  });
});
