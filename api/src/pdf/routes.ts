// POST /v1/documents/:kind/:id/pdf -> { fileId, bytes } (Plan 4b V9). A POST makes the file; the
// browser or phone then reads it with GET /v1/files/:fileId (document kind, permission-checked by
// the files policy). Everything is read AS THE CALLER through registry ops (quotes.get /
// deliveries.get / invoices.get: sales.view, company term; documents.legal), so another company's id
// or a role without sales.view gets the same 404 / 403 as the ops.
// Drafts (and invoices not posted) carry "BROUILLON — sans valeur" and no number. A posted invoice's
// PDF gets a fixed file id derived from the invoice id and is made once: asking again returns it.
import { createHash, randomUUID } from 'node:crypto';
import { PdfDocumentParams } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db.js';
import { runOp, type SessionResolver } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import type { FileStore } from '../files/store.js';
import { legalLines, renderPdf, type PdfDoc } from './render.js';

export interface PdfDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  files: FileStore;
  cookies: WebCookies;
  ipMax: number;
}

/** A v4-shaped uuid fixed for one posted invoice. */
export function postedInvoiceFileId(invoiceId: string): string {
  const h = createHash('sha256').update(`mosaid-pdf:invoice:${invoiceId}`).digest('hex');
  const v = (parseInt(h[16]!, 16) & 0x3) | 0x8;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${v.toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

interface Header {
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
  invoiceDate?: string | null;
  dueDate?: string | null;
  displayNumber?: string | null;
  kind?: string;
  lines: { description: string; qty: string; unitPriceCentimes?: number; vatRateBp?: number; htCentimes?: number }[];
}

const frDate = (iso: string | null | undefined): string | null => (iso ? iso.split('-').reverse().join('/') : null);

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
    invoice: get('invoices.get'),
    legal: get('documents.legal'),
    fileGet: get('files.get'),
    fileRegister: get('files.register'),
  };

  app.post('/v1/documents/:kind/:id/pdf', { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const p = PdfDocumentParams.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ code: 'invalid_input' });
    const { kind, id } = p.data;
    const input = kind === 'quote' ? { quoteId: id } : kind === 'delivery_note' ? { deliveryNoteId: id } : { invoiceId: id };
    const h = (await runOp(exec, ops[kind], token, input)) as Header | null;
    if (!h) return reply.code(404).send({ code: 'not_found' });

    const posted = kind === 'invoice' && h.status === 'posted';
    if (posted) {
      const fixed = postedInvoiceFileId(id);
      const existing = (await runOp(exec, ops.fileGet, token, { id: fixed })) as { bytes: number } | null;
      if (existing) return { fileId: fixed, bytes: existing.bytes };
    }

    const legal = (await runOp(exec, ops.legal, token, { customerId: h.customerId, invoiceId: kind === 'invoice' ? id : null })) as {
      companyName: string;
      seller: Record<string, unknown> | null;
      buyer: Record<string, unknown> | null;
      sellerSnapshot: Record<string, unknown> | null;
      buyerSnapshot: Record<string, unknown> | null;
    };
    const seller = posted && legal.sellerSnapshot ? legal.sellerSnapshot : legal.seller;
    const buyer = posted && legal.buyerSnapshot ? legal.buyerSnapshot : legal.buyer;
    const draft = kind === 'invoice' ? !posted : h.status === 'draft';
    const title = kind === 'quote' ? 'Devis' : kind === 'delivery_note' ? 'Bon de livraison' : h.kind === 'credit_note' ? 'Avoir' : 'Facture';
    const number = draft
      ? null
      : kind === 'invoice'
        ? (h.displayNumber ?? null)
        : h.number !== null && h.year !== null
          ? `n° ${h.year}-${String(h.number).padStart(4, '0')}`
          : null;
    const dates: [string, string][] = [];
    const add = (k: string, v: string | null | undefined) => {
      const f = frDate(v);
      if (f) dates.push([k, f]);
    };
    add('Date', h.quoteDate ?? h.deliveryDate ?? h.invoiceDate);
    add("Valable jusqu'au", h.validUntil);
    add('Échéance', h.dueDate);

    const doc: PdfDoc = {
      title,
      number,
      dates,
      draft,
      seller: { name: (seller?.legal_name as string | undefined) ?? legal.companyName, lines: legalLines(seller) },
      buyer: { name: (buyer?.legal_name as string | undefined) ?? h.customerName, lines: legalLines({ ...(buyer ?? {}), legal_name: null }) },
      lines: h.lines.map((l) => ({ ...l })),
      totals:
        kind === 'delivery_note' ? null : { ht: h.htCentimes ?? 0, vat: h.vatCentimes ?? 0, ttc: h.ttcCentimes ?? 0 },
      creationDate: posted && h.invoiceDate ? new Date(`${h.invoiceDate}T00:00:00Z`) : deps.now(),
    };
    const bytes = await renderPdf(doc);
    const fileId = posted ? postedInvoiceFileId(id) : randomUUID();
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const staged = await deps.files.stage(bytes);
    try {
      const row = (await runOp(exec, ops.fileRegister, token, { id: fileId, kind: 'document', mime: 'application/pdf', bytes: bytes.length, sha256 })) as {
        companyId: string;
      };
      await staged.commit(row.companyId, fileId);
    } catch (e) {
      await staged.discard();
      throw e;
    }
    return { fileId, bytes: bytes.length };
  });
}
