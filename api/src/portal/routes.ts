// W5-7 Customer portal HTTP routes (/v1/portal/*).
//
// ISOLATION MODEL (docs/superpowers/specs/2026-12-03-w5-architecture.md §7.1):
//   * Uses its own DB pool (`portalPool`), switching every transaction to `SET LOCAL ROLE app_portal`
//     (zero table grants; EXECUTE on portal.* ONLY).
//   * Uses its own session cookie (`__Host-mo_portal` / `mo_portal`), completely disjoint from internal cookies.
//   * Uses its own CSRF / Origin guard checking `portalOrigins` and `X-Mosaid-Portal: 1`.
//   * Every response carries Cache-Control: no-store, Referrer-Policy: no-referrer, X-Robots-Tag: noindex, nofollow.
//   * Email-code sign-in ONLY (no SMS). View and download ONLY (no payment endpoints).
import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto';
import { Readable } from 'node:stream';
import { moroccoDay, z } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DbConn, DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { decryptStream, unwrapKey, type MasterKey } from '../files/crypto.js';
import { safeDownloadName } from '../files/routes.js';
import type { FileStore } from '../files/store.js';
import { cookieValue, PORTAL_HEADER, portalCookieName } from '../http.js';
import { renderPortalCode, type MailLang } from '../mail/templates.js';
import type { Mailer } from '../mail/types.js';
import {
  INVOICE_PDF_LAYOUT,
  invoiceLayoutV1,
  invoiceLayoutV2,
  postedInvoiceFileId,
  salesPdfDoc,
  type Header,
  type LegalAnswer,
} from '../pdf/routes.js';
import { readLetterhead } from '../pdf/letterhead-load.js';
import { renderPdf } from '../pdf/render.js';

export interface PortalRoutesDeps {
  /** Dedicated DB pool for portal routes (connected as erp_portal in prod, or separate pool executing SET LOCAL ROLE app_portal). */
  pool: DbPool;
  files: FileStore;
  masterKey: MasterKey | null;
  mailer: Mailer;
  /** HMAC pepper for login codes and session tokens (derived from PORTAL_PEPPER or PIN_PEPPER). */
  pepper: string;
  /** HMAC key for deterministic posted invoice PDF file IDs (same as pdf/routes.ts so PDFs share FileStore cache). */
  pdfIdKey: Buffer;
  /** Allowed browser origins for portal requests (default ['https://portail.mosaid.ma']). */
  origins: readonly string[];
  /** Public base URL used in sign-in email links (default 'https://portail.mosaid.ma'). */
  publicUrl: string;
  cookieSecure: boolean;
  ipMax: number;
  pdfMaxPerMin: number;
  /** Per-session authenticated read rate limit per minute (default max(ipMax * 2, 60)). */
  readMaxPerMin?: number;
  now: () => Date;
  /** Minimum response floor (ms) for /auth/request-code to prevent timing enumeration. Default 120ms (0 in tests). */
  minAuthResponseMs?: number;
}

const PORTAL_CODE_RE = /^[a-z0-9]{6,24}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60; // 30 days absolute

const RequestCodeBody = z.strictObject({
  portalCode: z.string().trim().toLowerCase().regex(PORTAL_CODE_RE),
  email: z.string().trim().max(254).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/),
});

const VerifyCodeBody = z.strictObject({
  portalCode: z.string().trim().toLowerCase().regex(PORTAL_CODE_RE),
  email: z.string().trim().max(254).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/),
  code: z.string().trim().regex(/^\d{6}$/),
});

const RedeemLinkBody = z.strictObject({
  portalCode: z.string().trim().toLowerCase().regex(PORTAL_CODE_RE),
  token: z.string().trim().regex(/^[A-Za-z0-9_-]{32,128}$/),
});

