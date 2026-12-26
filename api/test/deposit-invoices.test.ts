// Deposit invoices (factures d'acompte, 1568), work package B: the op invoices.create_deposit, the reads
// (invoices.get isDeposit / depositOf / deductions / lines deductsInvoiceId; orders.get invoices[].isDeposit and
// depositsAvailableCentimes), the PDF (title, order mentions, one block per deducted deposit, Net à payer; an
// ordinary invoice byte-identical) and the e-invoice refusal (lead decision 2: no UBL for deposits or deductions).
// The figures (centimes) are test values only.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { EinvoiceError, invoiceToUbl, readUblSource, type EinvoiceInput, type UblQuery } from '../src/einvoice/index.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { renderPdf } from '../src/pdf/render.js';
import { INVOICE_PDF_LAYOUT, invoiceLayoutV4NoOrder, salesPdfDoc, type Header, type LegalAnswer } from '../src/pdf/routes.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';
import { pdfTextLayer } from './pdf-text.js';

// ---- pure: PDF -------------------------------------------------------------------------------------------------

const NOW = new Date('2026-12-17T10:00:00Z');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** An ordinary posted invoice (two rates, a discounted line, payment terms, full legal snapshots). */
const OLD_LEGAL: LegalAnswer = {
  companyName: 'Atelier Fixe',
  seller: null,
  buyer: null,
  sellerSnapshot: {
    legal_name: 'Atelier Fixe SARL', legal_form: 'SARL', capital_text: '100 000 DH', ice: '001234567000089', tax_id: '12345678',
    trade_register: '12345', trade_register_city: 'Casablanca', professional_tax: '34567890', cnss_number: '1234567',
    address: '12 rue des Orangers', city: 'Casablanca', phone: '0522000000', email: 'contact@atelier.test',
  },
  buyerSnapshot: { legal_name: 'Client Fixe SA', ice: '009876543000012', address: '3 avenue Hassan II', city: 'Rabat' },
};
const OLD_INVOICE: Header = {
  kind: 'invoice',
  status: 'posted',
  number: 7,
  year: 2026,
  displayNumber: 'FA-2026-0007',
  customerId: '00000000-0000-4000-8000-000000000001',
  customerName: 'Client Fixe',
  invoiceDate: '2026-12-10',
  dueDate: '2027-01-09',
  pricesIncludeVat: false,
  paymentTermsText: '30 jours fin de mois',
  htCentimes: 150000,
  vatCentimes: 25000,
  ttcCentimes: 175000,
  vatBreakdown: [
    { vatRateBp: 1000, htCentimes: 50000, vatCentimes: 5000 },
    { vatRateBp: 2000, htCentimes: 100000, vatCentimes: 20000 },
  ],
  lines: [
    { description: 'Table chêne', qty: '2.000', unitPriceCentimes: 50000, listPriceCentimes: 62500, discountBp: 2000, vatRateBp: 2000, htCentimes: 100000 },
    { description: 'Pose', qty: '1.000', unitPriceCentimes: 50000, listPriceCentimes: null, discountBp: null, vatRateBp: 1000, htCentimes: 50000 },
  ],
};
/**
 * sha256 of OLD_INVOICE (posted / as a draft / as a credit note) rendered by origin/main 13ff89e73, before deposit
 * invoices (salesPdfDoc + renderPdf, same NOW). An ordinary invoice must keep these bytes: its posted PDF has a fixed
 * file id per layout (INVOICE_PDF_LAYOUT 'v4') and an existing file is re-served only when byte-identical.
 */
const MAIN_SHA = {
  posted: '7b912c14b36bb90f3d4abd81fc50a8e0084057637e31cfea5c36047a5deb95fb',
  draft: 'cc7a4302ecff245daa1426cf3fd553fd5f67101a4f11221e191925f344f60d2f',
  credit: 'f4bb8f3c46495675b6de6276d80d53ca6a50abf342624b25fa5c0df56b9b91f6',
};
/** What invoices.get now also answers for an ordinary invoice (1568): no deposit, no deduction. */
const withNewReads = (h: Header): Header => ({
  ...h,
  isDeposit: false,
  depositOf: null,
  deductions: [],
  lines: h.lines.map((l) => ({ ...l, deductsInvoiceId: null })),
});
/** A multi-word Arabic label is drawn word by word (visual order): it is on the page when each of its words is. */
const hasWords = (text: string, phrase: string) => phrase.split(/\s+/).every((w) => text.includes(w));
const render = (h: Header, lang: 'fr' | 'ar' = 'fr') => renderPdf(salesPdfDoc('invoice', h, OLD_LEGAL, NOW, lang).doc);

/** A posted deposit of 30 % on BC-2026-0004 (order TTC 1 750,00): 20 % part 360,00 TTC, 10 % part 165,00 TTC. */
const DEPOSIT: Header = {
  ...OLD_INVOICE,
  displayNumber: 'FA-2026-0003',
  number: 3,
  invoiceDate: '2026-12-01',
  pricesIncludeVat: true,
  paymentTermsText: null,
  isDeposit: true,
  depositOf: { displayNumber: 'BC-2026-0004', orderDate: '2026-11-28', orderTtcCentimes: 175000, percentBp: 3000 },
  deductions: [],
  htCentimes: 45000,
  vatCentimes: 7500,
  ttcCentimes: 52500,
  vatBreakdown: [
    { vatRateBp: 1000, htCentimes: 15000, vatCentimes: 1500 },
    { vatRateBp: 2000, htCentimes: 30000, vatCentimes: 6000 },
  ],
  lines: [
    { description: 'Acompte de 30 % sur le bon de commande BC-2026-0004 du 28/11/2026 (TVA 20 %)', qty: '1.000', unitPriceCentimes: 36000, vatRateBp: 2000, htCentimes: 30000, deductsInvoiceId: null },
    { description: 'Acompte de 30 % sur le bon de commande BC-2026-0004 du 28/11/2026 (TVA 10 %)', qty: '1.000', unitPriceCentimes: 16500, vatRateBp: 1000, htCentimes: 15000, deductsInvoiceId: null },
  ],
};
const DEPOSIT_ID = '00000000-0000-4000-8000-0000000000d1';
/** The final invoice of the same order: its two lines (1 750,00 TTC) minus that deposit (525,00) = 1 225,00 to pay. */
const FINAL: Header = {
  ...OLD_INVOICE,
  displayNumber: 'FA-2026-0009',
  number: 9,
  invoiceDate: '2026-12-15',
  htCentimes: 105000,
  vatCentimes: 17500,
  ttcCentimes: 122500,
  isDeposit: false,
  depositOf: null,
  deductions: [
    {
      displayNumber: 'FA-2026-0003',
      invoiceDate: '2026-12-01',
      htCentimes: -45000,
      vatCentimes: -7500,
      ttcCentimes: -52500,
      vatBreakdown: [
        { vatRateBp: 1000, htCentimes: -15000, vatCentimes: -1500 },
        { vatRateBp: 2000, htCentimes: -30000, vatCentimes: -6000 },
      ],
    },
  ],
  // net per rate, as the database sums every stored line
  vatBreakdown: [
    { vatRateBp: 1000, htCentimes: 35000, vatCentimes: 3500 },
    { vatRateBp: 2000, htCentimes: 70000, vatCentimes: 14000 },
  ],
  lines: [
    ...OLD_INVOICE.lines.map((l) => ({ ...l, deductsInvoiceId: null })),
    { description: 'Déduction acompte FA-2026-0003 (TVA 20 %)', qty: '1.000', unitPriceCentimes: -36000, vatRateBp: 2000, htCentimes: -30000, deductsInvoiceId: DEPOSIT_ID },
    { description: 'Déduction acompte FA-2026-0003 (TVA 10 %)', qty: '1.000', unitPriceCentimes: -16500, vatRateBp: 1000, htCentimes: -15000, deductsInvoiceId: DEPOSIT_ID },
  ],
};

