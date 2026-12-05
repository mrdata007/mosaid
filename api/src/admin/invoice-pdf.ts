// The RISMA invoice of one subscription payment (1391), drawn by the existing invoice renderer (pdf/render.ts).
// Every figure is read from the stored payment (staff.payment_invoice): HT, VAT at the stored rate, TTC. Nothing is
// computed here but formatting. The seller block comes from admin/risma.ts (RC / ICE / IF empty = « en cours
// d'immatriculation »). The invoice says it is paid (it is issued when the transfer is recorded).
import { partyOf, renderPdf, type PdfDoc } from '../pdf/render.js';
import { rismaParty, type RismaIdentity } from './risma.js';

export interface InvoiceData {
  invoiceNumber: string;
  invoiceDate: string;
  receivedOn: string;
  reference: string;
  planLabel: string;
  period: 'monthly' | 'quarterly' | 'yearly';
  periodStart: string;
  periodEnd: string;
  htCentimes: number;
  vatBp: number;
  vatCentimes: number;
  ttcCentimes: number;
  buyer: Record<string, unknown>;
}

const frDate = (iso: string): string => iso.split('-').reverse().join('/');

const PERIOD_FR: Record<InvoiceData['period'], string> = {
  monthly: 'mensuel',
  quarterly: 'trimestriel',
  yearly: 'annuel (12 mois pour le prix de 10)',
};

export function invoiceDoc(inv: InvoiceData, seller: RismaIdentity): PdfDoc {
  const buyerName = typeof inv.buyer.company_name === 'string' ? inv.buyer.company_name : 'Client';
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
    seller: rismaParty(seller),
    buyer: partyOf(inv.buyer, buyerName),
    lines: [
      {
        description: `Abonnement Mosaid ${inv.planLabel}, ${PERIOD_FR[inv.period]}, du ${frDate(inv.periodStart)} au ${frDate(inv.periodEnd)}`,
        qty: '1',
        unitPriceCentimes: inv.htCentimes,
        vatRateBp: inv.vatBp,
        htCentimes: inv.htCentimes,
      },
    ],
    totals: { ht: inv.htCentimes, vat: inv.vatCentimes, ttc: inv.ttcCentimes },
    vatBreakdown: [{ rateBp: inv.vatBp, htCentimes: inv.htCentimes, vatCentimes: inv.vatCentimes }],
    // fixed, so the same payment gives the same bytes every time
    creationDate: new Date(`${inv.invoiceDate}T12:00:00Z`),
  };
}

export function renderInvoice(inv: InvoiceData, seller: RismaIdentity): Promise<Buffer> {
  return renderPdf(invoiceDoc(inv, seller));
}

/** 'FAC-2026-0007.pdf' */
export const invoiceFileName = (number: string): string => `${number.replace(/[^A-Za-z0-9._-]/g, '_')}.pdf`;
