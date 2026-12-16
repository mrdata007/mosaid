// Human-only, single-invoice route. The browser can confirm a server-rendered
// message, never specify the recipient, sender, subject, body or attachments.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { MoneyEmailConfirm, MoneyEmailDraft, MoneyEmailReview, z } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import { reminderText } from '../agent/tools/finance/reminder-text.js';
import { isAiChannel } from '../ai/channel.js';
import type { Fetcher } from '../auth/recovery-http.js';
import type { Config } from '../config.js';
import { ApiError } from '../errors.js';
import { runOp } from '../executor.js';
import { sessionToken } from '../http.js';
import { httpMailer } from '../mail/mailer.js';
import { MIN_SECRET_LENGTH, unsubscribeUrl } from '../mail/unsub.js';
import { MAIL_UNSUB_ROUTE } from '../public/mail-unsubscribe.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';
import type { CollectionRouteDeps } from './routes.js';

const snapshot = z.object({
  companyId: z.uuid(), customerId: z.uuid(), from: z.email(), to: z.email(),
  due: z.iso.date(), amount: z.string().regex(/^[1-9][0-9]*$/), language: z.enum(['fr','ar']),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
type Deps = Pick<CollectionRouteDeps, 'pool' | 'sessions' | 'now' | 'cookies'> & { config: Config; fetcher?: Fetcher };

export function registerMoneyEmail(app: FastifyInstance, deps: Deps) {
  const { config, cookies } = deps;
  const review = INTERNAL_REGISTRY.get('money._email_review')!;
  const claim = INTERNAL_REGISTRY.get('money._email_claim')!;
  const finish = INTERNAL_REGISTRY.get('money._email_finish')!;
  const limits = { config: { rateLimit: { max: config.opIpMax, timeWindow: 60_000 } } };
  for (const sending of [false, true]) {
    const path = sending ? '/v1/finance/send-email' : '/v1/finance/review-email';
    app.post(path, limits, async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const token = sessionToken(req, cookies);
      if (!token) throw new ApiError(401, 'no_session');
      if (isAiChannel()) throw new ApiError(403, 'forbidden_role');
      const parsed = (sending ? MoneyEmailConfirm : MoneyEmailReview).safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'invalid_input');
      const { invoiceId, revision } = parsed.data;
      const selection = { invoiceId, revision };
      const provider = config.recovery?.email;
      const secret = config.mailUnsubscribeSecret;
      if (!config.moneyEmailSenders || !secret || secret.length < MIN_SECRET_LENGTH ||
          !config.mailPublicUrl?.startsWith('https://') || provider?.format !== 'json' ||
          provider.url !== 'https://api.brevo.com/v3/smtp/email' || !provider.key) {
        throw new ApiError(503, 'mail_unavailable');
      }
      const proof = snapshot.safeParse(await runOp(deps, review, token, selection));
      if (!proof.success) throw new ApiError(409, 'not_ready');
      const { companyId, customerId, from, to, due, amount, language, digest } = proof.data;
      if (config.moneyEmailSenders[companyId] !== from || from.toLowerCase() === provider.from.toLowerCase()) {
        throw new ApiError(503, 'mail_unavailable');
      }
      const subject = language === 'ar' ? 'تذكير بالأداء' : 'Rappel de règlement';
      const text = reminderText(BigInt(amount), due, language);
      // Separate domain from the public unsubscribe token. Includes the current
      // owner, company, contact history, amounts, day, addresses and exact copy.
      const approval = createHmac('sha256', secret)
        .update(JSON.stringify(['finance-owner-mail-v1', digest, subject, text])).digest('hex');
      if (!sending) return MoneyEmailDraft.parse({ from, to, subject, text, language, approval });
      if (!('approval' in parsed.data) || typeof parsed.data.approval !== 'string' ||
          !timingSafeEqual(Buffer.from(parsed.data.approval), Buffer.from(approval))) {
        throw new ApiError(409, 'not_ready');
      }
      const unsubscribe = unsubscribeUrl(config.mailPublicUrl, MAIL_UNSUB_ROUTE,
        { kind: 'customer', company: companyId, id: customerId }, secret);
      // A fixed plain-text JSON body excludes platform overrides, templates,
      // fallback delivery, hidden recipients and automatic attachments.
      const mailer = httpMailer({
        ...provider, from,
        body: '{"sender":{"email":"{{from}}"},"to":[{"email":"{{to}}"}],"subject":"{{subject}}","textContent":"{{text}}"}',
      }, deps.fetcher);
      const id = await runOp(deps, claim, token, { ...selection, digest });
      let status: 'sent' | 'unknown' | 'failed' = 'sent';
      try {
        await mailer.send({
          to, subject, text, headers: { 'List-Unsubscribe': '<' + unsubscribe + (language === 'ar' ? '&lang=ar>' : '>') },
        });
      } catch (error) {
        status = error instanceof Error && /^mail_send_status:4\d\d$/.test(error.message) ? 'failed' : 'unknown';
      }
      await runOp(deps, finish, token, { id, status });
      return { status };
    });
  }
}
