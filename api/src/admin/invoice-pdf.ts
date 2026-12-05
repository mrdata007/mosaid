// The RISMA invoice of one subscription payment (1391/1392), drawn by the existing invoice renderer (pdf/render.ts).
// Every value is read from the stored payment (staff.payment_invoice): the figures, the buyer AND the seller, all frozen when the
// payment was recorded, so the same payment gives the same bytes whatever the settings become. Nothing is computed here but
// formatting. A negotiated price shows the list price line and a « Remise » line with its reason. The invoice says it is paid
// (it is issued when the transfer is recorded).
import { partyOf, renderPdf, type PdfDoc, type PdfLine } from '../pdf/render.js';

export interface InvoiceData {
  invoiceNumber: string;
  invoiceDate: string;
  receivedOn: string;
  reference: string;
  planLabel: string;
  period: 'monthly' | 'quarterly' | 'yearly';
  periodStart: string;
  periodEnd: string;
  listHtCentimes: number;
  discountReason: string | null;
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
  yearly: 'annuel (12 mois pour le prix de 10)',
};

export function invoiceDoc(inv: InvoiceData): PdfDoc {
  const buyerName = typeof inv.buyer.company_name === 'string' ? inv.buyer.company_name : 'Client';
  const sellerName = typeof inv.seller.legal_name === 'string' ? inv.seller.legal_name : 'RISMA Technologies';
  const lines: PdfLine[] = [
    {
      description: `Abonnement Mosaid ${inv.planLabel}, ${PERIOD_FR[inv.period]}, du ${frDate(inv.periodStart)} au ${frDate(inv.periodEnd)}`,
      qty: '1',
      unitPriceCentimes: inv.listHtCentimes,
      vatRateBp: inv.vatBp,
      htCentimes: inv.listHtCentimes,
    },
  ];
  if (inv.discountReason !== null && inv.htCentimes < inv.listHtCentimes) {
    const off = inv.htCentimes - inv.listHtCentimes;
    lines.push({ description: `Remise : ${inv.discountReason}`, qty: '1', unitPriceCentimes: off, vatRateBp: inv.vatBp, htCentimes: off });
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