const InvoicesQuery = z.strictObject({
  status: z.enum(['open', 'overdue', 'paid']).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const PaymentsQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const StatementQuery = z.strictObject({
  from: z.string().regex(ISO_DATE_RE).optional(),
  to: z.string().regex(ISO_DATE_RE).optional(),
});

function hmacHex(pepper: string, payload: string): string {
  return createHmac('sha256', pepper).update(payload, 'utf8').digest('hex');
}

function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

function attachmentDisposition(clean: string): string {
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}

async function inPortalTx<T>(pool: DbPool, fn: (conn: DbConn) => Promise<T>): Promise<T> {
  const conn = await pool.connect();
  let broken = false;
  try {
    await conn.query('BEGIN');
    try {
      await conn.query(`SET LOCAL statement_timeout = '15s'`);
      await conn.query('SET LOCAL ROLE app_portal');
      const out = await fn(conn);
      await conn.query('COMMIT');
      return out;
    } catch (err) {
      try {
        await conn.query('ROLLBACK');
      } catch {
        broken = true;
      }
      throw err;
    }
  } finally {
    conn.release(broken);
  }
}

/** Per-session sliding-window rate limiter for PDF and Drive downloads (avoids rendering/IO abuse). */
class SessionRateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly maxPerMinute: number, private readonly now: () => Date) {}

  allow(sessionHash: string): boolean {
    const t = this.now().getTime();
    const cutoff = t - 60_000;
    const prev = this.hits.get(sessionHash)?.filter((x) => x > cutoff) ?? [];
    if (prev.length >= this.maxPerMinute) {
      this.hits.set(sessionHash, prev);
      return false;
    }
    prev.push(t);
    this.hits.set(sessionHash, prev);
    // Keep map bounded if many distinct sessions hit downloads over time.
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) {
        if (v.every((x) => x <= cutoff)) this.hits.delete(k);
      }
    }
    return true;
  }
}

/** Throttles noisy view_* portal_events to at most once per session (+ target) per minute. */
class ViewEventThrottle {
  private readonly last = new Map<string, number>();
  constructor(private readonly now: () => Date) {}

  shouldRecord(sessionHash: string, kind: string, targetId?: string | null): boolean {
    const t = this.now().getTime();
    const key = `${sessionHash}:${kind}:${targetId ?? ''}`;
    const prev = this.last.get(key);
    if (prev !== undefined && t - prev < 60_000) return false;
    this.last.set(key, t);
    if (this.last.size > 5000) {
      for (const [k, ts] of this.last) {
        if (t - ts >= 60_000) this.last.delete(k);
      }
    }
    return true;
  }
}

