// POST /v1/public/demo-request: the "Parlez à notre équipe" form of the public site (mosaid.ma).
// REVIEW STOP: public, unauthenticated, personal data (law 09-08).
//
// - No login, no cookie read, outside the op registry (like /healthz). The web CSRF guard skips
//   /v1/public/* because these routes never use a session (auth/web-guard.ts).
// - Origin: must be one of PUBLIC_SITE_ORIGINS (default https://mosaid.ma). Missing or other -> 403
//   bad_origin, nothing stored. CORS: Access-Control-Allow-Origin = that exact origin, on this route
//   only. The page sends a "simple" request (form-urlencoded, Accept: application/json), so there is
//   no preflight and the rest of the API keeps answering no CORS at all.
// - Body: form-urlencoded (the page, with or without JavaScript) or JSON; 8 KB max (413 too_large).
//   Strict Zod schema: unknown fields, repeated fields and bad values -> 400 invalid_input with the
//   NAMES of the bad fields (never their values).
// - Honeypot: hidden field `site_web`. Filled -> the same answer as a success, nothing stored.
// - Rate limit per IP (@fastify/rate-limit): DEMO_IP_MAX_PER_HOUR (default 10) per hour, every try
//   counted (good, bad, honeypot). 429 rate_limited.
// - Storage: auth.submit_demo_request (0191) as app_auth. Same e-mail + ICE within 24 h -> stored
//   once, answer already_received. The answer never contains a submitted value.
// - Without JavaScript (Accept without application/json): 303 to <origin>/demande-recue.html
//   (#deja for a duplicate) or <origin>/demo.html?erreur=<code>[&champs=a,b]#erreur-<code> (the page
//   shows the matching message with CSS :target). The origin is one of the allowed ones, so this is
//   never an open redirect.
// - 1360: the rest of the prospect's file, every field OPTIONAL (the short site form keeps working): telephone
//   (normalised as the admin seat's phone: contract AdminPhone, Arabic-Indic digits too), ville, metier, tva,
//   langue, depart, import_depuis, gerant, installe_seul, installateur_nom, installateur_tel. A second person
//   (installateur_*) only when installe_seul is no, and then both. Booleans: oui/non, 1/0, true/false.
// - 1455: a NEW stored request also sends the « demande reçue » e-mail to the prospect (template demo-received, only
//   the first name and the company name leave; no template id = no e-mail). Fire-and-forget, never fails the form.
// - No other e-mail, no other outside service. One short phone alert (ntfy, ALERT_NTFY_URL) for a NEW stored
//   request: company name and size only, fire-and-forget, never for duplicates, bots or refusals.
import { AdminPhone, DEMO_TRADES, normalizeDigits, z } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import { demoAlertText, type LeadAlert } from '../lead-alert.js';
import type { DemoReceivedSender } from '../mail/demo-received.js';

export const DEMO_ROUTE = '/v1/public/demo-request';
export const DEMO_BODY_LIMIT = 8 * 1024;
export const COMPANY_SIZES = ['1-10', '11-50', '51-200', '200+'] as const;

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v === undefined || v === '' ? null : v));

/** An optional yes / no field: a JSON boolean or the form's text (oui/non, 1/0, true/false); empty = not answered. */
const yesNo = z
  .union([z.boolean(), z.enum(['oui', 'non', '1', '0', 'true', 'false', ''])])
  .optional()
  .transform((v) => (v === undefined || v === '' ? null : v === true || v === 'oui' || v === '1' || v === 'true'));
/** An optional phone: empty = not given; otherwise the admin seat's rule (E.164). */
const optionalPhone = z
  .string()
  .max(40)
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? null : v))
  .pipe(z.union([z.null(), AdminPhone]));
const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;
const optionalLine = (max: number) =>
  optionalText(max).pipe(z.union([z.null(), z.string().regex(NO_CONTROL)]));
const optionalEnum = <const T extends readonly [string, ...string[]]>(values: T) =>
  z
    .union([z.enum(values), z.literal('')])
    .optional()
    .transform((v) => (v === undefined || v === '' ? null : v));

