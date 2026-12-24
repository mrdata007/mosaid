// 1610: the form of the free guide 2027 ad landing pages (mosaid.ma/guide-2027/, ar.html).
//   GET  /v1/public/guide-leads/token -> 200 { token }: the form token (public/guide-token.ts), 3 s to 30 min, once.
//   POST /v1/public/guide-leads       -> stores the lead, then (after the answer) one Brevo double opt-in call.
// REVIEW STOP: public, unauthenticated, personal data (law 09-08).
//
// - Like the demo form and the sign-up (demo-request.ts, self-signup.ts): no login, no cookie read, outside the op
//   registry; own scope for its body parser, CORS (allowed site origins only) and error shapes. OFF (404) unless
//   BREVO_GUIDE_LIST_ID and BREVO_GUIDE_DOI_TEMPLATE_ID are set.
// - Body: form-urlencoded or JSON; 4 KB max. Strict schema: prenom (letters, spaces, ' and - only, 1-40: it is printed
//   in the confirmation e-mail, so no digit, link or phone), email (syntax + a short list of throwaway domains),
//   secteur, langue, consentement (the unticked box must be ticked), jeton (the form token), optional source / utm_*
//   (cut to 60 / 100 characters, never refused for length). Bad values -> 400 invalid_input with the field NAMES only.
// - Honeypot `site_web`: filled -> the same answer as a success, nothing stored.
// - Form token missing / wrong / too early / too old / used -> 400 form_expired (the page gets a new one and sends
//   again once). Without JavaScript there is no token: the API sends the visitor back to #erreur.
// - Rate limits, counted only for well-formed forms with a valid token: per IP (GUIDE_IP_MAX_PER_HOUR, default 30:
//   phones share carrier addresses), per network /24 IPv4 or /48 IPv6 (GUIDE_NET_MAX_PER_HOUR, default 60) and per
//   e-mail (5 an hour, keyed by a hash). The token GET: 120 per IP and hour. 429 rate_limited.
// - ONE neutral answer for every accepted form: 200 { ok: true, status: 'pending' }: new e-mail, known e-mail, bot.
//   Nobody can learn whether an address is already on the list. Every accepted form is stored.
// - Brevo: when the row is claimed (not yet synced, under the daily cap of Brevo calls GUIDE_BREVO_DAILY_MAX), ONE
//   double opt-in call (mail/brevo-guide.ts) runs AFTER the answer (never blocks the form); its outcome is stored as a
//   code. Brevo down or not configured: the lead is kept and `deploy/mosaid.sh guide-leads-sync` (timer) retries.
// - Alerts to Ali's phone (no personal data), at most one a day each: the day's Brevo cap is reached; more than
//   GUIDE_NEW_ALERT new leads in a day.
// - Logs: the outcome and a 12-hex tag of the e-mail's hash only. Never the address, the name or a key.
// - Without JavaScript (Accept without application/json): 303 to <origin>/guide-2027/[ar.html]#envoye or #erreur.
import { z } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import type { LeadAlert } from '../lead-alert.js';
import { emailTag, GUIDE_OFFERS, GUIDE_SECTORS, validFirstName, type GuideBrevoResult, type GuideLead, type GuideOffer } from '../mail/brevo-guide.js';
import { networkOf, type GuideTokens } from './guide-token.js';

export const GUIDE_LEADS_ROUTE = '/v1/public/guide-leads';
export const GUIDE_TOKEN_ROUTE = '/v1/public/guide-leads/token';
export const GUIDE_LEADS_BODY_LIMIT = 4 * 1024;
/** New leads in a day above which Ali gets one alert (they are all stored; the Brevo cap protects the quota). */
export const GUIDE_NEW_ALERT = 1000;
export const GUIDE_EMAIL_MAX_PER_HOUR = 5;
export const GUIDE_TOKEN_MAX_PER_HOUR = 120;

