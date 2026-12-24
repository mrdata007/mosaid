// Public self-service company sign-up (1480):
//   GET  /v1/public/signup/status  -> 200 { enabled: true, aiData } when SELF_SIGNUP_ENABLED=true, else 404.
//                                     aiData (1522) = the latest published 'ai_data' text, fr + ar, every part the
//                                     sha256 covers (the page shows all of it), or null when none is published.
//   POST /v1/public/signup         -> validates, stores PENDING (or TO_REVIEW if mod-97 fails) sign-up (24 h, hashed
//                                     single-use token), queues 'signup_verify' for the ops lifecycle sender
//   POST /v1/public/signup/verify  -> consumes token once, creates company via app.admin_create_company_one_seat
//                                     (7-day trial, on the plan chosen on the form: 1574) + queues 1380 sealed activation
//                                     outbox (retried by sender),
//                                     or routes 'to_review' to 'self_signup' with review:true (identical public answer).
//   (No GET /verify: mail scanners prefetch links; creation requires an explicit POST from the confirm button.)
// 1522 + 1523: the form's "Données et IA" box (ia_donnees + ia_version / ia_langue / ia_sha256 of the text shown) is
// OPTIONAL (1523): all four fields or none. Ticked -> the new company starts with "Écrire à Mosaid IA" on and the
// owner's acceptance recorded (keyed IP hash, as the in-app accept); not ticked -> the sign-up goes through with no
// acceptance (AI off, the owner may accept later in the app). Refusal: 400 { code: terms_outdated, fields }.
// 1574: the form's "Formule" (formule = basic | pro | marches) is OPTIONAL with default 'pro' (a page cached before it, or
// any client that does not send it, gets Pro); basic -> tier 'atelier'. Anything else: 400 invalid_input. The tier goes to
// auth.submit_self_signup_plan and is given to the company at verify; it changes nothing else.
// REVIEW STOP: public, unauthenticated, personal data (law 09-08), company creation.
import type { KeyObject } from 'node:crypto';
import { adminPhone, DEMO_TRADES, normalizeDigits, type PlanTierValue, z } from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { mintSealedToken } from '../admin/activation.js';
import { newToken, sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import type { LeadAlert } from '../lead-alert.js';
import { termsIpHash } from '../terms/routes.js';

export const SELF_SIGNUP_ROUTE = '/v1/public/signup';
export const SELF_SIGNUP_STATUS_ROUTE = '/v1/public/signup/status';
export const SELF_SIGNUP_VERIFY_ROUTE = '/v1/public/signup/verify';
export const SELF_SIGNUP_BODY_LIMIT = 8 * 1024;
export const SELF_SIGNUP_ACTIVATION_DAYS = 7;

export const SIGNUP_FORMULES = ['basic', 'pro', 'marches'] as const;

const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

const cleanLine = (min: number, max: number) => z.string().trim().min(min).max(max).regex(NO_CONTROL);

/** Optional attribution tag: trimmed, control characters dropped, cut to `max`; empty = null. Never refuses signup. */
const tag = (max: number) =>
  z
    .string()
    .max(500)
    .optional()
    .transform((v) => {
      const s = (v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max).trim();
      return s === '' ? null : s;
    });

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
    // 1590: ICE is optional on the public form ("Je le donnerai plus tard"); required before first posted invoice.
    ice: z
      .string()
      .max(40)
      .optional()
      .transform((v) => {
        if (v === undefined) return null;
        const clean = normalizeDigits(v).replace(/\s+/g, '');
        return clean === '' ? null : clean;
      })
      .pipe(
        z
          .string()
          .regex(/^[0-9]{15}$/)
          .refine((s) => !/^([0-9])\1{14}$/.test(s))
          .nullable(),
      ),
    metier: z.enum(DEMO_TRADES),
    ville: cleanLine(1, 80),
    nom_complet: cleanLine(1, 80),
    email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
    telephone: MoroccanPhone,
    langue: z.enum(['fr', 'ar']),
    cgu: AcceptedCgu,
    // 1574: the plan chosen on the form (public names; basic = tier 'atelier'). Optional: default Pro.
    formule: z.enum(SIGNUP_FORMULES).optional().default('pro'),
    // 1522: the "Données et IA" box and the exact text it was ticked on (all four, or none when not ticked: 1523).
    ia_donnees: AcceptedCgu.optional(),
    ia_version: z.coerce.number().int().min(1).max(9999).optional(),
    ia_langue: z.enum(['fr', 'ar']).optional(),
    ia_sha256: z.string().trim().toLowerCase().regex(/^[0-9a-f]{64}$/).optional(),
    // 1618: optional first-party attribution from ad funnels / landing links (sanitized, never rejects signup).
    source: tag(60),
    utm_source: tag(100),
    utm_medium: tag(100),
    utm_campaign: tag(100),
    utm_content: tag(100),
    // Honeypot: a person never sees it. Any value = a bot -> neutral 200, nothing stored.
    site_web: z.string().max(500).optional(),
    js: z.literal('1').optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    // 1523: optional as a group: all four present (box ticked on that exact text) or all four absent.
    const given = [v.ia_donnees, v.ia_version, v.ia_langue, v.ia_sha256].filter((x) => x !== undefined).length;
    if (given !== 0 && given !== 4) {
      ctx.addIssue({ code: 'custom', path: ['ia_donnees'], message: 'ai_data_incomplete' });
    }
  });