/** The form's fields. Names are the HTML `name`s of landing/index.html and ar.html. */
export const DemoRequestSchema = z
  .object({
    prenom: text(1, 80),
    nom: text(1, 80),
    email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
    taille: z.enum(COMPANY_SIZES),
    entreprise: text(2, 160),
    // Spaces typed between digit groups are dropped; then exactly 15 digits.
    ice: z
      .string()
      .max(40)
      .transform((v) => normalizeDigits(v).replace(/\s+/g, ''))
      .pipe(z.string().regex(/^[0-9]{15}$/)),
    role: optionalText(120),
    source: optionalText(200),
    // 1360: the rest of the file (optional)
    telephone: optionalPhone,
    ville: optionalLine(80),
    metier: optionalEnum(DEMO_TRADES),
    tva: yesNo,
    langue: optionalEnum(['fr', 'ar'] as const),
    depart: optionalEnum(['zero', 'import'] as const),
    import_depuis: optionalLine(120),
    gerant: yesNo,
    installe_seul: yesNo,
    installateur_nom: optionalLine(80),
    installateur_tel: optionalPhone,
    // Honeypot: a person never sees it. Any value = a bot.
    site_web: z.string().max(500).optional(),
    // Set by the page's script; only used to choose the answer type, never stored.
    js: z.literal('1').optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    // a second person only when the requester does not set Mosaid up himself, and then name + phone
    const second = d.installateur_nom !== null || d.installateur_tel !== null;
    if (d.installe_seul !== false && second) ctx.addIssue({ code: 'custom', path: ['installe_seul'], message: 'setup' });
    if (d.installe_seul === false && d.installateur_nom === null) ctx.addIssue({ code: 'custom', path: ['installateur_nom'], message: 'setup' });
    if (d.installe_seul === false && d.installateur_tel === null) ctx.addIssue({ code: 'custom', path: ['installateur_tel'], message: 'setup' });
    if (d.installateur_tel !== null && d.installateur_tel === d.telephone) ctx.addIssue({ code: 'custom', path: ['installateur_tel'], message: 'same_phone' });
    if (d.import_depuis !== null && d.depart !== 'import') ctx.addIssue({ code: 'custom', path: ['import_depuis'], message: 'import' });
  });

export type DemoRequestInput = z.infer<typeof DemoRequestSchema>;

export interface DemoRouteDeps {
  pool: DbPool;
  /** Exact origins of the public site, e.g. ['https://mosaid.ma']. */
  origins: readonly string[];
  /** Requests per IP address and hour. */
  ipMaxPerHour: number;
  /** Phone alert for a new request (ntfy). Absent = none. */
  alert?: LeadAlert;
  /** 1455: the « demande reçue » e-mail to the prospect (new request only). Absent = none. */
  receivedMail?: DemoReceivedSender;
}

type Outcome =
  | { ok: true; status: 'received' | 'already_received' }
  | { ok: false; http: number; code: string; fields?: string[] };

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

function send(req: FastifyRequest, reply: FastifyReply, origin: string | null, o: Outcome) {
  if (!wantsJson(req) && origin) {
    // Plain HTML form (no JavaScript): back to a page of the site that sent it.
    const url = o.ok
      ? `${origin}/demande-recue.html${o.status === 'already_received' ? '#deja' : ''}`
      : `${origin}/demo.html?erreur=${encodeURIComponent(o.code)}${o.fields?.length ? `&champs=${encodeURIComponent(o.fields.join(','))}` : ''}#erreur-${o.code}`;
    return reply.code(303).header('location', url).send();
  }
  if (o.ok) return reply.code(200).send({ ok: true, status: o.status });
  return reply.code(o.http).send(o.fields ? { code: o.code, fields: o.fields } : { code: o.code });
}