/** Throwaway mailbox domains refused on the form (an obviously bad address: no guide can reach a real person). */
export const DISPOSABLE_DOMAINS: ReadonlySet<string> = new Set([
  'mailinator.com',
  'yopmail.com',
  'yopmail.fr',
  'guerrillamail.com',
  'guerrillamail.net',
  'sharklasers.com',
  '10minutemail.com',
  'temp-mail.org',
  'tempmail.com',
  'tempmailo.com',
  'trashmail.com',
  'getnada.com',
  'dispostable.com',
  'maildrop.cc',
  'throwawaymail.com',
  'fakeinbox.com',
  'mailnesia.com',
  'mohmal.com',
  'example.com',
  'example.org',
  'example.net',
  'test.com',
]);

// One address, no spaces, no brackets / quotes / commas, a dotted domain ending in 2+ letters (the table's CHECK).
const EMAIL_RE = /^[^\s@<>()[\]",;:\\]+@[^\s@<>()[\]",;:\\]+\.[a-z]{2,}$/;

/** An optional tracking value: trimmed, control characters dropped, cut to `max`; empty = null. Never refused for length. */
const tag = (max: number) =>
  z
    .string()
    .max(500)
    .optional()
    .transform((v) => {
      const s = (v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max).trim();
      return s === '' ? null : s;
    });

const Consent = z.union([z.literal(true), z.enum(['oui', '1', 'on', 'true'])]).transform(() => true as const);

export const GuideLeadSchema = z
  .object({
    prenom: z
      .string()
      .max(200)
      .transform((v) => v.trim().replace(/\s+/g, ' '))
      .refine(validFirstName),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .pipe(z.email())
      .refine((e) => e.length >= 6 && EMAIL_RE.test(e) && !e.includes('..'))
      .refine((e) => !DISPOSABLE_DOMAINS.has(e.slice(e.lastIndexOf('@') + 1))),
    secteur: z.enum(GUIDE_SECTORS),
    langue: z.enum(['fr', 'ar']),
    consentement: Consent,
    offre: z.enum(GUIDE_OFFERS).optional().default('guide-2027'),
    source: tag(60),
    utm_source: tag(100),
    utm_medium: tag(100),
    utm_campaign: tag(100),
    utm_content: tag(100),
    // The form token (GET /v1/public/guide-leads/token). Checked after the honeypot.
    jeton: z.string().max(200).optional(),
    // Honeypot: a person never sees it. Any value = a bot -> neutral 200, nothing stored.
    site_web: z.string().max(500).optional(),
    js: z.literal('1').optional(),
  })
  .strict();

export type GuideLeadInput = z.infer<typeof GuideLeadSchema>;

export interface GuideLeadRouteDeps {
  pool: DbPool;
  /** BREVO_GUIDE_LIST_ID + BREVO_GUIDE_DOI_TEMPLATE_ID set. False = every route answers 404 (unless enabledOffers is non-empty). */
  enabled: boolean;
  /** 1618: exact set of enabled offers. When omitted, defaults to ['guide-2027'] if enabled is true, else empty. */
  enabledOffers?: ReadonlySet<GuideOffer>;
  /** Exact origins of the public site, e.g. ['https://mosaid.ma']. */
  origins: readonly string[];
  /** The form tokens (issue on GET, check on POST). */
  tokens: GuideTokens;
  /** Tries per IP address and hour (GUIDE_IP_MAX_PER_HOUR, default 30). */
  ipMaxPerHour: number;
  /** Tries per network (/24 IPv4, /48 IPv6) and hour (GUIDE_NET_MAX_PER_HOUR, default 60). */
  netMaxPerHour: number;
  /** Tries per e-mail and hour (default 5). */
  emailMaxPerHour?: number;
  /** Brevo double opt-in calls a day (GUIDE_BREVO_DAILY_MAX, default 100). */
  brevoDailyMax: number;
  /** New leads a day above which Ali gets one alert (default GUIDE_NEW_ALERT). */
  newAlertAbove?: number;
  /** The Brevo call (default / guide-2027); null = Brevo not configured on this server (leads wait for the retry job). */
  brevo: ((lead: GuideLead) => Promise<GuideBrevoResult>) | null;
  /** 1618: optional per-offer Brevo senders; falls back to `brevo` for 'guide-2027'. */
  brevoByOffer?: Partial<Record<GuideOffer, ((lead: GuideLead) => Promise<GuideBrevoResult>) | null>>;
  /** Phone alert to Ali (ntfy): Brevo cap reached, unusual day. Never personal data. */
  alert?: LeadAlert;
  /** Tests: receives the background Brevo job so it can be awaited. */
  track?: (job: Promise<void>) => void;
}

