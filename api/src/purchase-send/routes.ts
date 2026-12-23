// The RFQ and the numbered order share a source, but never the confirmation transition.
import { PurchaseSendInput, PurchaseSendPrepareInput, purchaseMailSubject, purchasePdfName } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors.js';
import { runOp } from '../executor.js';
import { sessionToken } from '../http.js';
import type { MailAttachment } from '../mail/types.js';
import { loadLetterhead } from '../pdf/letterhead-load.js';
import { renderPdf } from '../pdf/render.js';
import { purchasePdfDoc, type PoHeader, type PoLegal } from '../pdf/routes.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import { MAX_SALES_PDF_BYTES, type SalesSendRouteDeps } from '../sales-send/routes.js';

type Claim = {
  outboxId: string;
  supplierId: string;
  companyName: string;
  companyEmail: string;
  refusal?: 'send_in_progress' | 'company_email_missing';
};

export function registerPurchaseSendRoutes(app: FastifyInstance, deps: SalesSendRouteDeps): void {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const get = (name: string) => {
    const entry = REGISTRY.get(name) ?? INTERNAL_REGISTRY.get(name);
    if (!entry) throw new Error(`${name} missing`);
    return entry;
  };
  const prepare = get('purchases._send_prepare');
  const claim = get('purchases._send_claim');
  const finish = get('purchases._send_finish');
  const purchase = get('purchase_orders.get');
  const legalPurchase = get('documents.legal_purchase');
  const limits = { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } };
  app.post('/v1/purchases/send-document/prepare', limits, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const parsed = PurchaseSendPrepareInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ code: 'invalid_input' });
    return runOp(exec, prepare, token, parsed.data);
  });

  app.post('/v1/purchases/send-document', limits, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const parsed = PurchaseSendInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ code: 'invalid_input' });
    const { kind, id, to, clientEventId, language, message, saveToSupplier, expectedRevision } = parsed.data;
    if (!deps.mailer.live) throw new ApiError(503, 'mail_unavailable');

    const delivery = (await runOp(exec, claim, token, { kind, id, to, clientEventId })) as Claim;
    if (delivery.refusal) throw new ApiError(409, delivery.refusal);
    const { outboxId, companyName, companyEmail, supplierId } = delivery;
    const close = (status: 'sent' | 'failed' | 'unknown', error: string | null) =>
      runOp(exec, finish, token, { outboxId, kind, id, to, status, error, save: saveToSupplier });

    let attachment: MailAttachment;
    let subject: string;
    try {
      const po = (await runOp(exec, purchase, token, { purchaseOrderId: id, withRevision: true })) as (PoHeader & { revision?: string }) | null;
      if (!po || po.supplierId !== supplierId || po.status !== (kind === 'rfq' ? 'draft' : 'sent')) {
        throw new ApiError(409, 'invalid_transition');
      }
      // 1608: the very order the PDF is drawn from is the one the person read
      if (kind === 'rfq' && expectedRevision && po.revision !== expectedRevision) throw new ApiError(409, 'draft_changed');
      const legal = (await runOp(exec, legalPurchase, token, { supplierId })) as PoLegal;
      const bytes = await renderPdf({ ...purchasePdfDoc(kind, po, legal, language), letterhead: await loadLetterhead(deps, token) });
      if (bytes.byteLength > MAX_SALES_PDF_BYTES) throw new ApiError(409, 'too_large');
      attachment = { name: purchasePdfName(kind, po.displayNumber), content: bytes.toString('base64') };
      subject = purchaseMailSubject(kind, language, po.displayNumber, companyName);
    } catch (err) {
      await close('failed', 'prepare_failed').catch(() => undefined);
      throw err;
    }
    try {
      await deps.mailer.send({
        to, subject, text: message, fromName: `${companyName} via Mosaid`,
        replyTo: companyEmail, attachments: [attachment],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const rejected = /^mail_send_status:\d{3}$/.test(msg);
      await close(rejected ? 'failed' : 'unknown', rejected ? msg : 'mail_send_unknown').catch(() => undefined);
      throw new ApiError(502, rejected ? 'mail_send_failed' : 'send_in_progress');
    }
    // The provider already accepted this message. Don't offer a retry if the history write failed.
    const recorded = await close('sent', null).then(() => true, () => false);
    return { outboxId, recorded };
  });
}