describe('deposit invoices: PDF (pure)', () => {
  it.runIf(Boolean(process.env.DEPOSIT_PDF_OUT))('writes sample PDFs for a manual look (DEPOSIT_PDF_OUT=dir)', async () => {
    const { writeFileSync } = await import('node:fs');
    const out = process.env.DEPOSIT_PDF_OUT!;
    writeFileSync(`${out}/deposit-fr.pdf`, await render(DEPOSIT));
    writeFileSync(`${out}/deposit-ar.pdf`, await render(DEPOSIT, 'ar'));
    writeFileSync(`${out}/final-fr.pdf`, await render(FINAL));
    writeFileSync(`${out}/final-ar.pdf`, await render(FINAL, 'ar'));
  });

  it('keeps the invoice layout v4 and an ordinary invoice byte-identical to main (posted, draft, credit note)', async () => {
    expect(INVOICE_PDF_LAYOUT).toBe('v4');
    const credit: Header = { ...OLD_INVOICE, kind: 'credit_note', displayNumber: 'AV-2026-0002', corrects: { displayNumber: 'FA-2026-0007', invoiceDate: '2026-12-10' } };
    // as the reads answered before 1568, and as they answer now (isDeposit false, no deduction)
    for (const h of [OLD_INVOICE, withNewReads(OLD_INVOICE)]) {
      expect(sha(await render(h))).toBe(MAIN_SHA.posted);
      expect(sha(await render({ ...h, status: 'draft' }))).toBe(MAIN_SHA.draft);
    }
    expect(sha(await render(credit))).toBe(MAIN_SHA.credit);
    expect(sha(await render(withNewReads(credit)))).toBe(MAIN_SHA.credit);
    // an ordinary credit note as the reads answer since 1569 (corrects.isDeposit false): still the same bytes
    expect(sha(await render(withNewReads({ ...credit, corrects: { ...credit.corrects!, isDeposit: false } })))).toBe(MAIN_SHA.credit);
    // an ordinary invoice stays French even when a language is passed (only deposit documents follow it)
    expect(sha(await render(withNewReads(OLD_INVOICE), 'ar'))).toBe(MAIN_SHA.posted);
  });

  it("a deposit invoice: title Facture d'acompte, its order number and date, the percentage, Western digits", async () => {
    const text = pdfTextLayer(await render(DEPOSIT));
    expect(text).toContain("Facture d'acompte FA-2026-0003");
    expect(text).not.toMatch(/^Facture FA-/m);
    expect(text).toContain('Bon de commande : BC-2026-0004 du 28/11/2026');
    expect(text).toContain('Montant TTC du bon de commande : 1 750,00 DH');
    expect(text).toContain("Taux de l'acompte : 30 %");
    expect(text.replace(/\s+/g, ' ')).toContain('Acompte de 30 % sur le bon de commande BC-2026-0004 du 28/11/2026 (TVA 20 %)');
    expect(text).toContain('525,00 DH');
    expect(text).not.toMatch(/[٠-٩۰-۹]/);
  });

  it('without a stored percentage: the order TTC, the deposit as the Total TTC, no rate row', async () => {
    const text = pdfTextLayer(await render({ ...DEPOSIT, depositOf: { ...DEPOSIT.depositOf!, percentBp: null } }));
    expect(text).toContain('Montant TTC du bon de commande : 1 750,00 DH');
    expect(text).not.toContain("Taux de l'acompte");
    expect(text).toContain('525,00 DH');
  });

  it('a deposit invoice in Arabic: the title (owner review pending), the order, Western digits only', async () => {
    const text = pdfTextLayer(await render(DEPOSIT, 'ar'));
    expect(hasWords(text, 'فاتورة دفعة مسبقة')).toBe(true);
    expect(hasWords(text, 'الطلبية بتاريخ')).toBe(true);
    expect(text).toContain('BC-2026-0004');
    expect(text).toContain('28/11/2026');
    expect(text).toContain('30 %');
    expect(text).not.toMatch(/[٠-٩۰-۹]/);
  });

  it('a final invoice: the order lines in full, one block per deducted deposit, then Net à payer', async () => {
    const { doc } = salesPdfDoc('invoice', FINAL, OLD_LEGAL, NOW);
    expect(doc.title).toBe('Facture');
    // the lines table holds the order lines only; the totals above the blocks are before deduction
    expect(doc.lines.map((l) => l.description)).toEqual(['Table chêne', 'Pose']);
    expect(doc.totals).toEqual({ ht: 150000, vat: 25000, ttc: 175000 });
    expect(doc.vatBreakdown).toEqual([
      { rateBp: 1000, htCentimes: 50000, vatCentimes: 5000 },
      { rateBp: 2000, htCentimes: 100000, vatCentimes: 20000 },
    ]);
    expect(doc.deductions).toEqual([
      {
        label: 'Acompte FA-2026-0003 du 01/12/2026',
        vatBreakdown: [
          { rateBp: 1000, htCentimes: -15000, vatCentimes: -1500 },
          { rateBp: 2000, htCentimes: -30000, vatCentimes: -6000 },
        ],
        ht: -45000,
        vat: -7500,
        ttc: -52500,
      },
    ]);
    expect(doc.net).toEqual({ ht: 105000, vat: 17500, ttc: 122500 });

    const text = pdfTextLayer(await renderPdf(doc));
    expect(text).toContain('Facture FA-2026-0009');
    expect(text).toContain('Acomptes déduits');
    expect(text).toContain('Acompte FA-2026-0003 du 01/12/2026');
    expect(text).toContain('Montant TTC');
    expect(text).toContain('-525,00 DH');
    expect(text).toContain('-300,00 DH');
    expect(text).toContain('-60,00 DH');
    expect(text).toContain('Net à payer');
    expect(text).toContain('1 225,00 DH');
    expect(text).toContain('1 750,00 DH');
    expect(text).not.toContain('Déduction acompte');
    // the block and the net come after the totals
    expect(text.indexOf('Acompte FA-2026-0003')).toBeGreaterThan(text.indexOf('Total TTC'));
    expect(text.indexOf('Net à payer')).toBeGreaterThan(text.indexOf('Acompte FA-2026-0003'));
  });

  it('1571: the deduction block names the bon de commande of the deposit (FR and AR); a v4 file printed before is recognised', async () => {
    const withOrder: Header = { ...FINAL, deductions: [{ ...FINAL.deductions![0]!, orderDisplayNumber: 'BC-2026-0004' }] };
    const { doc } = salesPdfDoc('invoice', withOrder, OLD_LEGAL, NOW);
    expect(doc.deductions![0]!.label).toBe('Acompte FA-2026-0003 du 01/12/2026 · Bon de commande BC-2026-0004');
    const text = pdfTextLayer(await renderPdf(doc)).replace(/\s+/g, ' ');
    expect(text).toContain('Acompte FA-2026-0003 du 01/12/2026 · Bon de commande BC-2026-0004');
    const ar = pdfTextLayer(await render(withOrder, 'ar'));
    expect(ar).toContain('BC-2026-0004');
    expect(hasWords(ar, 'الطلبية')).toBe(true);
    expect(ar).not.toMatch(/[٠-٩۰-۹]/);
    // a final invoice stored at v4 before this change: the legacy rendering gives exactly its bytes
    expect(sha(await renderPdf(invoiceLayoutV4NoOrder(doc)!))).toBe(sha(await render(FINAL)));
    // an invoice without a named order has no second rendering (an ordinary invoice: none either)
    expect(invoiceLayoutV4NoOrder(salesPdfDoc('invoice', FINAL, OLD_LEGAL, NOW).doc)).toBeNull();
    expect(invoiceLayoutV4NoOrder(salesPdfDoc('invoice', withNewReads(OLD_INVOICE), OLD_LEGAL, NOW).doc)).toBeNull();
  });

  it('two deposits deducted: two blocks, oldest first, the net once', async () => {
    const second = { ...FINAL.deductions![0]!, displayNumber: 'FA-2026-0005', invoiceDate: '2026-12-05', htCentimes: -10000, vatCentimes: -2000, ttcCentimes: -12000,
      vatBreakdown: [{ vatRateBp: 2000, htCentimes: -10000, vatCentimes: -2000 }] };
    const h: Header = { ...FINAL, deductions: [FINAL.deductions![0]!, second], htCentimes: 95000, vatCentimes: 15500, ttcCentimes: 110500,
      vatBreakdown: [{ vatRateBp: 1000, htCentimes: 35000, vatCentimes: 3500 }, { vatRateBp: 2000, htCentimes: 60000, vatCentimes: 12000 }] };
    const { doc } = salesPdfDoc('invoice', h, OLD_LEGAL, NOW);
    expect(doc.totals).toEqual({ ht: 150000, vat: 25000, ttc: 175000 });
    expect(doc.vatBreakdown).toEqual([
      { rateBp: 1000, htCentimes: 50000, vatCentimes: 5000 },
      { rateBp: 2000, htCentimes: 100000, vatCentimes: 20000 },
    ]);
    const text = pdfTextLayer(await renderPdf(doc));
    expect(text.indexOf('Acompte FA-2026-0005 du 05/12/2026')).toBeGreaterThan(text.indexOf('Acompte FA-2026-0003 du 01/12/2026'));
    expect(text.match(/Net à payer/g)).toHaveLength(1);
    expect(text.match(/Acomptes déduits/g)).toHaveLength(1);
    expect(text).toContain('1 105,00 DH');
  });

  it('a credit note giving a deduction back: the block is headed Acomptes rétablis (AR: الدفعات المسبقة المسترجعة)', async () => {
    const credit: Header = { ...FINAL, kind: 'credit_note', displayNumber: 'AV-2026-0004', corrects: { displayNumber: 'FA-2026-0009', invoiceDate: '2026-12-15' } };
    const { doc } = salesPdfDoc('invoice', credit, OLD_LEGAL, NOW);
    expect(doc.title).toBe('Avoir');
    expect(doc.deductionsRestored).toBe(true);
    const text = pdfTextLayer(await renderPdf(doc));
    expect(text).toContain('Acomptes rétablis');
    expect(text).not.toContain('Acomptes déduits');
    expect(text).toContain('Acompte FA-2026-0003 du 01/12/2026');
    expect(salesPdfDoc('invoice', FINAL, OLD_LEGAL, NOW).doc.deductionsRestored).toBeUndefined();
    expect(hasWords(pdfTextLayer(await render(credit, 'ar')), 'الدفعات المسبقة المسترجعة')).toBe(true);
  });

  it('credit notes with deposit content say Net à rembourser (AR الصافي للاسترداد); an ordinary one does not', async () => {
    // a credit note on a deposit: no deduction block, its Total TTC row becomes Net à rembourser
    const onDeposit: Header = { ...DEPOSIT, kind: 'credit_note', isDeposit: false, displayNumber: 'AV-2026-0005', corrects: { displayNumber: 'FA-2026-0003', invoiceDate: '2026-12-01', isDeposit: true } };
    const a = salesPdfDoc('invoice', onDeposit, OLD_LEGAL, NOW).doc;
    expect(a.title).toBe('Avoir');
    expect(a.refund).toBe(true);
    const ta = pdfTextLayer(await renderPdf(a));
    expect(ta).toContain('Net à rembourser');
    expect(ta).not.toContain('Total TTC');
    expect(ta).not.toContain('Net à payer');
    expect(ta).toContain('Facture corrigée : FA-2026-0003 du 01/12/2026');
    // a credit note giving a deduction back: Acomptes rétablis, then Net à rembourser
    const back: Header = { ...FINAL, kind: 'credit_note', displayNumber: 'AV-2026-0006', corrects: { displayNumber: 'FA-2026-0009', invoiceDate: '2026-12-15', isDeposit: false } };
    const tb = pdfTextLayer(await render(back));
    expect(tb).toContain('Acomptes rétablis');
    expect(tb).toContain('Net à rembourser');
    expect(tb).not.toContain('Net à payer');
    expect(hasWords(pdfTextLayer(await render(back, 'ar')), 'الصافي للاسترداد')).toBe(true);
    expect(hasWords(pdfTextLayer(await render(onDeposit, 'ar')), 'الصافي للاسترداد')).toBe(true);
    // the final invoice itself keeps Net à payer
    expect(pdfTextLayer(await render(FINAL))).not.toContain('Net à rembourser');
    expect(salesPdfDoc('invoice', withNewReads(OLD_INVOICE), OLD_LEGAL, NOW).doc.refund).toBeUndefined();
  });

  it('three rates with 0 % and a PARTIAL deduction: gross, the block and the net per rate, hand-checked', async () => {
    // Lines: 1 000,00 HT @ 20 % (VAT 200,00), 500,00 HT @ 10 % (VAT 50,00), 300,00 HT @ 0 % -> gross HT 1 800,00,
    // VAT 250,00, TTC 2 050,00. Part of deposit FA-2026-0003 taken: 20 % TTC 240,00 = HT 200,00 + VAT 40,00
    // (round(24 000 x 2 000 / 12 000) = 4 000); 10 % TTC 110,00 = 100,00 + 10,00; 0 % TTC 60,00 = 60,00 + 0.
    // Taken: HT 360,00, VAT 50,00, TTC 410,00. Net: HT 1 440,00, VAT 200,00, TTC 1 640,00 (= 2 050,00 - 410,00);
    // per rate 20 %: 800,00 / 160,00; 10 %: 400,00 / 40,00; 0 %: 240,00 / 0,00.
    const h: Header = {
      ...OLD_INVOICE,
      displayNumber: 'FA-2026-0011',
      htCentimes: 144000,
      vatCentimes: 20000,
      ttcCentimes: 164000,
      vatBreakdown: [
        { vatRateBp: 0, htCentimes: 24000, vatCentimes: 0 },
        { vatRateBp: 1000, htCentimes: 40000, vatCentimes: 4000 },
        { vatRateBp: 2000, htCentimes: 80000, vatCentimes: 16000 },
      ],
      deductions: [{
        displayNumber: 'FA-2026-0003', invoiceDate: '2026-12-01', htCentimes: -36000, vatCentimes: -5000, ttcCentimes: -41000,
        vatBreakdown: [
          { vatRateBp: 0, htCentimes: -6000, vatCentimes: 0 },
          { vatRateBp: 1000, htCentimes: -10000, vatCentimes: -1000 },
          { vatRateBp: 2000, htCentimes: -20000, vatCentimes: -4000 },
        ],
      }],
      lines: [
        { description: 'Fabrication', qty: '1.000', unitPriceCentimes: 100000, vatRateBp: 2000, htCentimes: 100000, deductsInvoiceId: null },
        { description: 'Pose', qty: '1.000', unitPriceCentimes: 50000, vatRateBp: 1000, htCentimes: 50000, deductsInvoiceId: null },
        { description: 'Livres', qty: '1.000', unitPriceCentimes: 30000, vatRateBp: 0, htCentimes: 30000, deductsInvoiceId: null },
        { description: 'Déduction 20 %', qty: '1.000', unitPriceCentimes: -24000, vatRateBp: 2000, htCentimes: -20000, deductsInvoiceId: DEPOSIT_ID },
        { description: 'Déduction 10 %', qty: '1.000', unitPriceCentimes: -11000, vatRateBp: 1000, htCentimes: -10000, deductsInvoiceId: DEPOSIT_ID },
        { description: 'Déduction 0 %', qty: '1.000', unitPriceCentimes: -6000, vatRateBp: 0, htCentimes: -6000, deductsInvoiceId: DEPOSIT_ID },
      ],
    };
    const { doc } = salesPdfDoc('invoice', h, OLD_LEGAL, NOW);
    expect(doc.lines.map((l) => l.description)).toEqual(['Fabrication', 'Pose', 'Livres']);
    expect(doc.totals).toEqual({ ht: 180000, vat: 25000, ttc: 205000 });
    expect(doc.vatBreakdown).toEqual([
      { rateBp: 0, htCentimes: 30000, vatCentimes: 0 },
      { rateBp: 1000, htCentimes: 50000, vatCentimes: 5000 },
      { rateBp: 2000, htCentimes: 100000, vatCentimes: 20000 },
    ]);
    expect(doc.net).toEqual({ ht: 144000, vat: 20000, ttc: 164000 });
    const text = pdfTextLayer(await renderPdf(doc));
    for (const v of ['2 050,00 DH', '-410,00 DH', '-360,00 DH', '-50,00 DH', '-60,00 DH', '-200,00 DH', '-40,00 DH', '1 440,00 DH', '200,00 DH', '1 640,00 DH', '0 %']) {
      expect(text, v).toContain(v);
    }
    expect(text.indexOf('1 640,00 DH')).toBeGreaterThan(text.indexOf('Net à payer'));
  });

  it('a final invoice in Arabic: the deposit block and the net to pay in Arabic words, Western digits', async () => {
    const text = pdfTextLayer(await render(FINAL, 'ar'));
    expect(hasWords(text, 'دفعة مسبقة FA-2026-0003 بتاريخ 01/12/2026')).toBe(true);
    expect(hasWords(text, 'الصافي للأداء')).toBe(true);
    expect(hasWords(text, 'الدفعات المسبقة المخصومة')).toBe(true);
    expect(hasWords(text, 'المبلغ شامل الضريبة (TTC)')).toBe(true);
    expect(hasWords(text, 'فاتورة FA-2026-0009')).toBe(true);
    expect(hasWords(text, 'شروط الأداء')).toBe(true);
    expect(text).not.toContain('Conditions de paiement');
    expect(text).toContain('-525,00 DH');
    expect(text).toContain('1 225,00');
    expect(text).not.toMatch(/[٠-٩۰-۹]/);
  });
});