const wantsJson = (req: FastifyRequest): boolean => /application\/json/i.test(String(req.headers.accept ?? ''));

/** Form-urlencoded body -> object. A field sent twice becomes an array, which the schema refuses. */
function parseForm(body: string): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null);
  for (const [k, v] of new URLSearchParams(body)) {
    const prev = out[k];
    out[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
  }
  return { ...out };
}

type Outcome = { ok: true } | { ok: false; http: number; code: string; fields?: string[] };

function send(req: FastifyRequest, reply: FastifyReply, origin: string | null, o: Outcome) {
  if (!wantsJson(req) && origin) {
    // Plain HTML form (no JavaScript): back to the page that sent it (one of OUR origins: never an open redirect).
    const body = req.body as { langue?: unknown; offre?: unknown } | undefined;
    const lang = body?.langue === 'ar' ? 'ar.html' : '';
    const folder = body?.offre === 'pack-btp' ? 'pack-btp' : 'guide-2027';
    return reply.code(303).header('location', `${origin}/${folder}/${lang}#${o.ok ? 'envoye' : 'erreur'}`).send();
  }
  if (o.ok) return reply.code(200).send({ ok: true, status: 'pending' });
  return reply.code(o.http).send(o.fields ? { code: o.code, fields: o.fields } : { code: o.code });
}

interface SubmitRow {
  outcome: string;
  lead_id: string | null;
  claimed: boolean;
  cap_hit: boolean;
  new_today: number;
  offer: string | null;
  email: string | null;
  first_name: string | null;
  sector: string | null;
  language: string | null;
  source: string | null;
}

/** Runs one claimed Brevo call and stores its outcome. Never throws (logs a code only). */
export async function runGuideBrevoJob(
  pool: DbPool,
  brevo: (lead: GuideLead) => Promise<GuideBrevoResult>,
  id: string,
  lead: GuideLead,
  log: { warn: (o: object, m: string) => void },
): Promise<GuideBrevoResult> {
  let r: GuideBrevoResult;
  try {
    r = await brevo(lead);
  } catch {
    r = { ok: false, retry: true, error: 'network' };
  }
  try {
    await inTransaction(pool, async (conn) => {
      await conn.query('SET LOCAL ROLE app_auth');
      await conn.query('SELECT auth.guide_lead_brevo_result($1::uuid, $2, $3, $4)', [id, r.ok, r.ok ? null : r.error, r.ok ? null : r.retry]);
    });
  } catch (err) {
    log.warn({ errCode: (err as { code?: unknown }).code ?? 'unknown' }, 'guide_lead_brevo_store_failed');
  }
  if (!r.ok) log.warn({ error: r.error, lead: emailTag(lead.email) }, 'guide_lead_brevo_failed');
  return r;
}

