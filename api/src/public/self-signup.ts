// Public self-service company sign-up (1480):
//   GET  /v1/public/signup/status  -> 200 { enabled: true } when SELF_SIGNUP_ENABLED=true, else 404
//   POST /v1/public/signup         -> validates, stores PENDING sign-up (24 h, hashed single-use token), queues 'signup_verify'
//   GET|POST /v1/public/signup/verify -> consumes token once, creates company via app.admin_create_company_one_seat (30-day trial),
//                                        sends existing activation link, queues 'self_signup' alert to n8n
// REVIEW STOP: public, unauthenticated, personal data (law 09-08), company creation.
import { adminPhone, DEMO_TRADES, normalizeDigits, z } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { activationUrl } from '../admin/activation.js';
import type { ActivationMailer } from '../auth/activation-mail.js';
import { sendErrorCode } from '../auth/activation-sender.js';
import { newToken, sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import type { LeadAlert } from '../lead-alert.js';

export const SELF_SIGNUP_ROUTE = '/v1/public/signup';
export const SELF_SIGNUP_STATUS_ROUTE = '/v1/public/signup/status';
export const SELF_SIGNUP_VERIFY_ROUTE = '/v1/public/signup/verify';
export const SELF_SIGNUP_BODY_LIMIT = 8 * 1024;
export const SELF_SIGNUP_ACTIVATION_DAYS = 7;

const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

const cleanLine = (min: number, max: number) => z.string().trim().min(min).max(max).regex(NO_CONTROL);

const MoroccanPhone = z
  .string()
  .max(40)
  .transform(adminPhone)
  .pipe(z.string().regex(/^\+212[5-7][0-9]{8}$/));

const AcceptedCgu = z
  .union([z.literal(true), z.enum(['oui', '1', 'on', 'true'])])
  .transform(() => true as const);

export const SelfSignupSchema = z
  .object({
    entreprise: cleanLine(2, 120),
    ice: z
      .string()
      .max(40)
      .transform((v) => normalizeDigits(v).replace(/\s+/g, ''))
      .pipe(z.string().regex(/^[0-9]{15}$/).refine((s) => !/^([0-9])\1{14}$/.test(s))),
    metier: z.enum(DEMO_TRADES),
    ville: cleanLine(1, 80),
    nom_complet: cleanLine(1, 80),
    email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
    telephone: MoroccanPhone,
    langue: z.enum(['fr', 'ar']),
    cgu: AcceptedCgu,
    // Honeypot: a person never sees it. Any value = a bot -> neutral 200, nothing stored.
    site_web: z.string().max(500).optional(),
    js: z.literal('1').optional(),
  })
  .strict();

export type SelfSignupInput = z.infer<typeof SelfSignupSchema>;

const VerifyBodySchema = z.object({ token: z.string().trim().regex(TOKEN_RE) }).strict();

export interface SelfSignupRouteDeps {
  pool: DbPool;
  /** OFF SWITCH (SELF_SIGNUP_ENABLED, default false). When false, every route answers 404. */
  enabled: boolean;
  /** Exact origins of the public site, e.g. ['https://mosaid.ma']. */
  origins: readonly string[];
  /** Customer web app origin (for building the activation link URL). */
  appUrl: string;
  /** Tries per IP address and hour (same default as demo form: 10). */
  ipMaxPerHour: number;
  /** Tries per e-mail address and hour (same default as demo form: 10). */
  emailMaxPerHour?: number;
  /** Global daily cap on self-signups (SELF_SIGNUP_DAILY_MAX, default 20). */
  dailyMax: number;
  /** Phone alert to Ali (ntfy) for daily cap or duplicate reasons (never shown to public). */
  alert?: LeadAlert;
  /** Existing activation-link mailer (Brevo template or plain-text fallback). */
  activationMailer?: ActivationMailer;
  /** Best-effort immediate sender kick for 'signup_verify' outbox row (never blocks HTTP answer). */
  kickSignupVerify?: (dedupeKey: string) => Promise<boolean>;
}

const wantsJson = (req: FastifyRequest): boolean => /application\/json/i.test(String(req.headers.accept ?? ''));

function parseForm(body: string): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null);
  for (const [k, v] of new URLSearchParams(body)) {
    const prev = out[k];
    out[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
  }
  return { ...out };
}

