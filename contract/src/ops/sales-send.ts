// Sales e-mail includes quotes, orders, their non-fiscal pro formas and posted invoices or credits.
// Routes, not ops: they make the PDF and call the mailer on the server (api/src/sales-send/routes.ts).
//   POST /v1/sales/send-document/prepare  what the preview shows (nothing is sent)
//   POST /v1/sales/send-document          sends: marks a draft quote as sent first, attaches the same PDF as
//                                         "Télécharger", logs the send in the record's history
import { z } from 'zod';
import { Expected, Id, Timestamp } from './common.js';
import { MailLanguage } from './mail.js';

export const SalesSendKind = z.enum(['quote', 'invoice', 'quote_proforma', 'order_proforma', 'order']);
export type SalesSendKind = z.infer<typeof SalesSendKind>;

export function isProForma(kind: SalesSendKind): boolean {
  return kind === 'quote_proforma' || kind === 'order_proforma';
}

export const SalesSendPrepareInput = z.strictObject({ kind: SalesSendKind, id: Id });

/** A customer address can be typed in the preview. A company Reply-To is required. */
export const SalesSendPrepared = z.strictObject({
  kind: SalesSendKind,
  id: Id,
  /** The record's state: a draft quote is marked sent when the e-mail goes. */
  status: z.string(),
  /** The printed number; null on a draft quote (the number comes with "sent"). */
  displayNumber: z.string().nullable(),
  /** « <name> via Mosaid » is the From name. */
  companyName: z.string(),
  /** Reply-To: the company's own e-mail (Paramètres). */
  companyEmail: z.string().nullable(),
  customerId: Id,
  customerName: z.string(),
  customerEmail: z.string().nullable(),
  language: MailLanguage,
  lastSentAt: Timestamp.nullable(),
});

export const SalesSendInput = z.strictObject({
  kind: SalesSendKind,
  id: Id,
  /** The customer's address, editable. */
  to: z.string().trim().min(3).max(254),
  language: MailLanguage,
  /** The short message, plain text, edited by the person. */
  message: z.string().trim().min(1).max(2000),
  /** The card has no e-mail: keep the typed address on the customer (only filled when the card is empty). */
  saveToCustomer: z.boolean().default(false),
  /** 1608: a draft quote as the person read it; changed since -> 409 draft_changed, nothing leaves. */
  ...Expected,
});

export const SalesSendOutput = z.strictObject({
  outboxId: Id,
  /** A draft quote was marked as sent by this send. */
  markedSent: z.boolean(),
});

// The words of the e-mail that both sides need (the server sends them, the preview shows them): one source.
const WORDS = {
  fr: { quote: 'Devis', invoice: 'Facture', credit_note: 'Avoir', order: 'Bon de commande', quote_proforma: 'Facture pro forma', order_proforma: 'Facture pro forma' },
  ar: { quote: 'عرض أثمان', invoice: 'فاتورة', credit_note: 'إشعار دائن', order: 'طلبية', quote_proforma: 'فاتورة أولية', order_proforma: 'فاتورة أولية' },
} as const;

// \s covers CR, LF and the Unicode line / paragraph separators: no line break survives into a subject or a file name
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The subject: "Devis DV-2026-0001 — Société" (no number on a draft quote: the number comes with "sent"). */
export function salesMailSubject(kind: keyof typeof WORDS.fr, lang: 'fr' | 'ar', number: string | null, companyName: string): string {
  return oneLine(`${WORDS[lang][kind]}${number ? ` ${number}` : ''} — ${companyName}`).slice(0, 200);
}

/** The attachment's name from the printed number: "DV-2026-0001.pdf" (letters, digits, dot, dash, underscore only). */
export function salesPdfName(kind: SalesSendKind, number: string | null): string {
  if (isProForma(kind)) {
    const source = number ? '-' + oneLine(number).replace(/[^A-Za-z0-9._-]/g, '_') : '';
    return `Pro-forma${source}.pdf`;
  }
  const base = oneLine(number ?? WORDS.fr[kind]).replace(/[^A-Za-z0-9._-]/g, '_') || WORDS.fr[kind];
  return `${base}.pdf`;
}
