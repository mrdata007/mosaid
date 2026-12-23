// POST /v1/sales/send-document[/prepare] for quotes, orders, pro formas, invoices and credits by
// e-mail from Ventes, only on the person's click (sales.manage, as "Marquer comme envoyé").
//   prepare  nothing is sent: what the preview shows (From name, Reply-To, To, language, number, last send).
//   send     claim (refuses without a company e-mail (the customer's address may be typed), one send at a time per document, the company's
//            daily e-mail cap) -> a draft quote is marked sent (quotes.send: numbered, dated) -> the same PDF as
//            "Télécharger" (salesPdfDoc + renderPdf) -> Brevo through the one Mailer (From "<company> via Mosaid",
//            Reply-To the company's own e-mail, the PDF attached) -> the outbox row is closed and one line goes
//            into the record's history.
// No address, text or PDF is logged. The mail text is the person's message, plain (no HTML template).
import { SalesSendInput, SalesSendPrepareInput, salesMailSubject, salesPdfName, type SalesSendKind } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import type { FileStore } from '../files/store.js';
import type { MailAttachment, Mailer } from '../mail/types.js';
import { loadLetterhead } from '../pdf/letterhead-load.js';
import { renderPdf } from '../pdf/render.js';
import { quoteLanguage, salesPdfDoc, type Header, type LegalAnswer } from '../pdf/routes.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';

export interface SalesSendRouteDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  ipMax: number;
  mailer: Mailer;
  files: FileStore;
}

/** One PDF, 5 MB at most (Brevo's attachment limit is far higher; a quote or invoice is a few tens of KB). */
export const MAX_SALES_PDF_BYTES = 5 * 1024 * 1024;

type Lang = 'fr' | 'ar';
type Claimed = {
  outboxId: string;
  customerId: string;
  status: string;
  companyName: string;
  companyEmail: string | null;
  customerEmail: string | null;
  refusal?: 'send_in_progress' | 'company_email_missing';
};
type Prepared = Omit<Claimed, 'outboxId' | 'refusal'> & Record<string, unknown>;

const FOOTER: Record<Lang, (company: string) => string> = {
  fr: (c) => `\n\n--\n${c}. Pour répondre, répondez simplement à ce message.`,
  ar: (c) => `\n\n--\n${c}. للرد، يكفي الرد على هذه الرسالة.`,
};

export { salesMailSubject, salesPdfName };

