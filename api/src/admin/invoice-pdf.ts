// The RISMA invoice of one subscription payment (1391/1392), drawn by the existing invoice renderer (pdf/render.ts).
// Every value is read from the stored payment (staff.payment_invoice): the figures, the buyer AND the seller, all frozen when the
// payment was recorded, so the same payment gives the same bytes whatever the settings become. Nothing is computed here but
// formatting. A negotiated price shows the list price line and a « Remise » line with its reason. The first quarterly invoice of a
// company also carries the one-time setup fee as its own line « Frais de mise en service » (1518; stored on the payment, inside the
// totals). The invoice says it is paid (it is issued when the transfer is recorded).
import { partyOf, renderPdf, type PdfDoc, type PdfLine } from '../pdf/render.js';

export interface InvoiceData {
  invoiceNumber: string;
  invoiceDate: string;
  receivedOn: string;
  reference: string;
  planLabel: string;
  period: 'monthly' | 'quarterly' | 'semiannual' | 'yearly';
  periodStart: string;
  periodEnd: string;
  /** List price of the whole invoice (subscription list price + setup fee, 1518). */
  listHtCentimes: number;
  discountReason: string | null;
  /** 1518: the setup fee inside htCentimes; 0 on every invoice but a company's first quarterly one. Absent on older data = 0. */
  setupHtCentimes?: number;
  htCentimes: number;
  vatBp: number;
  vatCentimes: number;
  ttcCentimes: number;
  buyer: Record<string, unknown>;
  seller: Record<string, unknown>;
}

const frDate = (iso: string): string => iso.split('-').reverse().join('/');

const PERIOD_FR: Record<InvoiceData['period'], string> = {
  monthly: 'mensuel',
  quarterly: 'trimestriel',
  semiannual: 'semestriel',
  yearly: 'annuel (12 mois pour le prix de 10)',
};

/** 1518: the line of the one-time setup fee. */
export const SETUP_FEE_LINE_FR = 'Frais de mise en service (ouverture du dossier, import des données, une séance de formation)';

export function invoiceDoc(inv: InvoiceData): PdfDoc {
  const setup = inv.setupHtCentimes ?? 0;
  const subscriptionList = inv.listHtCentimes - setup;
  const buyerName = typeof inv.buyer.company_name === 'string' ? inv.buyer.company_name : 'Client';
  const sellerName = typeof inv.seller.legal_name === 'string' ? inv.seller.legal_name : 'RISMA Technologies';
  const lines: PdfLine[] = [
    {
      description: `Abonnement Mosaid ${inv.planLabel}, ${PERIOD_FR[inv.period]}, du ${frDate(inv.periodStart)} au ${frDate(inv.periodEnd)}`,
      qty: '1',
      unitPriceCentimes: subscriptionList,
      vatRateBp: inv.vatBp,
      htCentimes: subscriptionList,
    },
  ];
  if (inv.discountReason !== null && inv.htCentimes < inv.listHtCentimes) {
    const off = inv.htCentimes - inv.listHtCentimes;
    lines.push({ description: `Remise : ${inv.discountReason}`, qty: '1', unitPriceCentimes: off, vatRateBp: inv.vatBp, htCentimes: off });
  }
  if (setup > 0) {
    lines.push({ description: SETUP_FEE_LINE_FR, qty: '1', unitPriceCentimes: setup, vatRateBp: inv.vatBp, htCentimes: setup });
  }
  return {
    title: 'Facture',
    number: inv.invoiceNumber,
    dates: [
      ['Date', frDate(inv.invoiceDate)],
      ['Réglée par virement le', frDate(inv.receivedOn)],
      ['Référence du virement', inv.reference],
    ],
    draft: false,
    cancelled: false,
    seller: partyOf(inv.seller, sellerName),
    buyer: partyOf(inv.buyer, buyerName),
    lines,
    totals: { ht: inv.htCentimes, vat: inv.vatCentimes, ttc: inv.ttcCentimes },
    vatBreakdown: [{ rateBp: inv.vatBp, htCentimes: inv.htCentimes, vatCentimes: inv.vatCentimes }],
    // fixed, so the same payment gives the same bytes every time
    creationDate: new Date(`${inv.invoiceDate}T12:00:00Z`),
  };
}

export function renderInvoice(inv: InvoiceData): Promise<Buffer> {
  return renderPdf(invoiceDoc(inv));
}

/** 'FAC-2026-0007.pdf' */
export const invoiceFileName = (number: string): string => `${number.replace(/[^A-Za-z0-9._-]/g, '_')}.pdf`;
