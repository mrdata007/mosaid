// /v1/public/site-posts: the « Actualités » blog of the public site (migration 1459).
// REVIEW STOP: public, unauthenticated (GET) and a shared-key write route (POST).
//
// - POST: written only by the n8n workflow 11 (weekly product posts, text by Gemini). Header X-Mosaid-Key compared in constant
//   time (SHA-256 of both, timingSafeEqual) with N8N_SITE_POSTS_KEY (a key of its own, NOT the lifecycle key). No key configured
//   -> 404 (the route does not exist). Missing / wrong key -> 401. Rate limit per IP (every try counted). Body JSON, 32 KB max,
//   strict schema: { title, text, feature?, source_names?, published_at? }. Any HTML is stripped (tags, script / style blocks,
//   entities decoded, tags stripped again); title <= 120 and text <= 4000 characters AFTER stripping. The slug comes from the
//   title (accents -> ascii); idempotent: the same slug with the same title and text stores nothing more (200), another text
//   gets -2, -3 ... (201). Storage: auth.site_post_upsert (1459) as app_auth.
// - GET ?limit=20 (1..100): the published posts, newest first, as JSON. No cookie read or set, Cache-Control public 5 minutes,
//   CORS for the allowed site origins only (the page's script reads it). Nothing but the post fields leaves (no id, no status).
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DbPool } from '../db.js';
import { inTransaction } from '../executor.js';

export const SITE_POSTS_ROUTE = '/v1/public/site-posts';
export const SITE_POSTS_BODY_LIMIT = 32 * 1024;
export const SITE_POST_FEATURES = ['tva', 'marches', 'stock', 'pointage', 'tresorerie', 'mobile'] as const;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Plain text from anything that may hold HTML: block ends become line breaks, tags and script / style blocks go. */
export function stripHtml(input: string): string {
  const tags = (s: string) =>
    s
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|iframe|object|embed)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<\s*br\s*\/?\s*>|<\/\s*(p|div|li|h[1-6]|ul|ol|tr)\s*>/gi, '\n')
      .replace(/<\/?[a-z!?][^>]*>/gi, '');
  const decode = (s: string) =>
    s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    });
  let t = tags(decode(tags(input)));
  // an unclosed tag at the end (« <img src=x onerror=... ») goes too
  t = t.replace(/<[a-z!?/][^>]*$/i, '');
  return t
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** URL slug of a title: French accents -> ascii, lower-case, words joined by "-", at most 70 characters. */
export function slugOf(title: string): string {
  const base = title
    .replace(/œ/gi, 'oe')
    .replace(/æ/gi, 'ae')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const cut = base.length > 70 ? base.slice(0, 70).replace(/-[^-]*$/, '') || base.slice(0, 70) : base;
  return cut.replace(/^-+|-+$/g, '') || 'actualite';
}

const cleaned = (max: number, oneLine = false) =>
  z.string().max(20_000).transform((v) => (oneLine ? stripHtml(v).replace(/\s+/g, ' ') : stripHtml(v))).pipe(z.string().min(1).max(max));
const optionalCleaned = (max: number) =>
  z
    .union([z.null(), z.string().max(20_000)])
    .optional()
    .transform((v) => (v === undefined || v === null ? '' : stripHtml(v)))
    .pipe(z.string().max(max))
    .transform((v) => (v === '' ? null : v));

export const SitePostSchema = z
  .object({
    title: cleaned(120, true),
    text: cleaned(4000),
    feature: z
      .union([z.enum(SITE_POST_FEATURES), z.literal(''), z.null()])
      .optional()
      .transform((v) => (v === undefined || v === '' ? null : v)),
    source_names: optionalCleaned(500),
    published_at: z
      .union([z.iso.datetime({ offset: true }), z.null()])
      .optional()
      .transform((v) => v ?? null),
  })
  .strict();

export interface SitePostsDeps {
  pool: DbPool;
  /** Exact origins of the public site (CORS on the GET). */
  origins: readonly string[];
  /** N8N_SITE_POSTS_KEY. null / empty = the POST answers 404. */
  writeKey: string | null;
  writeIpMaxPerHour: number;
  readIpMaxPerMin: number;
}

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