export function registerDemoRequestRoute(app: FastifyInstance, deps: DemoRouteDeps): void {
  const allowed = new Set(deps.origins);
  const originOf = (req: FastifyRequest): string | null => {
    const o = req.headers.origin;
    return typeof o === 'string' && allowed.has(o) ? o : null;
  };

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: DEMO_BODY_LIMIT }, (_req, body, done) => {
    try {
      done(null, parseForm(body as string));
    } catch {
      done(Object.assign(new Error('bad_form'), { statusCode: 400 }), undefined);
    }
  });

  // CORS for the allowed origin only, on every answer of this scope (errors and 429 included), so
  // the page's script can read them. Nothing else gets CORS headers.
  app.addHook('onSend', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    reply.header('vary', 'Origin');
    const origin = originOf(req);
    if (origin) reply.header('access-control-allow-origin', origin);
  });

  // Errors raised before the handler (rate limit, body too large, bad body) keep the same shapes and
  // the same no-JS redirect.
  app.setErrorHandler(async (err: unknown, req, reply) => {
    const status = (err as { statusCode?: number }).statusCode;
    const origin = originOf(req);
    if (status === 429) return send(req, reply, origin, { ok: false, http: 429, code: 'rate_limited' });
    if (status === 413) return send(req, reply, origin, { ok: false, http: 413, code: 'too_large' });
    if (typeof status === 'number' && status >= 400 && status < 500) return send(req, reply, origin, { ok: false, http: 400, code: 'invalid_input' });
    req.log.error({ errCode: (err as { code?: unknown }).code ?? 'unknown' }, 'demo_request_error');
    return send(req, reply, origin, { ok: false, http: 500, code: 'internal' });
  });

  app.post(
    DEMO_ROUTE,
    {
      bodyLimit: DEMO_BODY_LIMIT,
      config: { rateLimit: { max: deps.ipMaxPerHour, timeWindow: 3_600_000 } },
    },
    async (req, reply) => {
      const origin = originOf(req);
      // Only the public site's pages: no Origin (scripts, curl) or another site -> refused, nothing
      // stored. One exception for people: a plain HTML form post whose browser hid its origin
      // ("Origin: null", strict referrer settings) goes back to OUR first site's form with a message
      // (never to the sender's address, so still no open redirect).
      if (!origin) {
        if (!wantsJson(req) && req.headers.origin === 'null' && deps.origins[0]) {
          return send(req, reply, deps.origins[0], { ok: false, http: 403, code: 'bad_origin' });
        }
        return reply.code(403).send({ code: 'bad_origin' });
      }

      const parsed = DemoRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const fields = [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? '')).filter((f) => f !== '' && f !== 'site_web' && f !== 'js'))].sort();
        return send(req, reply, origin, { ok: false, http: 400, code: 'invalid_input', fields });
      }
      const d = parsed.data;
      if (d.site_web !== undefined && d.site_web.trim() !== '') {
        // A bot filled the hidden field: same answer as a success, nothing stored, nothing logged
        // but the fact.
        req.log.info('demo_request_honeypot');
        return send(req, reply, origin, { ok: true, status: 'received' });
      }

      let status: 'received' | 'already_received';
      try {
        const rows = await inTransaction(deps.pool, async (conn) => {
          await conn.query('SET LOCAL ROLE app_auth');
          return conn.query<{ r: string }>(
            'SELECT auth.submit_demo_request($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) AS r',
            [
            d.prenom,
            d.nom,
            d.email,
            d.taille,
            d.entreprise,
            d.ice,
            d.role,
            d.source,
            d.ville,
            d.metier,
            d.tva,
            d.telephone,
            d.langue,
            d.depart,
            d.import_depuis,
            d.installe_seul,
            d.installateur_nom,
            d.installateur_tel,
            d.gerant,
            ],
          );
        });
        status = rows[0]?.r === 'already_received' ? 'already_received' : 'received';
      } catch (err) {
        const e = err as { code?: unknown; message?: unknown };
        if (e.code === 'P0001' && e.message === 'invalid_input') {
          return send(req, reply, origin, { ok: false, http: 400, code: 'invalid_input' });
        }
        throw err;
      }
      req.log.info({ status }, 'demo_request');
      if (status === 'received') {
        deps.alert?.(demoAlertText(d.entreprise, d.taille));
        deps.receivedMail?.({ to: d.email, firstName: d.prenom, company: d.entreprise, lang: d.langue });
      }
      return send(req, reply, origin, { ok: true, status });
    },
  );
}