// ---- pure: e-invoice -------------------------------------------------------------------------------------------

const UBL_BASE: EinvoiceInput = {
  kind: 'invoice',
  status: 'posted',
  number: 3,
  year: 2026,
  displayNumber: 'FA-2026-0003',
  invoiceDate: '2026-12-01',
  sellerLegal: { legal_name: 'Atelier Fixe SARL', ice: '001234567000089', tax_id: '12345678', address: '12 rue des Orangers', city: 'Casablanca' },
  buyerLegal: { legal_name: 'Client Fixe SA', ice: '009876543000012', address: '3 avenue Hassan II', city: 'Rabat' },
  htCentimes: 30000,
  vatCentimes: 6000,
  ttcCentimes: 36000,
  lines: [{ position: 1, description: 'Acompte', qty: '1.000', unitPriceCentimes: 30000, vatRateBp: 2000, htCentimes: 30000, vatCentimes: 6000, ttcCentimes: 36000 }],
  vatTotals: [{ vatRateBp: 2000, htCentimes: 30000, vatCentimes: 6000 }],
};
const ublCode = (input: EinvoiceInput): string | null => {
  try {
    invoiceToUbl(input);
    return null;
  } catch (e) {
    if (e instanceof EinvoiceError) return e.code;
    throw e;
  }
};