export function registerGuideLeadRoutes(app: FastifyInstance, deps: GuideLeadRouteDeps): void {
  const activeOffers: ReadonlySet<GuideOffer> = deps.enabledOffers ?? (deps.enabled ? new Set<GuideOffer>(['guide-2027']) : new Set<GuideOffer>());
  const anyEnabled = activeOffers.size > 0;
  const senderFor = (offer: GuideOffer): ((lead: GuideLead) => Promise<GuideBrevoResult>) | null => {
    if (deps.brevoByOffer && Object.hasOwn(deps.brevoByOffer, offer)) {
      return deps.brevoByOffer[offer] ?? null;
    }
    return offer === 'guide-2027' ? deps.brevo : null;
  };
  const allowed = new Set(deps.origins);
  const originOf = (req: FastifyRequest): string | null => {
    const o = req.headers.origin;
    return typeof o === 'string' && allowed.has(o) ? o : null;
  };
  let lastBusyAlert = '';
  const today = () => new Date().toISOString().slice(0, 10); // UTC = Casablanca

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: GUIDE_LEADS_BODY_LIMIT }, (_req, body, done) => {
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
    const origin = originOf(req);
    if (status === 429) return send(req, reply, origin, { ok: false, http: 429, code: 'rate_limited' });
    if (status === 413) return send(req, reply, origin, { ok: false, http: 413, code: 'too_large' });
    if (typeof status === 'number' && status >= 400 && status < 500) return send(req, reply, origin, { ok: false, http: 400, code: 'invalid_input' });
    req.log.error({ errCode: (err as { code?: unknown }).code ?? 'unknown' }, 'guide_lead_error');
    return send(req, reply, origin, { ok: false, http: 500, code: 'internal' });
  });

  const hour = 3_600_000;
  const perIp = app.createRateLimit({ max: deps.ipMaxPerHour, timeWindow: hour, keyGenerator: (req: FastifyRequest) => `guide_ip:${req.ip}` });
  const perNet = app.createRateLimit({ max: deps.netMaxPerHour, timeWindow: hour, keyGenerator: (req: FastifyRequest) => `guide_net:${networkOf(req.ip)}` });
  const perEmail = app.createRateLimit({
    max: deps.emailMaxPerHour ?? GUIDE_EMAIL_MAX_PER_HOUR,
    timeWindow: hour,
    keyGenerator: (req: FastifyRequest) => {
      const raw = (req.body as { email?: unknown } | undefined)?.email;
      const norm = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
      return `guide_email:${sha256hex(norm)}`;
    },
  });

  app.options(GUIDE_LEADS_ROUTE, async (req, reply) => {
    if (!anyEnabled) return reply.code(404).send({ code: 'not_found' });
    if (!originOf(req)) return reply.code(403).send({ code: 'bad_origin' });
    reply
      .header('access-control-allow-methods', 'POST, OPTIONS')
      .header('access-control-allow-headers', 'content-type, accept')
      .header('access-control-max-age', '600');
    return reply.code(204).send();
  });

  app.get(GUIDE_TOKEN_ROUTE, { config: { rateLimit: { max: GUIDE_TOKEN_MAX_PER_HOUR, timeWindow: hour } } }, async (req, reply) => {
    if (!anyEnabled) return reply.code(404).send({ code: 'not_found' });
    if (!originOf(req)) return reply.code(403).send({ code: 'bad_origin' });
    return reply.code(200).send({ token: deps.tokens.issue(req.ip) });
  });

  app.post(GUIDE_LEADS_ROUTE, { bodyLimit: GUIDE_LEADS_BODY_LIMIT }, async (req, reply) => {
    if (!anyEnabled) return reply.code(404).send({ code: 'not_found' });
    const origin = originOf(req);
    if (!origin) return reply.code(403).send({ code: 'bad_origin' });

    const rawOffre = (req.body as { offre?: unknown } | undefined)?.offre;
    const requestedOffer: GuideOffer = rawOffre === undefined ? 'guide-2027' : (GUIDE_OFFERS as readonly unknown[]).includes(rawOffre) ? (rawOffre as GuideOffer) : 'guide-2027';
    if ((rawOffre === undefined || (GUIDE_OFFERS as readonly unknown[]).includes(rawOffre)) && !activeOffers.has(requestedOffer)) {
      return reply.code(404).send({ code: 'not_found' });
    }

    const parsed = GuideLeadSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? '')).filter((f) => f !== '' && f !== 'site_web' && f !== 'js' && f !== 'jeton'))].sort();
      return send(req, reply, origin, { ok: false, http: 400, code: 'invalid_input', fields });
    }
    const d = parsed.data;
    if (!activeOffers.has(d.offre)) return reply.code(404).send({ code: 'not_found' });

    if (d.site_web !== undefined && d.site_web.trim() !== '') {
      req.log.info('guide_lead_honeypot');
      return send(req, reply, origin, { ok: true });
    }

    const tok = deps.tokens.check(d.jeton, req.ip);
    if (tok !== 'ok') {
      req.log.info({ token: tok }, 'guide_lead_token');
      return send(req, reply, origin, { ok: false, http: 400, code: 'form_expired' });
    }

    for (const limit of [perIp, perNet, perEmail]) {
      const r = await limit(req);
      if (!r.isAllowed && r.isExceeded) return send(req, reply, origin, { ok: false, http: 429, code: 'rate_limited' });
    }

    const offerBrevo = senderFor(d.offre);
    let row: SubmitRow | undefined;
    try {
      const rows = await inTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        return conn.query<SubmitRow>(
          `SELECT outcome, lead_id::text, claimed, cap_hit, new_today, offer, email, first_name, sector, language, source
             FROM auth.submit_guide_lead_offer($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [d.email, d.prenom, d.secteur, d.langue, d.source, d.utm_source, d.utm_medium, d.utm_campaign, d.utm_content, offerBrevo !== null, deps.brevoDailyMax, d.offre],
        );
      });
      row = rows[0];
    } catch (err) {
      const e = err as { code?: unknown; message?: unknown };
      if (e.code === 'P0001' && e.message === 'invalid_input') {
        return send(req, reply, origin, { ok: false, http: 400, code: 'invalid_input' });
      }
      throw err;
    }

    req.log.info({ offer: d.offre, outcome: row?.outcome ?? 'existing', claimed: row?.claimed === true, capHit: row?.cap_hit === true, lead: emailTag(d.email) }, 'guide_lead');

    if (row?.cap_hit) {
      // One alert a day (the database remembers it, shared with the retry job).
      try {
        const [a] = await inTransaction(deps.pool, async (conn) => {
          await conn.query('SET LOCAL ROLE app_auth');
          return conn.query<{ r: boolean }>('SELECT auth.guide_brevo_cap_alert_once($1) AS r', [deps.brevoDailyMax]);
        });
        if (a?.r) deps.alert?.(`Mosaid leads (${d.offre}) : plafond du jour atteint (${deps.brevoDailyMax} e-mails Brevo). Les nouveaux contacts sont gardés et partiront demain.`);
      } catch {
        // the alert is a convenience; the lead is stored
      }
    }
    if ((row?.new_today ?? 0) > (deps.newAlertAbove ?? GUIDE_NEW_ALERT) && lastBusyAlert !== today()) {
      lastBusyAlert = today();
      deps.alert?.(`Mosaid leads : plus de ${deps.newAlertAbove ?? GUIDE_NEW_ALERT} nouveaux contacts aujourd'hui (vérifier s'il s'agit de robots).`);
    }

    if (row?.claimed && row.lead_id && row.email && offerBrevo) {
      const lead: GuideLead = {
        offer: row.offer === 'pack-btp' ? 'pack-btp' : 'guide-2027',
        email: row.email,
        firstName: row.first_name ?? d.prenom,
        sector: (row.sector ?? d.secteur) as GuideLead['sector'],
        language: row.language === 'ar' ? 'ar' : 'fr',
        source: row.source,
      };
      const job = runGuideBrevoJob(deps.pool, offerBrevo, row.lead_id, lead, req.log).then(() => undefined);
      deps.track?.(job);
    }

    return send(req, reply, origin, { ok: true });
  });
}