export function registerSalesSendRoutes(app: FastifyInstance, deps: SalesSendRouteDeps): void {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const get = (name: string) => {
    const e = REGISTRY.get(name) ?? INTERNAL_REGISTRY.get(name);
    if (!e) throw new Error(`${name} missing`);
    return e;
  };
  const ops = {
    prepare: get('sales._send_prepare'),
    claim: get('sales._send_claim'),
    finish: get('sales._send_finish'),
    quoteGet: get('quotes.get'),
    orderGet: get('orders.get'),
    quoteSend: get('quotes.send'),
    invoiceGet: get('invoices.get'),
    legal: get('documents.legal'),
  };
  const headerOf = async (token: string, kind: SalesSendKind, id: string): Promise<Header | null> => {
    if (kind === 'invoice') return await runOp(exec, ops.invoiceGet, token, { invoiceId: id }) as Header | null;
    if (kind === 'order' || kind === 'order_proforma') return await runOp(exec, ops.orderGet, token, { orderId: id }) as Header | null;
    return await runOp(exec, ops.quoteGet, token, { quoteId: id }) as Header | null;
  };

  app.post('/v1/sales/send-document/prepare', { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const parsed = SalesSendPrepareInput.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ code: 'invalid_input' });
    const { kind, id } = parsed.data;
    const p = (await runOp(exec, ops.prepare, token, { kind, id })) as Prepared;
    const h = await headerOf(token, kind, id);
    if (!h) throw new ApiError(404, 'not_found');
    if (h.customerId !== p.customerId || h.status !== p.status) throw new ApiError(409, 'invalid_transition');
    return { ...p, kind, id, displayNumber: h.status === 'draft' ? null : (h.displayNumber ?? null) };
  });

  app.post('/v1/sales/send-document', { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const parsed = SalesSendInput.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ code: 'invalid_input' });
    const { kind, id, to, language, message, saveToCustomer, expectedRevision } = parsed.data;

    // nothing configured to send with: before any row or any change
    if (!deps.mailer.live) throw new ApiError(503, 'mail_unavailable');

    const claimed = (await runOp(exec, ops.claim, token, { kind, id, to })) as Claimed;
    if (claimed.refusal) throw new ApiError(409, claimed.refusal);

    const finish = (status: 'sent' | 'failed' | 'unknown', error: string | null) =>
      runOp(exec, ops.finish, token, { outboxId: claimed.outboxId, kind, id, to, status, error, save: saveToCustomer });

    let markedSent = false;
    let header: Header | null;
    let attachment: MailAttachment;
    try {
      header = await headerOf(token, kind, id);
      if (!header) throw new ApiError(404, 'not_found');
      if (header.customerId !== claimed.customerId || header.status !== claimed.status) throw new ApiError(409, 'invalid_transition');
      // a draft quote is marked sent first (numbered and dated by the database): the PDF is the sent one, never "BROUILLON"
      if (kind === 'quote' && header.status === 'draft') {
        await runOp(exec, ops.quoteSend, token, { quoteId: id, expectedRevision });
        markedSent = true;
        header = await headerOf(token, kind, id);
        if (!header) throw new ApiError(404, 'not_found');
      }
      const legal = (await runOp(exec, ops.legal, token, { customerId: header.customerId, invoiceId: kind === 'invoice' ? id : null })) as LegalAnswer;
      const pdfLang = kind === 'quote' ? quoteLanguage(legal.buyerLanguage, language) : language;
      const { doc } = salesPdfDoc(kind, header, legal, deps.now(), pdfLang);
      const bytes = await renderPdf({ ...doc, letterhead: await loadLetterhead(deps, token) });
      if (bytes.byteLength > MAX_SALES_PDF_BYTES) throw new ApiError(409, 'too_large');
      attachment = { name: salesPdfName(kind, header.status === 'draft' ? null : header.displayNumber ?? null), content: bytes.toString('base64') };
    } catch (err) {
      await finish('failed', 'prepare_failed').catch(() => undefined);
      // A quote number is permanent even if generating the attachment failed. A retry must
      // reuse that quote. No provider call has taken place at this point.
      if (markedSent) {
        const code = err instanceof ApiError ? err.code : 'mail_send_failed';
        return reply.code(err instanceof ApiError ? err.status : 502).send({ code, markedSent });
      }
      throw err;
    }

    try {
      await deps.mailer.send({
        to,
        subject: salesMailSubject(kind === 'invoice' && header.kind === 'credit_note' ? 'credit_note' : kind, language, header.status === 'draft' ? null : header.displayNumber ?? null, claimed.companyName),
        text: `${message}${FOOTER[language](claimed.companyName)}`,
        fromName: `${claimed.companyName} via Mosaid`,
        ...(claimed.companyEmail ? { replyTo: claimed.companyEmail } : {}),
        attachments: [attachment],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const isStatus = /^mail_send_status:\d{3}$/.test(msg);
      await finish(isStatus ? 'failed' : 'unknown', isStatus ? msg : 'mail_send_unknown').catch(() => undefined);
      return reply.code(502).send({ code: 'mail_send_failed', markedSent, deliveryUnknown: !isStatus });
    }

    // the e-mail has left: a failure to write the history line must not tell the person it did not
    await finish('sent', null).catch(() => undefined);
    return { outboxId: claimed.outboxId, markedSent };
  });
}