describe('deposit invoices: e-invoice refused (pure)', () => {
  it('a deposit invoice and an invoice with a deduction line are refused; the same invoice without them is not', () => {
    expect(ublCode({ ...UBL_BASE, isDeposit: true })).toBe('einvoice_deposit_unsupported');
    expect(ublCode({ ...UBL_BASE, lines: [...UBL_BASE.lines, { ...UBL_BASE.lines[0]!, position: 2, deductsInvoiceId: DEPOSIT_ID }] })).toBe('einvoice_deposit_unsupported');
    expect(ublCode({ ...UBL_BASE, isDeposit: false, lines: UBL_BASE.lines.map((l) => ({ ...l, deductsInvoiceId: null })) })).toBeNull();
  });
});

// ---- through the API and the database -------------------------------------------------------------------------

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

type InvoiceRead = {
  kind: string;
  status: string;
  displayNumber: string | null;
  invoiceDate: string | null;
  salesOrderId: string | null;
  htCentimes: number;
  vatCentimes: number;
  ttcCentimes: number;
  pricesIncludeVat: boolean;
  isDeposit?: boolean;
  depositOf?: { salesOrderId: string; displayNumber: string | null; orderDate: string; orderTtcCentimes: number; percentBp: number | null } | null;
  deductions?: { invoiceId: string; displayNumber: string | null; orderDisplayNumber?: string | null; htCentimes: number; vatCentimes: number; ttcCentimes: number; vatBreakdown: { vatRateBp: number; htCentimes: number; vatCentimes: number }[] }[];
  vatBreakdown?: { vatRateBp: number; htCentimes: number; vatCentimes: number }[];
  lines: { description: string; vatRateBp: number; unitPriceCentimes: number; htCentimes: number; vatCentimes: number; ttcCentimes: number; salesOrderLineId: string | null; deductsInvoiceId?: string | null; creditLeftTtcCentimes?: number }[];
};
type OrderRead = {
  displayNumber: string;
  ttcCentimes: number;
  depositsAvailableCentimes?: number;
  depositsLiveCentimes?: number;
  depositRoomCentimes?: number;
  invoices: { id: string; kind: string; status: string; isDeposit?: boolean }[];
  lines: { orderLineId: string; toInvoiceQty: string }[];
};

