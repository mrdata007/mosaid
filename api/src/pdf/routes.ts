// POST /v1/documents/:kind/:id/pdf -> { fileId, bytes } (Plan 4b V9). A POST makes the file; the
// browser or phone then reads it with GET /v1/files/:fileId (document kind, permission-checked by
// the files policy). Everything is read AS THE CALLER through registry ops (quotes.get /
// deliveries.get / invoices.get: sales.view, company term; documents.legal), so another company's id
// or a role without sales.view gets the same 404 / 403 as the ops.
// Drafts (and invoices not posted) carry "BROUILLON — sans valeur" and no number; a cancelled quote or
// delivery note carries "ANNULÉ" in the same place (its number if it has one). A posted invoice's
// PDF gets a fixed file id derived from the invoice id and is made once: asking again returns it.
// A sales order ("Bon de commande", verdict V4 §5; orders.get: sales.view): BC number, quantities in
// the line unit (the ordered qty, never Livré / Facturé), server totals, ANNULÉ when cancelled; not
// an invoice (no "Facture", no "Pro forma"). Its file id is an HMAC of the order id AND the PDF's
// hash: the same content asked again gives the same file (no duplicate); a change (cancel, new
// customer details) gives a new file instead of a clash.
// A3d: purchase_order / rfq (purchase_orders.get + documents.legal_purchase: purchases.view), file id
// fixed the same way as an order's (kind, id and content).
// MP1b: tender = the bordereau des prix / détail estimatif (documents.tender_bordereau: tenders.view,
// company term; HT lines, VAT per lot and rate, TTC, amounts in words, all from the database; never a
// cost). Before the filing it carries "Document de travail — non déposé" and no number; a cancelled
// tender ANNULÉ; filed / won / lost: no mark, the filing time printed. File id fixed by tender + content.
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { CANCELLED_MARK, PdfDocumentBody, PdfDocumentParams } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError, mapDbError } from '../errors.js';
import { inTransaction, runOp, type SessionResolver } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import { publishThenRegister, type FileStore } from '../files/store.js';
import { BORDEREAU_DRAFT_MARK, renderBordereau, type BordereauFigures, type BordereauGroup } from './bordereau.js';
import { registerPayslipPdfRoute } from './payslip-route.js';
import { registerPlanInvoicePdfRoute } from './plan-invoice-route.js';
import { renderRemittanceSlip, type RemittanceSlipLine } from './remittance-slip.js';
import { loadLetterhead } from './letterhead-load.js';
import { CURRENCY_LABEL, legalLines, money, partyOf, renderPdf, type PdfDoc, type PdfLang } from './render.js';

export interface PdfDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  files: FileStore;
  cookies: WebCookies;
  ipMax: number;
  /** Server secret for PDF file ids (derived from PIN_PEPPER in server.ts). */
  idKey: Buffer;
}

/**
 * The invoice PDF layout version. A posted invoice's PDF is made once at a fixed id and an existing file there is
 * only reused when it is byte-identical (else 409, review M1), so a layout change must move the id:
 *   v2 (W3-A1): adds the VAT per rate and the payment terms;
 *   v3 (D6): seller name printed once, legal form not repeated when in name, RC includes court city.
 *   v4 (F20): the unit price heading identifies the document's stored HT or TTC basis.
 * Old files stay where they are and are re-served only when byte-identical.
 */
export const INVOICE_PDF_LAYOUT = 'v4';

/**
 * A v4-shaped uuid fixed for one posted invoice (and one layout version): an HMAC of a server secret, so no
 * client can know it in advance and place a file there (review M1).
 */
