// W5-3e PDF attachment builder for collection reminders (spec §3.2, §3.6).
// Rules:
// - Attached ONLY when attachPdf is true.
// - ONLY posted customer invoices (status === 'posted', kind === 'invoice') belonging to that customer & company.
// - Max 5 files AND max 5 MB total raw PDF bytes (5 * 1024 * 1024); over either limit -> omit ALL attachments
//   and keep the invoice list in the plain-text body.
import type { MailAttachment } from '../mail/types.js';
import { oneLine } from '../mail/templates.js';
import type { Letterhead } from '../pdf/letterhead.js';
import { renderPdf } from '../pdf/render.js';
import { salesPdfDoc, type Header, type LegalAnswer } from '../pdf/routes.js';

export const MAX_COLLECTION_ATTACHMENTS = 5;
export const MAX_COLLECTION_ATTACHMENTS_BYTES = 5 * 1024 * 1024;

export interface CollectionPdfCandidate {
  invoiceId: string;
  number: string;
  kind: 'invoice' | 'opening';
}

export interface CollectionPdfSource {
  header: Header;
  legal: LegalAnswer;
}

export interface BuiltAttachments {
  attachments: MailAttachment[];
  omittedReason: 'over_limit' | 'disabled' | 'none' | null;
}

function pdfFilename(displayNumber: string | null | undefined, fallback: string): string {
  const base = oneLine(displayNumber || fallback).replace(/[^A-Za-z0-9._-]/g, '_') || 'facture';
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`;
}

/**
 * Renders PDF attachments for a single customer's posted invoices under the 5-file / 5-MB cap.
 * Enforces customer ownership & posted status on every loaded header before rendering.
 */
export async function buildCollectionAttachments(params: {
  attachPdf: boolean;
  customerId: string;
  invoices: readonly CollectionPdfCandidate[];
  now: Date;
  loadSource: (invoiceId: string) => Promise<CollectionPdfSource | null>;
  /** 1605: the company's letterhead, read once and only when a PDF is made. */
  letterhead?: () => Promise<Letterhead | null>;
  render?: (header: Header, legal: LegalAnswer, now: Date) => Promise<Buffer>;
}): Promise<BuiltAttachments> {
  if (!params.attachPdf) {
    return { attachments: [], omittedReason: 'disabled' };
  }
  const eligible = params.invoices.filter((i) => i.kind === 'invoice');
  if (eligible.length === 0) {
    return { attachments: [], omittedReason: 'none' };
  }
  if (eligible.length > MAX_COLLECTION_ATTACHMENTS) {
    return { attachments: [], omittedReason: 'over_limit' };
  }

  const letterhead = params.render ? null : ((await params.letterhead?.()) ?? null);
  const renderFn =
    params.render ??
    (async (header: Header, legal: LegalAnswer, now: Date) => {
      const { doc } = salesPdfDoc('invoice', header, legal, now);
      return renderPdf({ ...doc, letterhead });
    });

  const attachments: MailAttachment[] = [];
  let totalBytes = 0;

  for (const inv of eligible) {
    const src = await params.loadSource(inv.invoiceId);
    if (!src) continue;
    // Strict tenant/customer/status defence-in-depth: never attach another customer's or non-posted invoice.
    if (src.header.customerId !== params.customerId || src.header.status !== 'posted' || src.header.kind !== 'invoice') {
      continue;
    }
    const buf = await renderFn(src.header, src.legal, params.now);
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_COLLECTION_ATTACHMENTS_BYTES) {
      return { attachments: [], omittedReason: 'over_limit' };
    }
    attachments.push({
      name: pdfFilename(src.header.displayNumber, inv.number),
      content: buf.toString('base64'),
    });
  }

  return {
    attachments,
    omittedReason: attachments.length > 0 ? null : 'none',
  };
}