/** An order of 1 750,00 TTC: 1 000,00 HT at 20 % (1 200,00 TTC) and 500,00 HT at 10 % (550,00 TTC). */
const TWO_RATES = [
  { description: 'Fabrication', qty: 1, unit_price_centimes: 100000, vat_rate_bp: 2000 },
  { description: 'Pose', qty: 1, unit_price_centimes: 50000, vat_rate_bp: 1000 },
];
async function newOrder(c: InvoicingCo, lines: object[] = TWO_RATES): Promise<string> {
  return (await t.asUser(c.as('owner'), (q) => q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify(lines)])))[0]!.v;
}
const deposit = (c: InvoicingCo, order: string, by: { percentBp?: number; amountTtcCentimes?: number }, event = randomUUID(), role: Role = 'owner') =>
  call('invoices.create_deposit', tok(c, role), {
    clientEventId: event,
    salesOrderId: order,
    mode: by.percentBp !== undefined ? 'percent' : 'amount',
    ...by,
    invoiceDate: null,
  });
const idOf = (r: { status: number; body: { data?: unknown; code?: string } }): string => {
  if (r.status !== 200) throw new Error(`create_deposit ${r.status} ${JSON.stringify(r.body)}`);
  return (r.body.data as { invoiceId: string }).invoiceId;
};
const getInvoice = (c: InvoicingCo, id: string) => data<InvoiceRead>('invoices.get', tok(c, 'owner'), { invoiceId: id });
const getOrder = (c: InvoicingCo, id: string) => data<OrderRead>('orders.get', tok(c, 'owner'), { orderId: id });
async function post(c: InvoicingCo, invoiceId: string): Promise<void> {
  const owner = tok(c, 'owner');
  const missing = await data<{ firstInvoice: boolean; customer: boolean; companyLegal: boolean }>('invoices.missing_checks', owner, { invoiceId });
  if (missing.firstInvoice) {
    const { checkId } = await data<{ checkId: string }>('invoices.request_check', owner, { invoiceId });
    await data('checks.decide', tok(c, 'checker'), { checkId, approve: true });
  }
  await data('invoices.post', owner, { invoiceId });
}
const pdfOf = async (c: InvoicingCo, id: string): Promise<string> => {
  const r = await app.inject({ method: 'POST', url: `/v1/documents/invoice/${id}/pdf`, headers: bearer(tok(c, 'owner')) });
  expect(r.statusCode, r.body).toBe(200);
  const file = await app.inject({ method: 'GET', url: `/v1/files/${(r.json() as { fileId: string }).fileId}`, headers: bearer(tok(c, 'owner')) });
  return pdfTextLayer(file.rawPayload);
};
const ubl = (c: InvoicingCo, id: string) => app.inject({ method: 'GET', url: `/v1/invoices/${id}/ubl`, headers: bearer(tok(c, 'owner')) });

