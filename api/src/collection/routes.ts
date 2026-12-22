// POST /v1/collection/send-email (W5-3c / W5-3e): manual e-mail send from the Relances queue.
// Recomputes live open amounts via app.collection_manual_email_claim (app.document_open), renders the
// fixed FR/AR no-link/no-penalty template, optionally attaches up to 5 posted invoice PDFs (<= 5 MB),
// places List-Unsubscribe ONLY in the e-mail headers (never in the body), sends via Mailer, and records
// the reminder via app.collection_manual_email_finish.
import {
  CollectionSendEmailInput,
  collectionPrepare,
  renderCollectionReminder,
  type OpOutput,
} from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { MAIL_UNSUB_ROUTE } from '../public/mail-unsubscribe.js';
import { collectionTemplate } from '../mail/template-params.js';
import type { Mailer } from '../mail/types.js';
import { MIN_SECRET_LENGTH, unsubscribeUrl } from '../mail/unsub.js';
import type { Header, LegalAnswer } from '../pdf/routes.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import type { FileStore } from '../files/store.js';
import { loadLetterhead } from '../pdf/letterhead-load.js';
import { buildCollectionAttachments } from './attachments.js';

export interface CollectionRouteDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  ipMax: number;
  mailer: Mailer;
  files: FileStore;
  mailPublicUrl?: string;
  mailUnsubscribeSecret?: string;
}

type ClaimedPayload = OpOutput<typeof collectionPrepare> & {
  outboxId: string;
  companyId: string;
};

export function registerCollectionRoutes(app: FastifyInstance, deps: CollectionRouteDeps): void {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const claimOp = INTERNAL_REGISTRY.get('collection._manual_email_claim');
  const finishOp = INTERNAL_REGISTRY.get('collection._manual_email_finish');
  const invoiceGetOp = REGISTRY.get('invoices.get');
  const legalOp = INTERNAL_REGISTRY.get('documents.legal');
  if (!claimOp || !finishOp || !invoiceGetOp || !legalOp) {
    throw new Error('collection route ops missing');
  }

  app.post('/v1/collection/send-email', { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });

    const parsed = CollectionSendEmailInput.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ code: 'invalid_input' });

    if (!deps.mailer.live) {
      throw new ApiError(503, 'mail_unavailable');
    }

    const claimed = (await runOp(exec, claimOp, token, {
      customerId: parsed.data.customerId,
      invoiceIds: parsed.data.invoiceIds ?? null,
    })) as ClaimedPayload;

    const to = claimed.customerEmail;
    if (!to || claimed.invoices.length === 0) {
      throw new ApiError(409, 'not_ready');
    }

    const verifiedIds = claimed.invoices.map((i) => i.invoiceId);
    const rendered = renderCollectionReminder({
      companyName: claimed.companyName,
      customerName: claimed.customerName,
      invoices: claimed.invoices,
      language: claimed.language,
    });

    const built = await buildCollectionAttachments({
      attachPdf: claimed.attachPdf,
      customerId: claimed.customerId,
      invoices: claimed.invoices,
      now: deps.now(),
      letterhead: () => loadLetterhead(deps, token),
      loadSource: async (invoiceId) => {
        const header = (await runOp(exec, invoiceGetOp, token, { invoiceId })) as Header | null;
        if (!header || header.customerId !== claimed.customerId || header.status !== 'posted' || header.kind !== 'invoice') {
          return null;
        }
        const legal = (await runOp(exec, legalOp, token, { customerId: header.customerId, invoiceId })) as LegalAnswer;
        return { header, legal };
      },
    });

    const headers: Record<string, string> = {};
    if (
      deps.mailUnsubscribeSecret &&
      deps.mailUnsubscribeSecret.length >= MIN_SECRET_LENGTH &&
      deps.mailPublicUrl &&
      /^https?:\/\//.test(deps.mailPublicUrl)
    ) {
      const base = unsubscribeUrl(
        deps.mailPublicUrl,
        MAIL_UNSUB_ROUTE,
        { kind: 'customer', company: claimed.companyId, id: claimed.customerId },
        deps.mailUnsubscribeSecret,
      );
      const url = claimed.language === 'ar' ? `${base}&lang=ar` : base;
      headers['List-Unsubscribe'] = `<${url}>`;
    }

    try {
      await deps.mailer.send({
        to,
        subject: rendered.subject,
        text: rendered.text,
        template: collectionTemplate({
          companyName: claimed.companyName,
          customerName: claimed.customerName,
          invoices: claimed.invoices,
          lang: claimed.language ?? 'fr',
          attached: built.attachments.length > 0,
        }),
        fromName: claimed.companyName,
        ...(claimed.replyTo ? { replyTo: claimed.replyTo } : {}),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(built.attachments.length > 0 ? { attachments: built.attachments } : {}),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const isStatus = /^mail_send_status:\d{3}$/.test(msg);
      await runOp(exec, finishOp, token, {
        outboxId: claimed.outboxId,
        customerId: claimed.customerId,
        invoiceIds: verifiedIds,
        status: isStatus ? 'failed' : 'unknown',
        error: isStatus ? msg : 'mail_send_unknown',
      }).catch(() => undefined);
      throw new ApiError(502, 'mail_send_failed');
    }

    const done = (await runOp(exec, finishOp, token, {
      outboxId: claimed.outboxId,
      customerId: claimed.customerId,
      invoiceIds: verifiedIds,
      status: 'sent',
      error: null,
    })) as { reminderId: string | null };

    if (!done.reminderId) {
      throw new ApiError(409, 'not_ready');
    }

    return {
      reminderId: done.reminderId,
      outboxId: claimed.outboxId,
      attachedCount: built.attachments.length,
      attachmentsOmittedReason: built.omittedReason,
    };
  });
}