export function postedInvoiceFileId(invoiceId: string, key: Buffer, layout: 'v1' | 'v2' | 'v3' | typeof INVOICE_PDF_LAYOUT = INVOICE_PDF_LAYOUT, letterheadId: string | null = null): string {
  // 1605: on a letterhead, one file per picture (:lh1 = the letterhead layout); the plain file keeps its id and its bytes.
  const paper = letterheadId ? `:lh1:${letterheadId}` : '';
  // v1 (before W3-A1) had no version in the input
  const h = createHmac('sha256', key).update(layout === 'v1' ? `mosaid-pdf:invoice:${invoiceId}` : `mosaid-pdf:invoice:${layout}:${invoiceId}${paper}`).digest('hex');
  const v = (parseInt(h[16]!, 16) & 0x3) | 0x8;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${v.toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** File id of an order PDF: fixed for one order and one exact content (see the header). */
export function orderFileId(orderId: string, sha256: string, key: Buffer, kind: 'order' | 'purchase_order' | 'rfq' | 'tender' | 'bank_deposit' = 'order'): string {
  const h = createHmac('sha256', key).update(`mosaid-pdf:${kind}:${orderId}:${sha256}`).digest('hex');
  const v = (parseInt(h[16]!, 16) & 0x3) | 0x8;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${v.toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export interface Header {
  pricesIncludeVat?: boolean;
  number: number | null;
  year: number | null;
  status: string;
  customerId: string;
  customerName: string;
  htCentimes?: number;
  vatCentimes?: number;
  ttcCentimes?: number;
  quoteDate?: string | null;
  validUntil?: string | null;
  deliveryDate?: string;
  returnDate?: string;
  deliveryNoteNumber?: string | null;
  invoiceDate?: string | null;
  dueDate?: string | null;
  orderDate?: string;
  createdAt?: string;
  displayNumber?: string | null;
  kind?: string;
  /** invoices.get on a credit note: the invoice it corrects (FIN-05.2, CGI art. 145). */
  corrects?: { displayNumber: string | null; invoiceDate: string | null; isDeposit?: boolean } | null;
  /** invoices.get (W3-A1): stated payment terms, printed beside the due date. */
  paymentTermsText?: string | null;
  /** invoices.get (W3-A1): base HT and VAT per rate, summed by the database from the stored lines. */
  vatBreakdown?: { vatRateBp: number; htCentimes: number; vatCentimes: number }[];
  /** invoices.get (1568): a facture d'acompte, and the order it is a deposit on. */
  isDeposit?: boolean;
  depositOf?: { displayNumber: string | null; orderDate: string; orderTtcCentimes: number; percentBp: number | null } | null;
  /** invoices.get (1568): the deposits this document deducts (sums of its deduction lines, negative). */
  deductions?: {
    displayNumber: string | null;
    invoiceDate: string | null;
    /** invoices.get (1571): the printed number of the bon de commande the deposit is on. */
    orderDisplayNumber?: string | null;
    htCentimes: number;
    vatCentimes: number;
    ttcCentimes: number;
    vatBreakdown: { vatRateBp: number; htCentimes: number; vatCentimes: number }[];
  }[];
  lines: {
    description: string;
    qty: string;
    unitPriceCentimes?: number;
    listPriceCentimes?: number | null;
    discountBp?: number | null;
    vatRateBp?: number;
    htCentimes?: number;
    vatExemptionArticle?: string | null;
    vatOutOfScope?: boolean;
    vatExemptionNote?: string | null;
    /** invoices.get (1568): set on a deduction line (printed in its deposit's block, not among the lines). */
    deductsInvoiceId?: string | null;
  }[];
}

const frDate = (iso: string | null | undefined): string | null => (iso ? iso.split('-').reverse().join('/') : null);

/** purchase_orders.get as the PDF reads it (A3d). */
export interface PoHeader {
  pricesIncludeVat: boolean;
  displayNumber: string | null;
  status: string;
  supplierId: string;
  supplierName: string;
  supplierRef: string | null;
  orderDate: string | null;
  expectedDate: string | null;
  createdAt: string;
  htCentimes: number;
  vatCentimes: number;
  totalCentimes: number;
  lines: { itemName: string; qty: string; unitPriceCentimes: number | null; vatRateBp: number | null; htCentimes: number }[];
}

export interface PoLegal {
  companyName: string;
  company: Record<string, unknown> | null;
  supplier: Record<string, unknown> | null;
}

/** The RFQ is a request for the supplier's price. Keep every amount out of its PDF model. */
export function purchasePdfDoc(kind: 'purchase_order' | 'rfq', po: PoHeader, legal: PoLegal, lang: PdfLang = 'fr'): PdfDoc {
  const rfq = kind === 'rfq';
  const ar = lang === 'ar';
  const dates: [string, string][] = [];
  const date = frDate(po.orderDate ?? po.createdAt.slice(0, 10));
  if (date) dates.push([ar ? 'التاريخ' : 'Date', date]);
  const expected = frDate(po.expectedDate);
  if (expected) dates.push([ar ? 'التسليم المتوقع' : 'Livraison prévue', expected]);
  if (po.supplierRef) dates.push([ar ? 'مرجع المورد' : 'Réf. fournisseur', po.supplierRef]);
  const draft = !rfq && po.status === 'draft';
  return {
    lang,
    title: rfq ? (ar ? 'طلب عرض سعر' : 'Demande de prix') : (ar ? 'أمر شراء' : 'Bon de commande'),
    number: draft ? null : po.displayNumber,
    dates,
    draft,
    cancelled: po.status === 'cancelled',
    seller: partyOf(legal.company, legal.companyName, lang),
    buyer: partyOf(legal.supplier, po.supplierName, lang),
    lines: po.lines.map((l) => ({
      description: l.itemName,
      qty: l.qty,
      ...(rfq ? {} : { unitPriceCentimes: l.unitPriceCentimes, vatRateBp: l.vatRateBp, htCentimes: l.htCentimes }),
    })),
    unitPriceBasis: rfq ? null : po.pricesIncludeVat ? 'TTC' : 'HT',
    totals: rfq ? null : { ht: po.htCentimes, vat: po.vatCentimes, ttc: po.totalCentimes },
    creationDate: new Date(po.createdAt),
  };
}

/** documents.legal as the PDF reads it. */
export interface LegalAnswer {
  companyName: string;
  seller: Record<string, unknown> | null;
  buyer: Record<string, unknown> | null;
  sellerSnapshot: Record<string, unknown> | null;
  buyerSnapshot: Record<string, unknown> | null;
  /** The customer's preferred language (customers.preferred_language; the column defaults to 'fr'). */
  buyerLanguage?: PdfLang | null;
}

/**
 * Which language a quote prints in (#444). The customer's language wins when it is Arabic; otherwise the language of the
 * session that asked for the PDF (the body's `lang`); with neither, French. Why "Arabic wins" and not "set wins": the
 * customer's column is NOT NULL and defaults to 'fr', so a French value cannot be told from "never chosen"; treating it as
 * a choice would print French in every Arabic session, which is the bug. The Calculateur annex (#387) reads the customer's
 * language alone (French by default); on a customer with no Arabic choice it can still differ from the quote's print.
 */
export function quoteLanguage(customer: PdfLang | null | undefined, session: PdfLang | null | undefined): PdfLang {
  return customer === 'ar' ? 'ar' : (session ?? 'fr');
}

const QUOTE_WORDS = {
  fr: { title: 'Devis', date: 'Date', validUntil: "Valable jusqu'au", due: 'Échéance' },
  ar: { title: 'عرض أثمان', date: 'التاريخ', validUntil: 'صالح إلى غاية', due: 'تاريخ الاستحقاق' },
} as const;

/**
 * 1570: words of a facture d'acompte and of the deposit blocks of a final invoice. The Arabic words are suggestions
 * awaiting the owner's review (lead decision 3, 2026-12-17). Today the route prints every invoice in French; the
 * Arabic words are used only when a caller passes 'ar' for a deposit document.
 */
const DEPOSIT_WORDS = {
  fr: {
    title: "Facture d'acompte",
    invoice: 'Facture',
    paymentTerms: 'Conditions de paiement',
    order: 'Bon de commande',
    orderTtc: 'Montant TTC du bon de commande',
    rate: "Taux de l'acompte",
    of: 'du',
    block: (number: string, date: string | null) => (date ? `Acompte ${number} du ${date}` : `Acompte ${number}`),
    /** 1571: the block names the bon de commande of the deposit. */
    blockOrder: (block: string, order: string) => `${block} · Bon de commande ${order}`,
  },
  ar: {
    title: 'فاتورة دفعة مسبقة',
    invoice: 'فاتورة',
    paymentTerms: 'شروط الأداء',
    order: 'الطلبية',
    orderTtc: 'مبلغ الطلبية (TTC)',
    rate: 'نسبة الدفعة المسبقة',
    of: 'بتاريخ',
    block: (number: string, date: string | null) => (date ? `دفعة مسبقة ${number} بتاريخ ${date}` : `دفعة مسبقة ${number}`),
    blockOrder: (block: string, order: string) => `${block} · الطلبية ${order}`,
  },
} as const;
const DEPOSIT_PCT = (bp: number) => `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 2).replace('.', ',')} %`;

export type SalesPdfKind = 'quote' | 'delivery_note' | 'delivery_return' | 'order' | 'invoice' | 'order_proforma' | 'quote_proforma';

/** The PdfDoc of a sales document from what the ops answered (pure: nothing read here). */
export function salesPdfDoc(kind: SalesPdfKind, h: Header, legal: LegalAnswer, now: Date, lang: PdfLang = 'fr'): { doc: PdfDoc; posted: boolean } {
  const proForma = kind === 'order_proforma' || kind === 'quote_proforma';
  // 1570: a facture d'acompte, or a document deducting deposits (final invoice; credit note giving one back).
  const deductions = kind === 'invoice' ? (h.deductions ?? []) : [];
  const deposit = kind === 'invoice' && h.kind === 'invoice' && h.isDeposit === true;
  // 1570: a credit note with deposit content (on a deposit invoice, or giving deductions back) -> "Net à rembourser".
  const refund = kind === 'invoice' && h.kind === 'credit_note' && (h.corrects?.isDeposit === true || deductions.length > 0);
  const depositDoc = deposit || deductions.length > 0 || refund;
  // Ordinary invoices stay French (their bytes as before); the deposit documents can print in Arabic (renderer ready).
  const bilingual = kind === 'quote' || kind === 'order' || proForma || depositDoc;
  const dw = DEPOSIT_WORDS[lang];
  const qw = QUOTE_WORDS[bilingual ? lang : 'fr'];
  const posted = kind === 'invoice' && h.status === 'posted';

  const seller = posted && legal.sellerSnapshot ? legal.sellerSnapshot : legal.seller;
  const buyer = posted && legal.buyerSnapshot ? legal.buyerSnapshot : legal.buyer;
  const draft = kind === 'invoice' ? !posted : !proForma && h.status === 'draft';
  const cancelled = kind !== 'invoice' && h.status === 'cancelled';
  const title =
    proForma ? (lang === 'ar' ? 'فاتورة أولية' : 'FACTURE PRO FORMA') : kind === 'quote'
      ? qw.title
      : kind === 'delivery_note'
        ? 'Bon de livraison'
        : kind === 'delivery_return'
          ? 'Bon de retour'
        : kind === 'order'
          ? (lang === 'ar' ? 'طلبية' : 'Bon de commande')
          : h.kind === 'credit_note'
            ? 'Avoir'
            : deposit
              ? dw.title
              : depositDoc && lang === 'ar'
                ? dw.invoice
                : 'Facture';
  // The printed number comes from the database (invoices: stored; quotes / delivery notes: 0056
  // DV- / BL-YYYY-NNNN); the PDF never builds it.
  // A pro forma only references its source. It never carries an invoice number.
  const number = draft || proForma ? null : (h.displayNumber ?? null);
  const dates: [string, string][] = [];
  if (proForma && h.status !== 'draft' && h.displayNumber) {
    const source = kind === 'quote_proforma' ? qw.title : (lang === 'ar' ? 'طلبية' : 'Bon de commande');
    dates.push([source, h.displayNumber]);
  }
  const add = (k: string, v: string | null | undefined) => {
    const f = frDate(v);
    if (f) dates.push([k, f]);
  };
  add(qw.date, h.quoteDate ?? h.deliveryDate ?? h.returnDate ?? h.invoiceDate ?? h.orderDate);
  // 0168: a bon de retour names the delivery note it comes from (BL-YYYY-NNNN).
  if (kind === 'delivery_return' && h.deliveryNoteNumber) dates.push(['Bon de livraison', h.deliveryNoteNumber]);
  // FIN-05.2 (CGI art. 145): an avoir names the invoice it corrects, with its date.
  if (kind === 'invoice' && h.kind === 'credit_note' && h.corrects?.displayNumber) {
    const of = frDate(h.corrects.invoiceDate);
    dates.push(['Facture corrigée', of ? `${h.corrects.displayNumber} du ${of}` : h.corrects.displayNumber]);
  }
  // 1568 (CGI art. 145 mentions of a deposit): the order (number and date) and the percentage or the amount asked.
  if (deposit && h.depositOf) {
    const od = frDate(h.depositOf.orderDate);
    const on = h.depositOf.displayNumber ?? '';
    dates.push([dw.order, od ? `${on} ${dw.of} ${od}` : on]);
    // The deposit itself is the document's Total TTC; the percentage when the database gives it (the lines name it too).
    dates.push([dw.orderTtc, `${money(h.depositOf.orderTtcCentimes)} ${CURRENCY_LABEL}`]);
    if (h.depositOf.percentBp !== null) dates.push([dw.rate, DEPOSIT_PCT(h.depositOf.percentBp)]);
  }
  add(qw.validUntil, h.validUntil);
  add(qw.due, h.dueDate);
  // W3-A1: the stated payment terms, beside the due date (invoices and credit notes).
  if (kind === 'invoice' && h.paymentTermsText) dates.push([depositDoc ? dw.paymentTerms : 'Conditions de paiement', h.paymentTermsText]);

  // 1570: with deductions, the totals and VAT per rate printed above the deposit blocks are the document's own lines
  // before deduction = the stored header (net) minus the deduction sums the database gave (per rate likewise).
  const sumOf = (k: 'htCentimes' | 'vatCentimes' | 'ttcCentimes') => deductions.reduce((t, x) => t + x[k], 0);
  const before = { ht: (h.htCentimes ?? 0) - sumOf('htCentimes'), vat: (h.vatCentimes ?? 0) - sumOf('vatCentimes'), ttc: (h.ttcCentimes ?? 0) - sumOf('ttcCentimes') };
  const beforeBreakdown = (h.vatBreakdown ?? []).map((r) => {
    const taken = deductions.flatMap((x) => x.vatBreakdown).filter((x) => x.vatRateBp === r.vatRateBp);
    return {
      rateBp: r.vatRateBp,
      htCentimes: r.htCentimes - taken.reduce((t, x) => t + x.htCentimes, 0),
      vatCentimes: r.vatCentimes - taken.reduce((t, x) => t + x.vatCentimes, 0),
    };
  });

  const doc: PdfDoc = {
    title,
    unitPriceBasis: h.pricesIncludeVat === undefined ? null : h.pricesIncludeVat ? 'TTC' : 'HT',
    number,
    dates,
    draft,
    cancelled,
    seller: partyOf(seller, legal.companyName, bilingual ? lang : undefined),
    buyer: partyOf(buyer, h.customerName, bilingual ? lang : undefined),
    legacySeller: { name: (seller?.legal_name as string | undefined) ?? legal.companyName, lines: legalLines(seller, { legacy: true }) },
    legacyBuyer: { name: (buyer?.legal_name as string | undefined) ?? h.customerName, lines: legalLines({ ...(buyer ?? {}), legal_name: null }, { legacy: true }) },
    // Order lines: the ordered quantity in the line unit (qty), not the progress fields. 1570: deduction lines are
    // printed in their deposit's block below the totals, not here.
    lines: (deductions.length > 0 ? h.lines.filter((l) => !l.deductsInvoiceId) : h.lines).map((l) => ({
      description: l.description,
      qty: l.qty,
      unitPriceCentimes: l.unitPriceCentimes,
      listPriceCentimes: l.listPriceCentimes,
      discountBp: l.discountBp,
      vatRateBp: l.vatRateBp,
      htCentimes: l.htCentimes,
      vatEvidence: l.vatExemptionArticle || l.vatOutOfScope ? l.vatExemptionNote : null,
    })),
    totals:
      kind === 'delivery_note' || kind === 'delivery_return'
        ? null
        : deductions.length > 0
          ? before
          : { ht: h.htCentimes ?? 0, vat: h.vatCentimes ?? 0, ttc: h.ttcCentimes ?? 0 },
    // W3-A1: invoices and credit notes print the VAT per rate (display of what the database summed).
    vatBreakdown:
      kind === 'invoice'
        ? deductions.length > 0
          ? beforeBreakdown
          : (h.vatBreakdown ?? []).map((r) => ({ rateBp: r.vatRateBp, htCentimes: r.htCentimes, vatCentimes: r.vatCentimes }))
        : null,
    ...(deductions.length > 0
      ? {
          deductions: deductions.map((x) => {
            const block = dw.block(x.displayNumber ?? '', frDate(x.invoiceDate));
            // 1571: the bon de commande of the deposit on its block; the v4 label kept to recognise a stored file
            return {
              label: x.orderDisplayNumber ? dw.blockOrder(block, x.orderDisplayNumber) : block,
              ...(x.orderDisplayNumber ? { legacyLabel: block } : {}),
            vatBreakdown: x.vatBreakdown.map((r) => ({ rateBp: r.vatRateBp, htCentimes: r.htCentimes, vatCentimes: r.vatCentimes })),
              ht: x.htCentimes,
              vat: x.vatCentimes,
              ttc: x.ttcCentimes,
            };
          }),
          ...(h.kind === 'credit_note' ? { deductionsRestored: true } : {}),
          // The stored header: what is left to pay after the deductions.
          net: { ht: h.htCentimes ?? 0, vat: h.vatCentimes ?? 0, ttc: h.ttcCentimes ?? 0 },
        }
      : {}),
    // Fixed for a posted invoice and for an order, so the same content gives the same bytes.
    creationDate:
      posted && h.invoiceDate
        ? new Date(`${h.invoiceDate}T00:00:00Z`)
        : kind === 'order' && h.createdAt
          ? new Date(h.createdAt)
          : now,
    ...(refund ? { refund: true } : {}),
    ...(bilingual && lang === 'ar' ? { lang } : {}),
  };
  return { doc, posted };
}

/**
 * The invoice PDF as layout v1 drew it (before W3-A1): legacy seller header, no VAT per rate, no payment terms,
 * buyer and lines at their fixed places. Used only to recognise a v1 file already stored for a posted invoice.
 */
export function invoiceLayoutV1(doc: PdfDoc): PdfDoc {
  return {
    ...invoiceLayoutV3(doc),
    seller: doc.legacySeller ?? doc.seller,
    buyer: doc.legacyBuyer ?? doc.buyer,
    vatBreakdown: null,
    dates: doc.dates.filter(([k]) => k !== 'Conditions de paiement'),
    legacyLayout: true,
  };
}

/**
 * The invoice PDF as layout v2 drew it (W3-A1, before D6): VAT per rate and payment terms with the legacy seller
 * and buyer headers. Used only to recognise a v2 file already stored for a posted invoice (same bytes = served).
 */
export function invoiceLayoutV2(doc: PdfDoc): PdfDoc {
  return { ...invoiceLayoutV3(doc), seller: doc.legacySeller ?? doc.seller, buyer: doc.legacyBuyer ?? doc.buyer };
}

export function invoiceLayoutV3(doc: PdfDoc): PdfDoc {
  return { ...doc, unitPriceBasis: null };
}

/**
 * 1571: a final invoice printed at v4 before its deduction blocks named the bon de commande. Same id (v4), so a file
 * already stored there is recognised by this rendering (same bytes = served); null when the document has no such block
 * (nothing else changed: no second rendering).
 */
export function invoiceLayoutV4NoOrder(doc: PdfDoc): PdfDoc | null {
  if (!doc.deductions?.some((x) => x.legacyLabel !== undefined)) return null;
  return { ...doc, deductions: doc.deductions.map(({ legacyLabel, ...x }) => ({ ...x, label: legacyLabel ?? x.label })) };
}

export function registerPdfRoutes(app: FastifyInstance, deps: PdfDeps): void {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const get = (name: string) => {
    const e = REGISTRY.get(name) ?? INTERNAL_REGISTRY.get(name);
    if (!e) throw new Error(`${name} missing`);
    return e;
  };
  const ops = {
    quote: get('quotes.get'),
    delivery_note: get('deliveries.get'),
    delivery_return: get('delivery_returns.get'),
    invoice: get('invoices.get'),
    order: get('orders.get'),
    purchase: get('purchase_orders.get'),
    legal: get('documents.legal'),
    legalPurchase: get('documents.legal_purchase'),
    bordereau: get('documents.tender_bordereau'),
    bankDeposit: get('documents.bank_deposit_pdf'),
    fileGet: get('files.get'),
    fileRegister: get('files.register_rendered'),
  };

  app.post('/v1/documents/:kind/:id/pdf', { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const p = PdfDocumentParams.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ code: 'invalid_input' });
    const { kind, id } = p.data;
    const body = PdfDocumentBody.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ code: 'invalid_input' });
    if (kind === 'bank_deposit') {
      const b = (await runOp(exec, ops.bankDeposit, token, { depositId: id })) as {
        companyName: string;
        company: Record<string, unknown> | null;
        createdAt: string;
        totalWordsFr: string;
        deposit: {
          status: 'draft' | 'done' | 'cancelled';
          displayNumber: string | null;
          bankName: string | null;
          bankAccount: string | null;
          depositedOn: string | null;
          totalCentimes: number;
          note: string | null;
          lines: RemittanceSlipLine[];
        };
      } | null;
      if (!b) return reply.code(404).send({ code: 'not_found' });
      const bytes = await renderRemittanceSlip({
        company: partyOf(b.company, b.companyName),
        status: b.deposit.status,
        displayNumber: b.deposit.displayNumber,
        bankName: b.deposit.bankName,
        bankAccount: b.deposit.bankAccount,
        depositedOn: b.deposit.depositedOn,
        totalCentimes: b.deposit.totalCentimes,
        totalWordsFr: b.totalWordsFr,
        note: b.deposit.note,
        lines: b.deposit.lines,
        creationDate: new Date(b.createdAt),
      });
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      return saveFixed(token, orderFileId(id, sha256, deps.idKey, 'bank_deposit'), bytes, sha256);
    }
    if (kind === 'tender') {
      const b = (await runOp(exec, ops.bordereau, token, { tenderId: id })) as {
        companyName: string;
        company: Record<string, unknown> | null;
        tender: {
          reference: string;
          object: string;
          buyerName: string;
          stage: string;
          submissionDeadlineLocal: string | null;
          submittedAtLocal: string | null;
          offerValidityDays: number | null;
          createdAt: string;
        };
        groups: BordereauGroup[];
        total: BordereauFigures;
      } | null;
      if (!b) return reply.code(404).send({ code: 'not_found' });
      const filed = ['depose', 'gagne', 'perdu'].includes(b.tender.stage);
      // Casablanca wall-clock text from the server ('YYYY-MM-DDTHH:MM') -> '09/12/2030 à 10:00'.
      const local = (v: string | null) => (v ? `${v.slice(0, 10).split('-').reverse().join('/')} à ${v.slice(11, 16)}` : null);
      const dates: [string, string][] = [];
      const deadline = local(b.tender.submissionDeadlineLocal);
      if (deadline) dates.push(['Date limite de dépôt', deadline]);
      const submitted = local(b.tender.submittedAtLocal);
      if (filed && submitted) dates.push(['Offre déposée le', submitted]);
      if (b.tender.offerValidityDays) dates.push(["Validité de l'offre", `${b.tender.offerValidityDays} ${b.tender.offerValidityDays <= 1 ? 'jour' : 'jours'}`]);
      const bytes = await renderBordereau({
        letterhead: await loadLetterhead(deps, token),
        company: partyOf(b.company, b.companyName),
        reference: b.tender.reference,
        object: b.tender.object,
        buyerName: b.tender.buyerName,
        dates,
        mark: b.tender.stage === 'annule' ? CANCELLED_MARK : filed ? null : BORDEREAU_DRAFT_MARK,
        groups: b.groups,
        total: b.total,
        creationDate: new Date(b.tender.createdAt),
      });
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      return saveFixed(token, orderFileId(id, sha256, deps.idKey, 'tender'), bytes, sha256);
    }
    if (kind === 'purchase_order' || kind === 'rfq') {
      // A3d: a purchase order ("Bon de commande", prices) or a request for quotation ("Demande de prix", no
      // prices, as Odoo's): our company issues it (left), the supplier receives it (right). A draft order
      // carries the draft mark; a request never does (it is a draft by nature). Cancelled -> ANNULÉ.
      const po = (await runOp(exec, ops.purchase, token, { purchaseOrderId: id })) as PoHeader | null;
      if (!po) return reply.code(404).send({ code: 'not_found' });
      const legal = (await runOp(exec, ops.legalPurchase, token, { supplierId: po.supplierId })) as PoLegal;
      const bytes = await renderPdf({ ...purchasePdfDoc(kind, po, legal), letterhead: await loadLetterhead(deps, token) });
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      return saveFixed(token, orderFileId(id, sha256, deps.idKey, kind), bytes, sha256);
    }
    const input =
      kind === 'quote'
        ? { quoteId: id }
        : kind === 'delivery_note'
          ? { deliveryNoteId: id }
          : kind === 'delivery_return'
            ? { deliveryReturnId: id }
            : kind === 'order'
              ? { orderId: id }
              : { invoiceId: id };
    const h = (await runOp(exec, ops[kind], token, input)) as Header | null;
    if (!h) return reply.code(404).send({ code: 'not_found' });

    if (kind === 'invoice' && h.kind === 'opening') {
      return reply.code(409).send({ code: 'opening_not_issued', message: 'Un solde d’ouverture est un montant repris. Aucune facture ne peut être émise pour ce solde.' });
    }
    const legal = (await runOp(exec, ops.legal, token, { customerId: h.customerId, invoiceId: kind === 'invoice' ? id : null })) as LegalAnswer;
    // Only quote downloads follow the session. A recipient language chosen in the email
    // dialog applies to its attachment, never to the ordinary order download (#444).
    const lang = kind === 'quote' ? quoteLanguage(legal.buyerLanguage, body.data.lang) : 'fr';
    const { doc, posted } = salesPdfDoc(kind, h, legal, deps.now(), lang);
    const letterhead = await loadLetterhead(deps, token);
    // On a letterhead the older plain prints are not looked for: the paper asked for is the one on the letterhead.
    if (posted && !letterhead) {
      // A posted invoice already printed with an older layout is served from that stored file
      // (byte-identical re-print), only when it matches the exact legacy rendering of this invoice (kind, mime, hash).
      for (const [ver, toLegacy] of [
        ['v1', invoiceLayoutV1],
        ['v2', invoiceLayoutV2],
        ['v3', invoiceLayoutV3],
      ] as const) {
        const legacyId = postedInvoiceFileId(id, deps.idKey, ver);
        const stored = (await runOp(exec, ops.fileGet, token, { id: legacyId })) as { kind: string; mime: string; sha256: string; bytes: number } | null;
        if (stored && stored.kind === 'document' && stored.mime === 'application/pdf') {
          const legacy = await renderPdf(toLegacy(doc));
          if (stored.sha256 === createHash('sha256').update(legacy).digest('hex')) return { fileId: legacyId, bytes: stored.bytes };
        }
      }
      // 1571: a final invoice stored at v4 before its deduction blocks named the bon de commande: served as stored.
      const v4NoOrder = invoiceLayoutV4NoOrder(doc);
      if (v4NoOrder) {
        const v4Id = postedInvoiceFileId(id, deps.idKey);
        const stored = (await runOp(exec, ops.fileGet, token, { id: v4Id })) as { kind: string; mime: string; sha256: string; bytes: number } | null;
        if (stored && stored.kind === 'document' && stored.mime === 'application/pdf') {
          const legacy = await renderPdf(v4NoOrder);
          if (stored.sha256 === createHash('sha256').update(legacy).digest('hex')) return { fileId: v4Id, bytes: stored.bytes };
        }
      }
    }
    const bytes = await renderPdf({ ...doc, letterhead });
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    // fixed: a file id the server derives (posted invoice; order + content); an existing file there is reused.
    const fixed = posted || kind === 'order';
    const fileId = posted ? postedInvoiceFileId(id, deps.idKey, INVOICE_PDF_LAYOUT, letterhead?.id) : kind === 'order' ? orderFileId(id, sha256, deps.idKey) : randomUUID();
    return save(token, fileId, fixed, bytes, sha256);
  });

  // Payroll C7: the payslip PDF (answered, never stored; same scope and rate limit).
  registerPayslipPdfRoute(app, { pool: deps.pool, sessions: deps.sessions, now: deps.now, cookies: deps.cookies, ipMax: deps.ipMax });
  // 1455: the owner's RISMA invoice (answered, never stored).
  registerPlanInvoicePdfRoute(app, { pool: deps.pool, sessions: deps.sessions, now: deps.now, cookies: deps.cookies, ipMax: deps.ipMax });

  const saveFixed = (token: string, fileId: string, bytes: Buffer, sha256: string) => save(token, fileId, true, bytes, sha256);

  async function save(token: string, fileId: string, fixed: boolean, bytes: Buffer, sha256: string): Promise<{ fileId: string; bytes: number }> {
    // A posted invoice renders to the same bytes every time: an existing file at its id is returned
    // only when it is exactly that PDF (kind, mime, hash); anything else there is refused.
    type Row = { kind: string; mime: string; sha256: string; bytes: number } | null;
    const sameFile = (r: Row) => r !== null && r.kind === 'document' && r.mime === 'application/pdf' && r.sha256 === sha256;
    if (fixed) {
      const existing = (await runOp(exec, ops.fileGet, token, { id: fileId })) as Row;
      if (existing) {
        if (!sameFile(existing)) throw new ApiError(409, 'invalid_event');
        return { fileId, bytes: existing.bytes };
      }
    }
    const staged = await deps.files.stage(bytes);
    try {
      // 0060: a read-only (expired trial) company may still print: this one registration of the
      // server-rendered PDF is let through (never when blocked: the reads above already refused).
      // So a read-only company can still create `files` rows by re-rendering. Posted invoices and
      // orders are deduped (file id fixed by the document + sha256: same content -> same row, see
      // `fixed` above); quotes, delivery notes and draft invoices get a NEW row per render (random
      // id; their PDF carries the render time), bounded only by the daily file cap (quota_exceeded).
      // Pinned by api/test/plan-trial.test.ts.
      const session = await inTransaction(deps.pool, (conn) => deps.sessions(conn, token));
      if (!session) throw new ApiError(401, 'no_session');
      await publishThenRegister(deps.files, staged, session.companyId, fileId, async () =>
        (await runOp(
          exec,
          ops.fileRegister,
          token,
          { id: fileId, bytes: bytes.length, sha256 },
          { allowWriteWhenReadOnly: true },
        )) as { companyId: string },
      // A fixed id's blob is never removed: its bytes are the same for every request (id fixed by the
      // content), and another request may have registered a row on it meanwhile (review #58). An orphan is harmless.
      () => fixed);
    } catch (e) {
      await staged.discard();
      // Two people asking at once: the other one registered the same PDF first (0048: another
      // creator -> invalid_event). Read it again; same bytes -> fine.
      if (fixed && mapDbError(e)?.code === 'invalid_event') {
        const again = (await runOp(exec, ops.fileGet, token, { id: fileId })) as Row;
        if (sameFile(again)) return { fileId, bytes: bytes.length };
      }
      throw e;
    }
    return { fileId, bytes: bytes.length };
  }
}