/** 1574: public plan names on the form -> plan tiers in the database (PLAN_TIERS, contract/src/ops/plan.ts). */
export const SIGNUP_FORMULE_TIER = { basic: 'atelier', pro: 'pro', marches: 'marches' } as const satisfies Record<(typeof SIGNUP_FORMULES)[number], PlanTierValue>;

export type SelfSignupInput = z.infer<typeof SelfSignupSchema>;

const VerifyBodySchema = z.object({ token: z.string().trim().regex(TOKEN_RE) }).strict();

export interface SelfSignupRouteDeps {
  pool: DbPool;
  /** OFF SWITCH (SELF_SIGNUP_ENABLED, default false). When false, every route answers 404. */
  enabled: boolean;
  /** Exact origins of the public site, e.g. ['https://mosaid.ma']. */
  origins: readonly string[];
  /** Tries per IP address and hour (same default as demo form: 10). */
  ipMaxPerHour: number;
  /** Tries per e-mail address and hour (same default as demo form: 10). */
  emailMaxPerHour?: number;
  /** Global daily cap on verified self-signup companies (SELF_SIGNUP_DAILY_MAX, default 20). */
  dailyMax: number;
  /** Separate higher daily cap on pending submissions (SELF_SIGNUP_PENDING_MAX, default 200). */
  pendingMax?: number;
  /** Phone alert to Ali (ntfy) for daily cap or duplicate reasons (never shown to public). */
  alert?: LeadAlert;
  /** RSA public key for sealing tokens into the 1380 auth.activation_outbox (derived from ACTIVATION_OUTBOX_PRIVATE_KEY). */
  activationSealKey: KeyObject | null;
  /** The server's PIN pepper: keys the IP hash of the 'ai_data' acceptance (same hash as POST /v1/terms/accept). */
  pepper: string;
}

interface AiDataRow {
  version: number;
  lang: 'fr' | 'ar';
  title: string;
  summary: string;
  checkbox_label: string;
  popup: string;
  body: string;
  body_sha256: string;
  draft: boolean;
}

export interface SignupAiDataText {
  title: string;
  summary: string;
  checkbox: string;
  popup: string;
  body: string;
  sha256: string;
}

/** 1522: the public sign-up page's "Données et IA" text, or null when none is published. */
export interface SignupAiData {
  version: number;
  draft: boolean;
  fr: SignupAiDataText;
  ar: SignupAiDataText;
}