async function readStreamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export function registerPortalRoutes(app: FastifyInstance, deps: PortalRoutesDeps): void {
  const cookieName = portalCookieName(deps.cookieSecure);
  const allowedOrigins = new Set(deps.origins);
  const pdfLimiter = new SessionRateLimiter(deps.pdfMaxPerMin, deps.now);
  const readLimiter = new SessionRateLimiter(deps.readMaxPerMin ?? Math.max(deps.ipMax * 2, 60), deps.now);
  const viewThrottle = new ViewEventThrottle(deps.now);
  const minAuthMs = deps.minAuthResponseMs ?? 120;
  const perIp = (max: number) => ({ rateLimit: { max, timeWindow: 60_000 } });

  // Strict security & privacy headers on EVERY /v1/portal/* response (JSON, binary, errors).
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('cache-control', 'no-store');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-robots-tag', 'noindex, nofollow');
    reply.header('x-content-type-options', 'nosniff');
    return payload;
  });

  // Portal CSRF / Origin guard (isolated from internal WEB_ORIGINS and internal cookies).
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      return reply.code(403).send({ code: 'bad_origin' });
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      return reply.code(403).send({ code: 'bad_origin' });
    }
    const headerOk = req.headers[PORTAL_HEADER] === '1';
    const isSafe = req.method === 'GET' || req.method === 'HEAD';
    const url = req.routeOptions.url ?? req.url;
    const isBinaryDownload =
      url === '/v1/portal/logo' ||
      url === '/v1/portal/invoices/:id/pdf' ||
      url === '/v1/portal/documents/:id/download';
    if (!isSafe) {
      if (!headerOk || origin === undefined || !allowedOrigins.has(origin)) {
        return reply.code(403).send({ code: 'bad_origin' });
      }
    } else if (!isBinaryDownload && !headerOk) {
      return reply.code(403).send({ code: 'bad_origin' });
    }
  });

  const readSessionHash = (req: FastifyRequest): string | null => {
    const raw = cookieValue(req, cookieName);
    if (!raw) return null;
    return hmacHex(deps.pepper, `sess:${raw}`);
  };

  const requireSessionHash = (req: FastifyRequest): string => {
    const h = readSessionHash(req);
    if (!h) throw new ApiError(401, 'no_session');
    return h;
  };

  const setPortalCookie = (reply: FastifyReply, rawToken: string): void => {
    reply.setCookie(cookieName, rawToken, {
      httpOnly: true,
      secure: deps.cookieSecure,
      sameSite: 'strict',
      path: '/',
      maxAge: SESSION_MAX_AGE_SEC,
    });
  };

  const clearPortalCookie = (reply: FastifyReply): void => {
    reply.clearCookie(cookieName, {
      httpOnly: true,
      secure: deps.cookieSecure,
      sameSite: 'strict',
      path: '/',
    });
  };

  // ---- 1. Public company landing info (by short portal_code only) -------------------------------------
  app.get<{ Params: { portalCode: string } }>(
    '/v1/portal/public/:portalCode',
    { config: perIp(deps.ipMax * 2) },
    async (req) => {
      const code = String(req.params.portalCode ?? '').trim().toLowerCase();
      const rows = await inPortalTx(deps.pool, (conn) =>
        conn.query<{ res: { status: string; companyName: string | null; hasLogo: boolean } }>(
          'SELECT portal.company_public($1::text) AS res',
          [code],
        ),
      );
      return { data: rows[0]?.res ?? { status: 'unavailable', companyName: null, hasLogo: false } };
    },
  );

  // ---- 2. Request sign-in code (email ONLY; uniform answer & timing to prevent enumeration) -----------
  app.post('/v1/portal/auth/request-code', { config: perIp(deps.ipMax) }, async (req, reply) => {
    const started = Date.now();
    const parsed = RequestCodeBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ code: 'invalid_input' });
    const { portalCode, email } = parsed.data;
    const normalizedEmail = email.toLowerCase();

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const linkToken = randomToken();
    const codeHash = hmacHex(deps.pepper, `code:${portalCode}:${normalizedEmail}:${code}`);
    const linkHash = hmacHex(deps.pepper, `link:${portalCode}:${linkToken}`);

    const rows = await inPortalTx(deps.pool, (conn) =>
      conn.query<{
        res: {
          send: boolean;
          unavailable?: boolean;
          email?: string;
          name?: string;
          language?: MailLang;
          companyName?: string;
          portalCode?: string;
        };
      }>('SELECT portal.request_code($1::text, $2::text, $3::text, $4::text) AS res', [
        portalCode,
        normalizedEmail,
        codeHash,
        linkHash,
      ]),
    );
    const res = rows[0]?.res;
    if (res?.unavailable) {
      await sleepMs(minAuthMs - (Date.now() - started));
      return reply.code(503).send({ code: 'portal_unavailable' });
    }

    if (res?.send && res.email && res.companyName && res.portalCode) {
      const linkUrl = `${deps.publicUrl}/${encodeURIComponent(res.portalCode)}/connexion?token=${encodeURIComponent(linkToken)}`;
      const rendered = renderPortalCode({
        company: res.companyName,
        contactName: res.name ?? '',
        code,
        linkUrl,
        lang: res.language === 'ar' ? 'ar' : 'fr',
      });
      if (deps.mailer.live) {
        // Dispatch asynchronously so response timing stays at the constant floor regardless of
        // whether the email matched an active contact or SMTP latency varies (no enumeration).
        void deps.mailer
          .send({
            to: res.email,
            subject: rendered.subject,
            text: rendered.text,
            fromName: res.companyName,
          })
          .catch(() => {
            // Do not disclose delivery internals or allow email enumeration via mail errors.
            req.log.warn({ portalCode }, 'portal_code_mail_failed');
          });
      }
    }

    await sleepMs(minAuthMs - (Date.now() - started));
    return { ok: true };
  });

  // ---- 3. Verify 6-digit code -------------------------------------------------------------------------
  app.post('/v1/portal/auth/verify-code', { config: perIp(deps.ipMax) }, async (req, reply) => {
    const parsed = VerifyCodeBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ code: 'invalid_input' });
    const { portalCode, email, code } = parsed.data;
    const normalizedEmail = email.toLowerCase();

    const codeHash = hmacHex(deps.pepper, `code:${portalCode}:${normalizedEmail}:${code}`);
    const sessionToken = randomToken();
    const sessionHash = hmacHex(deps.pepper, `sess:${sessionToken}`);

    const rows = await inPortalTx(deps.pool, (conn) =>
      conn.query<{
        res: { ok: boolean; unavailable?: boolean; language?: MailLang; companyName?: string; customerName?: string };
      }>('SELECT portal.verify_code($1::text, $2::text, $3::text, $4::text) AS res', [
        portalCode,
        normalizedEmail,
        codeHash,
        sessionHash,
      ]),
    );
    const res = rows[0]?.res;
    if (res?.unavailable) return reply.code(503).send({ code: 'portal_unavailable' });
    if (!res?.ok) return reply.code(401).send({ code: 'invalid_code' });

    setPortalCookie(reply, sessionToken);
    return {
      ok: true,
      language: res.language ?? 'fr',
      companyName: res.companyName ?? '',
      customerName: res.customerName ?? '',
    };
  });

  // ---- 4. Redeem one-time link (POST ONLY — "Continuer" button so mail scanners never burn links) -----
  app.post('/v1/portal/auth/redeem-link', { config: perIp(deps.ipMax) }, async (req, reply) => {
    const parsed = RedeemLinkBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ code: 'invalid_input' });
    const { portalCode, token } = parsed.data;

    const linkHash = hmacHex(deps.pepper, `link:${portalCode}:${token}`);
    const sessionToken = randomToken();
    const sessionHash = hmacHex(deps.pepper, `sess:${sessionToken}`);

    const rows = await inPortalTx(deps.pool, (conn) =>
      conn.query<{
        res: { ok: boolean; unavailable?: boolean; language?: MailLang; companyName?: string; customerName?: string };
      }>('SELECT portal.redeem_link($1::text, $2::text, $3::text) AS res', [portalCode, linkHash, sessionHash]),
    );
    const res = rows[0]?.res;
    if (res?.unavailable) return reply.code(503).send({ code: 'portal_unavailable' });
    if (!res?.ok) return reply.code(401).send({ code: 'invalid_code' });

    setPortalCookie(reply, sessionToken);
    return {
      ok: true,
      language: res.language ?? 'fr',
      companyName: res.companyName ?? '',
      customerName: res.customerName ?? '',
    };
  });

  // ---- 5. Logout --------------------------------------------------------------------------------------
  app.post('/v1/portal/auth/logout', { config: perIp(deps.ipMax * 2) }, async (req, reply) => {
    const h = readSessionHash(req);
    if (h) {
      await inPortalTx(deps.pool, (conn) => conn.query('SELECT portal.logout($1::text)', [h]));
    }
    clearPortalCookie(reply);
    return { ok: true };
  });

  // ---- 6. Authenticated portal reads ------------------------------------------------------------------
  app.get('/v1/portal/me', { config: perIp(deps.ipMax * 2) }, async (req, reply) => {
    const h = requireSessionHash(req);
    if (!readLimiter.allow(h)) return reply.code(429).send({ code: 'rate_limited' });
    const rows = await inPortalTx(deps.pool, (conn) =>
      conn.query<{ res: unknown }>('SELECT portal.me($1::text) AS res', [h]),
    );
    return { data: rows[0]?.res ?? null };
  });

  app.get('/v1/portal/logo', { config: perIp(deps.ipMax * 2) }, async (req, reply) => {
    const h = requireSessionHash(req);
    if (!readLimiter.allow(h)) return reply.code(429).send({ code: 'rate_limited' });
    const rows = await inPortalTx(deps.pool, (conn) =>
      conn.query<{ res: { companyId: string; fileId: string; mime: string } | null }>(
        'SELECT portal.company_logo($1::text) AS res',
        [h],
      ),
    );
    const logo = rows[0]?.res;
    if (!logo) return reply.code(404).send({ code: 'not_found' });
    const stream = await deps.files.get(logo.companyId, logo.fileId);
    if (!stream) return reply.code(404).send({ code: 'not_found' });
    reply
      .header('content-type', logo.mime)
      .header('content-security-policy', "sandbox; default-src 'none'")
      .header('cross-origin-resource-policy', 'same-origin');
    return reply.send(stream);
  });

  app.get('/v1/portal/invoices', { config: perIp(deps.ipMax * 2) }, async (req, reply) => {
    const h = requireSessionHash(req);
    if (!readLimiter.allow(h)) return reply.code(429).send({ code: 'rate_limited' });
    const q = InvoicesQuery.safeParse(req.query ?? {});
    if (!q.success) return reply.code(400).send({ code: 'invalid_input' });
    const recordView = viewThrottle.shouldRecord(h, 'view_invoices');
    const data = await inPortalTx(deps.pool, async (conn) => {
      const rows = await conn.query<{ res: unknown }>(
        'SELECT portal.invoices_list($1::text, $2::text, $3::int, $4::int) AS res',
        [h, q.data.status ?? null, q.data.limit ?? 50, q.data.offset ?? 0],
      );
      if (recordView) {
        await conn.query("SELECT portal.record_event($1::text, 'view_invoices', NULL, NULL)", [h]);
      }
      return rows[0]?.res;
    });
    return { data };
  });

  app.get<{ Params: { id: string } }>('/v1/portal/invoices/:id', { config: perIp(deps.ipMax * 2) }, async (req, reply) => {
    const h = requireSessionHash(req);
    if (!readLimiter.allow(h)) return reply.code(429).send({ code: 'rate_limited' });
    if (!UUID_RE.test(req.params.id)) return reply.code(400).send({ code: 'invalid_input' });
    const recordView = viewThrottle.shouldRecord(h, 'view_invoice', req.params.id);
    const data = await inPortalTx(deps.pool, async (conn) => {
      const rows = await conn.query<{ res: unknown }>(
        'SELECT portal.invoice_get($1::text, $2::uuid) AS res',
        [h, req.params.id],
      );
      if (recordView) {
        await conn.query("SELECT portal.record_event($1::text, 'view_invoice', 'invoice', $2::uuid)", [h, req.params.id]);
      }
      return rows[0]?.res;
    });
    return { data };
  });

  // Cached PDF download with per-session rate limit (serves legacy v1/v2 stored PDFs when present,
  // otherwise renders once into FileStore and serves cached bytes thereafter).
  app.get<{ Params: { id: string } }>(
    '/v1/portal/invoices/:id/pdf',
    { config: perIp(deps.ipMax * 2) },
    async (req, reply) => {
      const h = requireSessionHash(req);
      if (!UUID_RE.test(req.params.id)) return reply.code(400).send({ code: 'invalid_input' });
      if (!pdfLimiter.allow(h)) return reply.code(429).send({ code: 'rate_limited' });

      const src = await inPortalTx(deps.pool, async (conn) => {
        const rows = await conn.query<{ res: { companyId: string; invoice: Header; legal: LegalAnswer } }>(
          'SELECT portal.invoice_pdf_source($1::text, $2::uuid) AS res',
          [h, req.params.id],
        );
        await conn.query("SELECT portal.record_event($1::text, 'download_invoice_pdf', 'invoice', $2::uuid)", [
          h,
          req.params.id,
        ]);
        const res = rows[0]?.res;
        const paper = await conn.query<{ v: { companyId: string; fileId: string } | null }>('SELECT portal.company_letterhead($1::text) AS v', [h]);
        return res ? { ...res, paper: paper[0]?.v ?? null } : res;
      });
      if (!src) return reply.code(404).send({ code: 'not_found' });
      if (src.invoice.kind === 'opening') {
        return reply.code(409).send({ code: 'opening_not_issued' });
      }

      const filename = safeDownloadName(src.invoice.displayNumber || 'facture', 'application/pdf');
      reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', attachmentDisposition(filename))
        .header('content-security-policy', "sandbox; default-src 'none'")
        .header('cross-origin-resource-policy', 'same-origin');

      const { doc, posted } = salesPdfDoc('invoice', src.invoice, src.legal, deps.now());
      const letterhead = await readLetterhead(deps.files, src.paper);
      if (posted && !letterhead) {
        // Match pdf/routes.ts:364-376: if a posted invoice was already issued with layout v1 or v2
        // and its stored bytes match the exact legacy rendering hash, serve that stored PDF byte-identically.
        for (const [ver, toLegacy] of [
          ['v1', invoiceLayoutV1],
          ['v2', invoiceLayoutV2],
        ] as const) {
          const legacyId = postedInvoiceFileId(req.params.id, deps.pdfIdKey, ver);
          const storedStream = await deps.files.get(src.companyId, legacyId);
          if (storedStream) {
            const storedBytes = await readStreamToBuffer(storedStream);
            const expectedLegacy = await renderPdf(toLegacy(doc));
            const storedSha = createHash('sha256').update(storedBytes).digest('hex');
            const expectedSha = createHash('sha256').update(expectedLegacy).digest('hex');
            if (storedSha === expectedSha) return reply.send(storedBytes);
          }
        }
      }

      const fileId = postedInvoiceFileId(req.params.id, deps.pdfIdKey, INVOICE_PDF_LAYOUT, letterhead?.id);
      const cached = await deps.files.get(src.companyId, fileId);
      if (cached) return reply.send(cached);

      const bytes = await renderPdf({ ...doc, letterhead });
      await deps.files.put(src.companyId, fileId, bytes);
      return reply.send(bytes);
    },
  );

  app.get('/v1/portal/statement', { config: perIp(deps.ipMax * 2) }, async (req, reply) => {
    const h = requireSessionHash(req);
    if (!readLimiter.allow(h)) return reply.code(429).send({ code: 'rate_limited' });
    const q = StatementQuery.safeParse(req.query ?? {});
    if (!q.success) return reply.code(400).send({ code: 'invalid_input' });
    const today = moroccoDay(deps.now());
    const to = q.data.to ?? today;
    const from = q.data.from ?? `${to.slice(0, 4)}-01-01`;
    const recordView = viewThrottle.shouldRecord(h, 'view_statement');

    const data = await inPortalTx(deps.pool, async (conn) => {
      const rows = await conn.query<{ res: unknown }>(
        'SELECT portal.statement($1::text, $2::date, $3::date) AS res',
        [h, from, to],
      );
      if (recordView) {
        await conn.query("SELECT portal.record_event($1::text, 'view_statement', 'statement', NULL)", [h]);
      }
      return rows[0]?.res;
    });
    return { data };
  });

  app.get('/v1/portal/payments', { config: perIp(deps.ipMax * 2) }, async (req, reply) => {
    const h = requireSessionHash(req);
    if (!readLimiter.allow(h)) return reply.code(429).send({ code: 'rate_limited' });
    const q = PaymentsQuery.safeParse(req.query ?? {});
    if (!q.success) return reply.code(400).send({ code: 'invalid_input' });
    const rows = await inPortalTx(deps.pool, (conn) =>
      conn.query<{ res: unknown }>('SELECT portal.payments_list($1::text, $2::int, $3::int) AS res', [
        h,
        q.data.limit ?? 50,
        q.data.offset ?? 0,
      ]),
    );
    return { data: rows[0]?.res };
  });

  app.get('/v1/portal/documents', { config: perIp(deps.ipMax * 2) }, async (req, reply) => {
    const h = requireSessionHash(req);
    if (!readLimiter.allow(h)) return reply.code(429).send({ code: 'rate_limited' });
    const recordView = viewThrottle.shouldRecord(h, 'view_documents');
    const data = await inPortalTx(deps.pool, async (conn) => {
      const rows = await conn.query<{ res: unknown }>('SELECT portal.documents_list($1::text) AS res', [h]);
      if (recordView) {
        await conn.query("SELECT portal.record_event($1::text, 'view_documents', NULL, NULL)", [h]);
      }
      return rows[0]?.res;
    });
    return { data };
  });

  app.get<{ Params: { id: string } }>(
    '/v1/portal/documents/:id/download',
    { config: perIp(deps.ipMax * 2) },
    async (req, reply) => {
    const h = requireSessionHash(req);
    if (!UUID_RE.test(req.params.id)) return reply.code(400).send({ code: 'invalid_input' });
    if (!pdfLimiter.allow(h)) return reply.code(429).send({ code: 'rate_limited' });

    const opened = await inPortalTx(deps.pool, async (conn) => {
      const rows = await conn.query<{
        res: {
          companyId: string;
          documentId: string;
          fileId: string;
          keyId: string | null;
          wrappedKey: string | null;
          enc: string;
          mime: string;
          bytes: number;
          name: string;
        };
      }>('SELECT portal.file_open($1::text, $2::uuid) AS res', [h, req.params.id]);
      await conn.query("SELECT portal.record_event($1::text, 'download_document', 'document', $2::uuid)", [
        h,
        req.params.id,
      ]);
      return rows[0]?.res;
    });
    if (!opened) return reply.code(404).send({ code: 'not_found' });

    const raw = await deps.files.get(opened.companyId, opened.fileId);
    if (!raw) return reply.code(404).send({ code: 'not_found' });

    const filename = safeDownloadName(opened.name, opened.mime);
    reply
      .header('content-type', opened.mime)
      .header('content-disposition', attachmentDisposition(filename))
      .header('content-security-policy', "sandbox; default-src 'none'")
      .header('cross-origin-resource-policy', 'same-origin');

    if (opened.enc === 'aesgcm-v1') {
      if (!deps.masterKey || !opened.keyId || !opened.wrappedKey) {
        raw.destroy();
        throw new ApiError(500, 'internal');
      }
      const key = unwrapKey(deps.masterKey, opened.companyId, opened.keyId, opened.wrappedKey);
      const chunks = decryptStream(raw, key, opened.fileId);
      const it = chunks[Symbol.asyncIterator]();
      const first = await it.next();
      const out = Readable.from(
        (async function* () {
          if (!first.done) yield first.value;
          for (;;) {
            const n = await it.next();
            if (n.done) return;
            yield n.value;
          }
        })(),
      );
      return reply.send(out);
    }

      return reply.send(raw);
    },
  );
}