export function registerSelfSignupRoutes(app: FastifyInstance, deps: SelfSignupRouteDeps): void {
  const allowed = new Set(deps.origins);
  const originOf = (req: FastifyRequest): string | null => {
    const o = req.headers.origin;
    return typeof o === 'string' && allowed.has(o) ? o : null;
  };
  const fallbackOrigin = deps.origins[0] ?? 'https://mosaid.ma';

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: SELF_SIGNUP_BODY_LIMIT }, (_req, body, done) => {
    try {
      done(null, parseForm(body as string));
    } catch {
      done(Object.assign(new Error('bad_form'), { statusCode: 400 }), undefined);
    }
  });

  app.addHook('onSend', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    reply.header('vary', 'Origin');
    const origin = originOf(req);
    if (origin) reply.header('access-control-allow-origin', origin);
  });

  app.setErrorHandler(async (err: unknown, req, reply) => {
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 429) return reply.code(429).send({ code: 'rate_limited' });
    if (status === 413) return reply.code(413).send({ code: 'too_large' });
    if (typeof status === 'number' && status >= 400 && status < 500) return reply.code(400).send({ code: 'invalid_input' });
    req.log.error({ errCode: (err as { code?: unknown }).code ?? 'unknown' }, 'self_signup_error');
    return reply.code(500).send({ code: 'internal' });
  });

  const perIp = { rateLimit: { max: deps.ipMaxPerHour, timeWindow: 3_600_000 } };
  const emailMax = deps.emailMaxPerHour ?? deps.ipMaxPerHour;
  const perEmail = app.createRateLimit({
    max: emailMax,
    timeWindow: 3_600_000,
    keyGenerator: (req: FastifyRequest) => {
      const raw = (req.body as { email?: unknown } | undefined)?.email;
      const norm = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
      return `signup_email:${sha256hex(norm)}`;
    },
  });

  // Status check for the static landing page: 404 when off, 200 { enabled: true } when on.
  app.get(SELF_SIGNUP_STATUS_ROUTE, { config: perIp }, async (_req, reply) => {
    if (!deps.enabled) return reply.code(404).send({ code: 'not_found' });
    return reply.code(200).send({ enabled: true });
  });

  // Step 1: submit pending self-signup
  app.post(SELF_SIGNUP_ROUTE, { bodyLimit: SELF_SIGNUP_BODY_LIMIT, config: perIp }, async (req, reply) => {
    if (!deps.enabled) return reply.code(404).send({ code: 'not_found' });

    const origin = originOf(req);
    if (!origin) return reply.code(403).send({ code: 'bad_origin' });

    const parsed = SelfSignupSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? '')).filter((f) => f !== '' && f !== 'site_web' && f !== 'js'))].sort();
      return reply.code(400).send({ code: 'invalid_input', fields });
    }
    const d = parsed.data;

    // Honeypot: same neutral answer as success, nothing stored.
    if (d.site_web !== undefined && d.site_web.trim() !== '') {
      req.log.info('self_signup_honeypot');
      return reply.code(200).send({ ok: true, status: 'pending' });
    }

    // Per-email rate limit (copied from demo form's budget).
    const emailLimit = await perEmail(req);
    if (!emailLimit.isAllowed && emailLimit.isExceeded) {
      return reply.code(429).send({ code: 'rate_limited' });
    }

    const token = newToken();
    const tokenHash = sha256hex(token);
    const verifyPath = d.langue === 'ar' ? '/inscription/ar.html' : '/inscription/';
    const verifyUrl = `${origin}${verifyPath}#v=${token}`;

    let row: { outcome: string; reason: string | null; signup_id: string | null; dedupe_key: string | null } | undefined;
    try {
      const rows = await inTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        return conn.query<{ outcome: string; reason: string | null; signup_id: string | null; dedupe_key: string | null }>(
          `SELECT outcome, reason, signup_id::text, dedupe_key
             FROM auth.submit_self_signup($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            d.entreprise,
            d.ice,
            d.metier,
            d.ville,
            d.nom_complet,
            d.email,
            d.telephone,
            d.langue,
            true,
            tokenHash,
            verifyUrl,
            deps.dailyMax,
          ],
        );
      });
      row = rows[0];
    } catch (err) {
      const e = err as { code?: unknown; message?: unknown };
      if (e.code === 'P0001' && e.message === 'invalid_input') {
        return reply.code(400).send({ code: 'invalid_input' });
      }
      throw err;
    }

    const outcome = row?.outcome ?? 'pending';
    req.log.info({ outcome }, 'self_signup_submit');

    if (outcome === 'daily_limit') {
      deps.alert?.(`Mosaid inscription : plafond quotidien atteint (${deps.dailyMax}/jour)`);
      return reply.code(429).send({ code: 'daily_limit' });
    }

    if (outcome === 'duplicate') {
      // Never reveal whether ICE / e-mail / phone exists to the public: same neutral answer; reason goes ONLY to Ali's alert.
      deps.alert?.(`Mosaid inscription refusée (${row?.reason ?? 'duplicate'}) : ${d.entreprise}`);
      return reply.code(200).send({ ok: true, status: 'pending' });
    }

    // Best-effort immediate sender kick for 'signup_verify' (never blocks the HTTP answer; 5-min timer is fallback).
    if (row?.dedupe_key && deps.kickSignupVerify) {
      void deps.kickSignupVerify(row.dedupe_key).catch(() => undefined);
    }

    return reply.code(200).send({ ok: true, status: 'pending' });
  });

  // Shared verification handler for GET and POST
  async function handleVerify(req: FastifyRequest, reply: FastifyReply, rawToken: unknown, isGet: boolean) {
    if (!deps.enabled) return reply.code(404).send({ code: 'not_found' });

    const parsed = VerifyBodySchema.safeParse({ token: rawToken });
    const respond = (http: number, body: Record<string, unknown>, redirectStatus?: string) => {
      if (isGet && !wantsJson(req)) {
        const dest = `${fallbackOrigin}/inscription/?statut=${encodeURIComponent(redirectStatus ?? 'invalide')}`;
        return reply.code(303).header('location', dest).send();
      }
      return reply.code(http).send(body);
    };

    if (!parsed.success) {
      return respond(400, { code: 'invalid_token' }, 'invalide');
    }

    const tokenHash = sha256hex(parsed.data.token);
    const activationToken = newToken();
    const activationHash = sha256hex(activationToken);

    const rows = await inTransaction(deps.pool, async (conn) => {
      await conn.query('SET LOCAL ROLE app_auth');
      return conn.query<{
        outcome: string;
        company_id: string | null;
        owner_user_id: string | null;
        company_name: string | null;
        owner_name: string | null;
        owner_email: string | null;
        lang: string | null;
        trial_ends_on: string | null;
        activation_expires_at: string | null;
      }>(
        `SELECT outcome, company_id::text, owner_user_id::text, company_name, owner_name, owner_email, lang,
                trial_ends_on::text, activation_expires_at::text
           FROM auth.verify_self_signup($1, $2, $3)`,
        [tokenHash, activationHash, SELF_SIGNUP_ACTIVATION_DAYS],
      );
    });
    const r = rows[0];
    const outcome = r?.outcome ?? 'invalid';
    req.log.info({ outcome }, 'self_signup_verify');

    if (outcome === 'expired') {
      return respond(410, { code: 'expired' }, 'expire');
    }
    if (outcome !== 'verified' || !r?.company_id || !r.owner_email || !r.owner_name || !r.company_name) {
      return respond(400, { code: 'invalid_token' }, 'invalide');
    }

    // Send the existing activation link so the owner sets up device + password + PIN.
    let sendErr: string | null = null;
    if (deps.activationMailer?.live) {
      try {
        await deps.activationMailer.send({
          kind: 'link',
          to: r.owner_email,
          name: r.owner_name,
          company: r.company_name,
          lang: r.lang === 'ar' ? 'ar' : 'fr',
          url: activationUrl(deps.appUrl, activationToken),
          expiresAt: r.activation_expires_at ? new Date(r.activation_expires_at) : new Date(Date.now() + SELF_SIGNUP_ACTIVATION_DAYS * 86_400_000),
        });
      } catch (err) {
        sendErr = sendErrorCode(err);
        req.log.warn({ code: sendErr }, 'self_signup_activation_mail_failed');
      }
      await inTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        await conn.query('SELECT auth.self_signup_activation_sent($1, $2)', [activationHash, sendErr]);
      }).catch(() => undefined);
    }

    return respond(
      200,
      { ok: true, status: 'verified', companyName: r.company_name, trialEndsOn: r.trial_ends_on },
      'ok',
    );
  }

  app.post(SELF_SIGNUP_VERIFY_ROUTE, { bodyLimit: 1024, config: perIp }, async (req, reply) => {
    if (!deps.enabled) return reply.code(404).send({ code: 'not_found' });
    const origin = originOf(req);
    if (!origin) return reply.code(403).send({ code: 'bad_origin' });
    return handleVerify(req, reply, (req.body as { token?: unknown } | undefined)?.token, false);
  });

  app.get(SELF_SIGNUP_VERIFY_ROUTE, { config: perIp }, async (req, reply) => {
    return handleVerify(req, reply, (req.query as { token?: unknown } | undefined)?.token, true);
  });
}