function keyMatches(given: unknown, want: string): boolean {
  const g = typeof given === 'string' ? given : '';
  // equal-length digests: the comparison time does not depend on where the strings differ
  return timingSafeEqual(digest(g), digest(want));
}

export function registerSitePostsRoutes(app: FastifyInstance, deps: SitePostsDeps): void {
  const allowed = new Set(deps.origins);
  const originOf = (req: FastifyRequest): string | null => {
    const o = req.headers.origin;
    return typeof o === 'string' && allowed.has(o) ? o : null;
  };

  app.addHook('onSend', async (req, reply) => {
    const origin = originOf(req);
    reply.header('vary', 'Origin');
    if (origin && req.method === 'GET') reply.header('access-control-allow-origin', origin);
    if (req.method !== 'GET' || reply.statusCode >= 400) reply.header('cache-control', 'no-store');
  });

  app.setErrorHandler(async (err: unknown, req, reply) => {
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 429) return reply.code(429).send({ code: 'rate_limited' });
    if (status === 413) return reply.code(413).send({ code: 'too_large' });
    if (typeof status === 'number' && status >= 400 && status < 500) return reply.code(400).send({ code: 'invalid_input' });
    req.log.error({ errCode: (err as { code?: unknown }).code ?? 'unknown' }, 'site_posts_error');
    return reply.code(500).send({ code: 'internal' });
  });

  app.post(
    SITE_POSTS_ROUTE,
    { bodyLimit: SITE_POSTS_BODY_LIMIT, config: { rateLimit: { max: deps.writeIpMaxPerHour, timeWindow: 3_600_000 } } },
    async (req, reply) => {
      if (!deps.writeKey) return reply.code(404).send({ code: 'not_found' });
      if (!keyMatches(req.headers['x-mosaid-key'], deps.writeKey)) return reply.code(401).send({ code: 'unauthorized' });

      const parsed = SitePostSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const fields = [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? '')).filter((f) => f !== ''))].sort();
        return reply.code(400).send({ code: 'invalid_input', fields });
      }
      const d = parsed.data;
      const slug = slugOf(d.title);
      try {
        const rows = await inTransaction(deps.pool, async (conn) => {
          await conn.query('SET LOCAL ROLE app_auth');
          return conn.query<{ slug: string; created: boolean }>(
            'SELECT slug, created FROM auth.site_post_upsert($1, $2, $3, $4, $5, $6::timestamptz)',
            [slug, d.title, d.text, d.feature, d.source_names, d.published_at],
          );
        });
        const r = rows[0];
        if (!r) throw new Error('no_row');
        req.log.info({ created: r.created }, 'site_post');
        return reply.code(r.created ? 201 : 200).send({ ok: true, slug: r.slug, created: r.created });
      } catch (err) {
        const e = err as { code?: unknown; message?: unknown };
        if (e.code === 'P0001' && e.message === 'invalid_input') return reply.code(400).send({ code: 'invalid_input' });
        throw err;
      }
    },
  );

  const Query = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }).strict();

  app.get(SITE_POSTS_ROUTE, { config: { rateLimit: { max: deps.readIpMaxPerMin, timeWindow: 60_000 } } }, async (req, reply) => {
    const q = Query.safeParse(req.query ?? {});
    if (!q.success) return reply.code(400).send({ code: 'invalid_input' });
    const rows = await inTransaction(deps.pool, async (conn) => {
      await conn.query('SET LOCAL ROLE app_auth');
      return conn.query<{ slug: string; title: string; body_text: string; feature: string | null; source_names: string | null; published_at: Date | string }>(
        'SELECT slug, title, body_text, feature, source_names, published_at FROM auth.site_posts_list($1)',
        [q.data.limit],
      );
    });
    return reply
      .code(200)
      .header('cache-control', 'public, max-age=300')
      .send({
        posts: rows.map((r) => ({
          slug: r.slug,
          title: r.title,
          text: r.body_text,
          feature: r.feature,
          source_names: r.source_names,
          published_at: new Date(r.published_at).toISOString(),
        })),
      });
  });
}