export function toSignupAiData(rows: readonly AiDataRow[]): SignupAiData | null {
  const fr = rows.find((r) => r.lang === 'fr');
  const ar = rows.find((r) => r.lang === 'ar');
  if (!fr || !ar) return null;
  const text = (r: AiDataRow): SignupAiDataText => ({
    title: r.title,
    summary: r.summary,
    checkbox: r.checkbox_label,
    popup: r.popup,
    body: r.body,
    sha256: r.body_sha256,
  });
  return { version: fr.version, draft: fr.draft, fr: text(fr), ar: text(ar) };
}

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
  const pendingMax = deps.pendingMax ?? 200;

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

  // CORS preflight for allowed public site origins (browsers send OPTIONS for application/json POSTs)
  for (const route of [SELF_SIGNUP_ROUTE, SELF_SIGNUP_VERIFY_ROUTE]) {
    app.options(route, async (req, reply) => {
      if (!deps.enabled) return reply.code(404).send({ code: 'not_found' });
      const origin = originOf(req);
      if (!origin) return reply.code(403).send({ code: 'bad_origin' });
      reply
        .header('access-control-allow-methods', 'POST, OPTIONS')
        .header('access-control-allow-headers', 'content-type, accept')
        .header('access-control-max-age', '600');
      return reply.code(204).send();
    });
  }

  // Status check for the static landing page: 404 when off, 200 { enabled: true, aiData } when on.
  app.get(SELF_SIGNUP_STATUS_ROUTE, { config: perIp }, async (_req, reply) => {
    if (!deps.enabled) return reply.code(404).send({ code: 'not_found' });
    const rows = await inTransaction(deps.pool, async (conn) => {
      await conn.query('SET LOCAL ROLE app_auth');
      return conn.query<AiDataRow>(
        `SELECT version, lang, title, summary, checkbox_label, popup, body, body_sha256, draft FROM auth.signup_ai_data_text()`,
      );
    });
    return reply.code(200).send({ enabled: true, aiData: toSignupAiData(rows) });
  });

  // Step 1: submit pending (or to_review) self-signup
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

    // 1522: the box ticked -> the text it was ticked on + the keyed IP hash; not ticked -> NULLs (1523: the sign-up
    // goes through with no 'ai_data' acceptance).
    const ai = d.ia_donnees
      ? { version: d.ia_version ?? null, lang: d.ia_langue ?? null, sha: d.ia_sha256 ?? null, ip: termsIpHash(deps.pepper, req.ip) }
      : { version: null, lang: null, sha: null, ip: null };

    let row: { outcome: string; reason: string | null; signup_id: string | null; dedupe_key: string | null } | undefined;
    try {
      const rows = await inTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        return conn.query<{ outcome: string; reason: string | null; signup_id: string | null; dedupe_key: string | null }>(
          `SELECT outcome, reason, signup_id::text, dedupe_key
             FROM auth.submit_self_signup_attributed($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)`,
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
            pendingMax,
            ai.version,
            ai.lang,
            ai.sha,
            ai.ip,
            SIGNUP_FORMULE_TIER[d.formule],
            d.source,
            d.utm_source,
            d.utm_medium,
            d.utm_campaign,
            d.utm_content,
          ],
        );
      });
      row = rows[0];
    } catch (err) {
      const e = err as { code?: unknown; message?: unknown };
      if (e.code === 'P0001' && e.message === 'invalid_input') {
        return reply.code(400).send({ code: 'invalid_input' });
      }
      if (e.code === 'P0001' && e.message === 'terms_outdated') {
        return reply.code(400).send({ code: e.message, fields: ['ia_donnees'] });
      }
      throw err;
    }

    const outcome = row?.outcome ?? 'pending';
    req.log.info({ outcome }, 'self_signup_submit');

    if (outcome === 'daily_limit') {
      deps.alert?.(`Mosaid inscription : plafond atteint (${row?.reason ?? 'daily_limit'})`);
      return reply.code(429).send({ code: 'daily_limit' });
    }

    if (outcome === 'duplicate') {
      // Never reveal whether ICE / e-mail / phone exists to the public: same neutral answer; reason goes ONLY to Ali's alert.
      deps.alert?.(`Mosaid inscription refusée (${row?.reason ?? 'duplicate'}) : ${d.entreprise}`);
      return reply.code(200).send({ ok: true, status: 'pending' });
    }

    // 'signup_verify' is queued in app.lifecycle_event_outbox; the ops sender (1-min timer) posts it to n8n.
    return reply.code(200).send({ ok: true, status: 'pending' });
  });

  // Step 2: POST-only verification (no GET route: mail scanners prefetch links; creation requires user click).
  app.post(SELF_SIGNUP_VERIFY_ROUTE, { bodyLimit: 1024, config: perIp }, async (req, reply) => {
    if (!deps.enabled) return reply.code(404).send({ code: 'not_found' });

    const origin = originOf(req);
    if (!origin) return reply.code(403).send({ code: 'bad_origin' });

    const parsed = VerifyBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ code: 'invalid_token' });
    }

    // Fail closed if the 1380 activation outbox seal key is not configured: never create a company without a queued link.
    if (!deps.activationSealKey) {
      req.log.error('self_signup_no_activation_seal_key');
      return reply.code(503).send({ code: 'activation_unavailable' });
    }

    const tokenHash = sha256hex(parsed.data.token);
    const minted = mintSealedToken(deps.activationSealKey);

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
           FROM auth.verify_self_signup($1, $2, $3, $4, $5)`,
        [tokenHash, minted.hash, minted.sealed, SELF_SIGNUP_ACTIVATION_DAYS, deps.dailyMax],
      );
    });
    const r = rows[0];
    const outcome = r?.outcome ?? 'invalid';
    req.log.info({ outcome }, 'self_signup_verify');

    if (outcome === 'expired') return reply.code(410).send({ code: 'expired' });
    if (outcome === 'daily_limit') {
      deps.alert?.(`Mosaid inscription : plafond quotidien de créations atteint (${deps.dailyMax}/jour)`);
      return reply.code(429).send({ code: 'daily_limit' });
    }
    if (outcome !== 'verified') return reply.code(400).send({ code: 'invalid_token' });

    // Identical neutral answer whether automatic creation or routed to 'to_review'.
    return reply.code(200).send({ ok: true, status: 'verified' });
  });
}