describe('deposit invoices: through the API', () => {
  beforeAll(async () => {
    t = await createTestDb();
    L = await seedInvoicing(t, 'Atelier Acompte', { live: true });
    B = await seedInvoicing(t, 'Atelier Autre', { live: true });
    for (const c of [L, B]) {
      // orders typed HT (the figures below); the deposit itself is always written TTC
      await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
      await t.asAdmin((q) =>
        q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, '10 %') ON CONFLICT (company_id, rate_bp) DO UPDATE SET active = true`, [c.co.companyId]),
      );
    }
    pool = poolFor(t, 4);
    app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
    await app.ready();
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await t?.db.close();
  });

  it('percent: a draft deposit split over the order rates (TTC lines), read back with isDeposit and depositOf', async () => {
    const order = await newOrder(L);
    const id = idOf(await deposit(L, order, { percentBp: 3000 }));
    const inv = await getInvoice(L, id);
    const o = await getOrder(L, order);
    expect(inv).toMatchObject({ kind: 'invoice', status: 'draft', salesOrderId: order, isDeposit: true, pricesIncludeVat: true, ttcCentimes: 52500, htCentimes: 45000, vatCentimes: 7500 });
    // 1568 keeps the percentage in the line text only (percentBp null)
    expect(inv.depositOf).toMatchObject({ salesOrderId: order, displayNumber: o.displayNumber, orderTtcCentimes: 175000, percentBp: null });
    expect(inv.lines.every((l) => l.description.startsWith(`Acompte de 30 % sur le bon de commande ${o.displayNumber} du `))).toBe(true);
    expect(inv.deductions).toEqual([]);
    const byRate = Object.fromEntries(inv.lines.map((l) => [l.vatRateBp, l]));
    expect(byRate[2000]).toMatchObject({ unitPriceCentimes: 36000, ttcCentimes: 36000, vatCentimes: 6000, htCentimes: 30000, salesOrderLineId: null, deductsInvoiceId: null });
    expect(byRate[1000]).toMatchObject({ unitPriceCentimes: 16500, ttcCentimes: 16500, vatCentimes: 1500, htCentimes: 15000, salesOrderLineId: null, deductsInvoiceId: null });
    // orders.get: the deposit is listed; a draft deposit is not available to deduct yet
    expect(o.invoices).toEqual([expect.objectContaining({ id, kind: 'invoice', status: 'draft', isDeposit: true })]);
    expect(o.depositsAvailableCentimes).toBe(0);
    expect(o.depositsLiveCentimes).toBe(52500);
    // the largest new deposit now: 1 750,00 - 525,00 - 0,01
    expect(o.depositRoomCentimes).toBe(175000 - 52500 - 1);
    // invoices.list: the row says it is a deposit (the list's "Facture d'acompte" tag)
    const page = await data<{ rows: { id: string; isDeposit?: boolean }[] }>('invoices.list', tok(L, 'owner'), { filters: ['draft'] });
    expect(page.rows.find((r) => r.id === id)?.isDeposit).toBe(true);
    expect(page.rows.filter((r) => r.id !== id).every((r) => r.isDeposit === false || r.isDeposit === true)).toBe(true);
  });

  it('amount: the typed TTC, split the same way; two deposits allowed while strictly under the order TTC', async () => {
    const order = await newOrder(L);
    const a = await getInvoice(L, idOf(await deposit(L, order, { amountTtcCentimes: 17500 })));
    expect(a).toMatchObject({ isDeposit: true, ttcCentimes: 17500, htCentimes: 15000, vatCentimes: 2500 });
    expect(a.depositOf?.percentBp).toBeNull();
    const b = await getInvoice(L, idOf(await deposit(L, order, { amountTtcCentimes: 157499 })));
    expect(b.ttcCentimes).toBe(157499);
  });

  it('over the order: refused with deposit_over_order (400), nothing made', async () => {
    const order = await newOrder(L);
    idOf(await deposit(L, order, { percentBp: 6000 }));
    const before = (await getOrder(L, order)).invoices.length;
    expect(await deposit(L, order, { amountTtcCentimes: 70000 })).toEqual({ status: 400, body: { code: 'deposit_over_order' } });
    expect(await deposit(L, order, { percentBp: 4000 })).toEqual({ status: 400, body: { code: 'deposit_over_order' } });
    expect((await getOrder(L, order)).invoices).toHaveLength(before);
    // exactly the room the order reports stays allowed; then nothing is left
    expect((await getOrder(L, order)).depositRoomCentimes).toBe(69999);
    expect((await deposit(L, order, { amountTtcCentimes: 69999 })).status).toBe(200);
    expect((await getOrder(L, order)).depositRoomCentimes).toBe(0);
    expect(await deposit(L, order, { amountTtcCentimes: 1 })).toEqual({ status: 400, body: { code: 'deposit_over_order' } });
  });

  it('replay: the same clientEventId and content gives the same draft; other content -> invalid_event', async () => {
    const order = await newOrder(L);
    const ev = randomUUID();
    const first = idOf(await deposit(L, order, { percentBp: 1000 }, ev));
    expect(idOf(await deposit(L, order, { percentBp: 1000 }, ev))).toBe(first);
    expect((await getOrder(L, order)).invoices).toHaveLength(1);
    expect(await deposit(L, order, { percentBp: 2000 }, ev)).toEqual({ status: 400, body: { code: 'invalid_event' } });
  });

  it('input: the figure of the mode only (both, neither, 0 %, 100 % -> invalid_input)', async () => {
    const order = await newOrder(L);
    const base = { clientEventId: randomUUID(), salesOrderId: order, invoiceDate: null };
    for (const bad of [
      { ...base, mode: 'percent', percentBp: 1000, amountTtcCentimes: 100 },
      { ...base, mode: 'percent' },
      { ...base, mode: 'amount', percentBp: 1000 },
      { ...base, mode: 'percent', percentBp: 0 },
      { ...base, mode: 'percent', percentBp: 10000 },
      { ...base, mode: 'amount', amountTtcCentimes: 0 },
    ]) {
      expect((await call('invoices.create_deposit', tok(L, 'owner'), bad)).body.code, JSON.stringify(bad)).toBe('invalid_input');
    }
  });

  it('permission: a role without sales.manage is refused (403); another company -> not_found, nothing made', async () => {
    const order = await newOrder(L);
    const r = await deposit(L, order, { percentBp: 1000 }, randomUUID(), 'achats');
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('forbidden_role');
    expect(await deposit(B, order, { percentBp: 1000 })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect((await getOrder(L, order)).invoices).toHaveLength(0);
  });

  it('a locked order still takes a deposit (it is still invoiced, 0059)', async () => {
    const order = await newOrder(L);
    await data('orders.lock', tok(L, 'owner'), { orderId: order });
    const r = await deposit(L, order, { percentBp: 1000 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await getInvoice(L, idOf(r))).ttcCentimes).toBe(17500);
  });

  it('order not open: a cancelled order -> invalid_transition', async () => {
    const order = await newOrder(L);
    await data('orders.cancel', tok(L, 'owner'), { orderId: order });
    expect(await deposit(L, order, { percentBp: 1000 })).toEqual({ status: 409, body: { code: 'invalid_transition' } });
  });

  it('invalid_amount from the database: 0,01 % of a 0,48 DH order rounds to 0 (the contract lets 1 bp through)', async () => {
    const order = await newOrder(L, [{ description: 'Vis', qty: 1, unit_price_centimes: 40, vat_rate_bp: 2000 }]);
    expect(await deposit(L, order, { percentBp: 1 })).toEqual({ status: 400, body: { code: 'invalid_amount' } });
    expect((await getOrder(L, order)).invoices).toHaveLength(0);
  });

  it('deposit_changed: a draft that missed a deposit taken by another draft is refused at posting, then saved again and posted', async () => {
    // 2 x 500,00 HT @ 20 % (1 200,00 TTC) + 500,00 HT @ 10 % (550,00 TTC); 10 % deposit = 175,00 TTC: 120,00 @ 20 %, 55,00 @ 10 %
    const order = await newOrder(L, [
      { description: 'Fabrication', qty: 2, unit_price_centimes: 50000, vat_rate_bp: 2000 },
      { description: 'Pose', qty: 1, unit_price_centimes: 50000, vat_rate_bp: 1000 },
    ]);
    const dep = idOf(await deposit(L, order, { percentBp: 1000 }));
    await post(L, dep);
    const line = (await getOrder(L, order)).lines[0]!.orderLineId;
    const half = () => data<{ id: string }>('invoices.create', tok(L, 'owner'), {
      clientEventId: randomUUID(), customerId: L.p.customer, salesOrderId: order,
      lines: [{ description: 'Fabrication', qty: 1, unitPriceCentimes: 50000, vatRateBp: 2000, salesOrderLineId: line }],
    });
    const { id: f1 } = await half();
    expect((await getInvoice(L, f1)).deductions).toEqual([expect.objectContaining({ invoiceId: dep, ttcCentimes: -12000 })]);
    const { id: f2 } = await half();
    expect((await getInvoice(L, f2)).deductions).toEqual([]); // the 20 % part is held by the draft f1
    await data('invoices.cancel_draft', tok(L, 'owner'), { invoiceId: f1 }); // the part is free again
    const missing = await data<{ firstInvoice: boolean }>('invoices.missing_checks', tok(L, 'owner'), { invoiceId: f2 });
    if (missing.firstInvoice) {
      const { checkId } = await data<{ checkId: string }>('invoices.request_check', tok(L, 'owner'), { invoiceId: f2 });
      await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
    }
    expect(await call('invoices.post', tok(L, 'owner'), { invoiceId: f2 })).toEqual({ status: 409, body: { code: 'deposit_changed' } });
    expect((await getInvoice(L, f2)).status).toBe('draft');
    // saving the draft again (no lines) refreshes its deductions; then it posts
    await data('invoices.update', tok(L, 'owner'), { invoiceId: f2 });
    expect((await getInvoice(L, f2)).deductions).toEqual([expect.objectContaining({ invoiceId: dep, ttcCentimes: -12000 })]);
    await post(L, f2);
    expect(await getInvoice(L, f2)).toMatchObject({ status: 'posted', ttcCentimes: 60000 - 12000 });
  });

  it('UBL: the shared reader (every UBL caller) refuses a deposit, a final invoice deducting it and a credit note on it', async () => {
    const order = await newOrder(L);
    const dep = idOf(await deposit(L, order, { percentBp: 2000 }));
    await post(L, dep);
    const depLines = (await getInvoice(L, dep)).lines as unknown as { lineId: string; vatRateBp: number }[];
    // credit the deposit's 10 % line (a credit note on a deposit invoice)
    const { id: cn } = await data<{ id: string }>('credit_notes.create', tok(L, 'owner'), {
      clientEventId: randomUUID(), invoiceId: dep, lines: [{ invoiceLineId: depLines.find((l) => l.vatRateBp === 1000)!.lineId, qty: 1 }], date: null,
    });
    await data('credit_notes.post', tok(L, 'owner'), { clientEventId: randomUUID(), creditNoteId: cn });
    const o = await getOrder(L, order);
    const { id: fin } = await data<{ id: string }>('invoices.create', tok(L, 'owner'), {
      clientEventId: randomUUID(), customerId: L.p.customer, salesOrderId: order,
      lines: [{ description: 'Fabrication', qty: 1, unitPriceCentimes: 100000, vatRateBp: 2000, salesOrderLineId: o.lines[0]!.orderLineId }],
    });
    expect((await getInvoice(L, fin)).deductions).toHaveLength(1);
    const shared = (id: string) =>
      t.asUser(L.as('owner'), async (q) => {
        try {
          await readUblSource(q as unknown as UblQuery, id);
          return 'built';
        } catch (e) {
          if (e instanceof EinvoiceError) return e.code;
          throw e;
        }
      });
    for (const id of [dep, cn, fin]) {
      expect(await shared(id), id).toBe('einvoice_deposit_unsupported');
      const r = await ubl(L, id);
      expect(r.statusCode, r.body).toBe(422);
      expect(r.json()).toEqual({ code: 'einvoice_deposit_unsupported' });
    }
    // the credit note PDF: a credit note on a deposit says Net à rembourser
    expect(await pdfOf(L, cn)).toContain('Net à rembourser');
    expect((await data<{ corrects: { isDeposit?: boolean } }>('invoices.get', tok(L, 'owner'), { invoiceId: cn })).corrects.isDeposit).toBe(true);
  });

  it('posted deposit -> available on the order; the final invoice deducts it; PDFs and UBL as decided', async () => {
    const order = await newOrder(L);
    const dep = idOf(await deposit(L, order, { percentBp: 3000 }));
    await post(L, dep);
    const posted = await getInvoice(L, dep);
    expect(posted.status).toBe('posted');
    expect(posted.displayNumber).toMatch(/^FA-\d{4}-\d{4}$/);
    expect((await getOrder(L, order)).depositsAvailableCentimes).toBe(52500);
    // 1571: what an Avoir may still take of each deposit line (nothing deducted yet: the whole line)
    expect(posted.lines.map((l) => l.creditLeftTtcCentimes)).toEqual(posted.lines.map((l) => l.ttcCentimes));

    // deposit PDF: title, order, percentage
    const depText = await pdfOf(L, dep);
    const o = await getOrder(L, order);
    expect(depText).toContain(`Facture d'acompte ${posted.displayNumber}`);
    expect(depText).toContain(`Bon de commande : ${o.displayNumber} du `);
    expect(depText).toContain('Montant TTC du bon de commande : 1 750,00 DH');
    expect(depText).toContain('525,00 DH');
    expect(depText.replace(/\s+/g, ' ')).toContain(`Acompte de 30 % sur le bon de commande ${o.displayNumber} du `);

    // final invoice of every order line: the deposit is deducted per rate
    const { id: fin } = await data<{ id: string }>('invoices.create', tok(L, 'owner'), {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      salesOrderId: order,
      lines: o.lines.map((l, i) => ({
        description: TWO_RATES[i]!.description, qty: 1, unitPriceCentimes: TWO_RATES[i]!.unit_price_centimes, vatRateBp: TWO_RATES[i]!.vat_rate_bp, salesOrderLineId: l.orderLineId,
      })),
    });
    const final = await getInvoice(L, fin);
    expect(final.isDeposit).toBe(false);
    expect(final.ttcCentimes).toBe(175000 - 52500);
    const deductionLines = final.lines.filter((l) => l.deductsInvoiceId === dep);
    expect(deductionLines.map((l) => l.ttcCentimes).reduce((a, b) => a + b, 0)).toBe(-52500);
    expect(final.deductions).toEqual([
      expect.objectContaining({ invoiceId: dep, displayNumber: posted.displayNumber, htCentimes: -45000, vatCentimes: -7500, ttcCentimes: -52500 }),
    ]);
    expect(final.deductions![0]!.vatBreakdown).toEqual([
      { vatRateBp: 1000, htCentimes: -15000, vatCentimes: -1500 },
      { vatRateBp: 2000, htCentimes: -30000, vatCentimes: -6000 },
    ]);
    expect((await getOrder(L, order)).depositsAvailableCentimes).toBe(0);

    await post(L, fin);
    expect((await getInvoice(L, dep)).lines.map((l) => l.creditLeftTtcCentimes)).toEqual([0, 0]); // 1571: all deducted
    const finalPosted = await getInvoice(L, fin);
    expect(finalPosted.lines.some((l) => 'creditLeftTtcCentimes' in l)).toBe(false); // not a deposit: absent
    const finText = await pdfOf(L, fin);
    expect(finText).toContain(`Facture ${finalPosted.displayNumber}`);
    expect(finText).toContain(`Acompte ${posted.displayNumber} du ${posted.invoiceDate!.split('-').reverse().join('/')}`);
    // 1571: the block names the bon de commande of the deposit
    expect(finText.replace(/\s+/g, ' ')).toContain(`· Bon de commande ${o.displayNumber}`);
    expect(final.deductions![0]!.orderDisplayNumber).toBe(o.displayNumber);
    expect(finText).toContain('Net à payer');
    expect(finText).toContain('1 225,00 DH');
    expect(finText).toContain('-525,00 DH');

    // 1571: the customer statement names the deposit (isDeposit on its line only)
    const st = await data<{ lines: { kind: string; documentId: string; isDeposit?: boolean }[] }>('customers.statement', tok(L, 'owner'), {
      customerId: L.p.customer,
      from: '2000-01-01',
      to: '2100-12-31',
    });
    expect(st.lines.find((l) => l.documentId === dep)).toMatchObject({ kind: 'invoice', isDeposit: true });
    expect(st.lines.find((l) => l.documentId === fin)).not.toHaveProperty('isDeposit');

    // e-invoice: refused for the deposit and for the final invoice (lead decision 2)
    for (const id of [dep, fin]) {
      const r = await ubl(L, id);
      expect(r.statusCode, r.body).toBe(422);
      expect(r.json()).toEqual({ code: 'einvoice_deposit_unsupported' });
    }
  });

  it('1571: a credit note with a fractional quantity on a deposit line is stored qty 1 at the credited TTC; a retry gives the same one', async () => {
    const order = await newOrder(L);
    const dep = idOf(await deposit(L, order, { percentBp: 2000 }));
    await post(L, dep);
    const depLine = (await getInvoice(L, dep)).lines.find((l) => l.vatRateBp === 2000)! as unknown as { lineId: string; ttcCentimes: number };
    const share = Math.round(depLine.ttcCentimes * 0.3);
    const payload = { clientEventId: randomUUID(), invoiceId: dep, lines: [{ invoiceLineId: depLine.lineId, qty: 0.3 }], date: null };
    const { id: cn } = await data<{ id: string }>('credit_notes.create', tok(L, 'owner'), payload);
    const read = await getInvoice(L, cn);
    const lines = read.lines as unknown as { qty: string; unitPriceCentimes: number; htCentimes: number; vatCentimes: number; ttcCentimes: number }[];
    expect(lines).toHaveLength(1);
    expect(Number(lines[0]!.qty)).toBe(1);
    expect(lines[0]!.unitPriceCentimes).toBe(share);
    expect(lines[0]!.ttcCentimes).toBe(share);
    expect(lines[0]!.htCentimes + lines[0]!.vatCentimes).toBe(share);
    expect(read.ttcCentimes).toBe(share);
    // the same event again: the same draft, nothing new
    expect((await data<{ id: string }>('credit_notes.create', tok(L, 'owner'), payload)).id).toBe(cn);
    const after = (await getInvoice(L, dep)).lines.find((l) => l.vatRateBp === 2000)!;
    expect(after.creditLeftTtcCentimes).toBe(depLine.ttcCentimes - share);
  });

  it('an ordinary invoice of the same company still exports UBL and reads isDeposit false', async () => {
    const order = await newOrder(L, [TWO_RATES[0]!]);
    const o = await getOrder(L, order);
    const { id } = await data<{ id: string }>('invoices.create', tok(L, 'owner'), {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      salesOrderId: order,
      lines: [{ description: 'Fabrication', qty: 1, unitPriceCentimes: 100000, vatRateBp: 2000, salesOrderLineId: o.lines[0]!.orderLineId }],
    });
    await post(L, id);
    const inv = await getInvoice(L, id);
    expect(inv.isDeposit).toBe(false);
    expect(inv.deductions).toEqual([]);
    expect(inv.lines.every((l) => l.deductsInvoiceId === null)).toBe(true);
    expect((await getOrder(L, order)).invoices[0]!.isDeposit).toBe(false);
    const r = await ubl(L, id);
    expect(r.statusCode, r.body).toBe(200);
  });
});
