// /v1/public/site-posts (1459): the « Actualités » blog. REVIEW STOP: public GET, shared-key POST.
// Database rules (RLS, idempotence, list) are also tested in db/test/site-posts.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { singleConnectionPool } from '../src/db.js';
import { SITE_POSTS_ROUTE, slugOf, stripHtml } from '../src/public/site-posts.js';
import { buildServer } from '../src/server.js';
import { testConfig } from './helpers.js';

const KEY = 'k'.repeat(40);
const SITE = 'https://mosaid.ma';
let t: TestDb;
let app: FastifyInstance;
let off: FastifyInstance;

beforeAll(async () => {
  t = await createTestDb();
  const pool = singleConnectionPool(t.db);
  app = buildServer({ db: pool, config: testConfig({ siteWriteKey: KEY, publicSiteOrigins: [SITE] }) });
  off = buildServer({ db: pool, config: testConfig({ publicSiteOrigins: [SITE] }) });
  await app.ready();
  await off.ready();
});

afterAll(async () => {
  await app.close();
  await off.close();
  await t.db.close();
});

const post = (payload: unknown, headers: Record<string, string> = { 'x-mosaid-key': KEY }, server = app) =>
  server.inject({ method: 'POST', url: SITE_POSTS_ROUTE, headers: { 'content-type': 'application/json', ...headers }, payload: JSON.stringify(payload) });
const get = (query = '', headers: Record<string, string> = {}) => app.inject({ method: 'GET', url: `${SITE_POSTS_ROUTE}${query}`, headers });
const stored = (slug: string) =>
  t.asAdmin((q) => q<{ title: string; body_text: string; feature: string | null; source_names: string | null }>('SELECT title, body_text, feature, source_names FROM public.site_posts WHERE slug = $1', [slug]));

describe('slugOf / stripHtml', () => {
  it('slug: French accents to ascii, words joined, at most 70 characters, never empty', () => {
    expect(slugOf('Nouveauté : la TVA à 20 % déclarée en un clic !')).toBe('nouveaute-la-tva-a-20-declaree-en-un-clic');
    expect(slugOf('Cœur de métier — l’œuvre')).toBe('coeur-de-metier-l-oeuvre');
    expect(slugOf('!!!')).toBe('actualite');
    expect(slugOf('mot '.repeat(40)).length).toBeLessThanOrEqual(70);
    expect(slugOf('mot '.repeat(40)).endsWith('-')).toBe(false);
  });
  it('strip: tags, script and style blocks, entities, line breaks kept', () => {
    expect(stripHtml('<p>Bonjour <b>Salma</b></p><p>Suite</p>')).toBe('Bonjour Salma\nSuite');
    expect(stripHtml('a<script>alert(1)</script>b<style>x{}</style>c')).toBe('a b c');
    expect(stripHtml('&lt;script&gt;alert(1)&lt;/script&gt; ok')).not.toMatch(/[<>]/);
    expect(stripHtml('• un<br>• deux<br/>• trois')).toBe('• un\n• deux\n• trois');
    expect(stripHtml('x <img src=x onerror=alert(1)')).toBe('x');
  });
});

describe('POST /v1/public/site-posts: the key', () => {
  it('no key configured -> 404, nothing stored', async () => {
    const r = await post({ title: 'Sans clé', text: 'Texte' }, { 'x-mosaid-key': KEY }, off);
    expect(r.statusCode).toBe(404);
    expect((await stored('sans-cle')).length).toBe(0);
  });
  it('missing or wrong key (also a key of another length) -> 401, nothing stored', async () => {
    for (const h of [{} as Record<string, string>, { 'x-mosaid-key': 'wrong' }, { 'x-mosaid-key': `${KEY}x` }, { 'x-mosaid-key': KEY.slice(1) }]) {
      const r = await post({ title: 'Refusé', text: 'Texte' }, h);
      expect(r.statusCode).toBe(401);
      expect(r.json()).toEqual({ code: 'unauthorized' });
    }
    expect((await stored('refuse')).length).toBe(0);
  });
  it('the right key -> 201 with the slug', async () => {
    const r = await post({ title: 'Nouveauté TVA', text: '• Déclaration\n• Export', feature: 'tva', source_names: 'DGI', published_at: '2026-12-01T08:00:00Z' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ ok: true, slug: 'nouveaute-tva', created: true });
    expect((await stored('nouveaute-tva'))[0]).toEqual({ title: 'Nouveauté TVA', body_text: '• Déclaration\n• Export', feature: 'tva', source_names: 'DGI' });
  });
});

describe('POST /v1/public/site-posts: content', () => {
  it('HTML is stripped from title, text and sources', async () => {
    const r = await post({ title: '<b>Stock</b> <script>alert(1)</script>malin', text: '<p>Un</p><p>Deux <a href="http://x">lien</a></p><img src=x onerror=alert(1)>', source_names: '<i>BAM</i>' });
    expect(r.statusCode).toBe(201);
    const row = (await stored(r.json().slug))[0]!;
    expect(row.title).toBe('Stock malin');
    expect(row.body_text).toBe('Un\nDeux lien');
    expect(row.source_names).toBe('BAM');
    expect(JSON.stringify(row)).not.toMatch(/[<>]/);
  });

  it('same title and text again -> 200, nothing more stored; same title with another text -> -2, -3', async () => {
    const a = await post({ title: 'Doublon', text: 'Premier' });
    expect(a.json()).toEqual({ ok: true, slug: 'doublon', created: true });
    const again = await post({ title: 'Doublon', text: 'Premier' });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ ok: true, slug: 'doublon', created: false });
    expect((await post({ title: 'Doublon', text: 'Deuxième' })).json().slug).toBe('doublon-2');
    expect((await post({ title: 'Doublon', text: 'Troisième' })).json().slug).toBe('doublon-3');
    expect((await post({ title: 'Doublon', text: 'Deuxième' })).json().slug).toBe('doublon-2');
  });

  it('length limits are checked after stripping: 120 / 4000 pass, one more -> 400 with the field name', async () => {
    expect((await post({ title: 'T'.repeat(120), text: 'x'.repeat(4000) })).statusCode).toBe(201);
    const longTitle = await post({ title: 'T'.repeat(121), text: 'x' });
    expect(longTitle.statusCode).toBe(400);
    expect(longTitle.json()).toEqual({ code: 'invalid_input', fields: ['title'] });
    expect((await post({ title: 'ok', text: 'x'.repeat(4001) })).json()).toEqual({ code: 'invalid_input', fields: ['text'] });
    // tags do not count: 4000 letters inside a long tag-free text plus markup still fits
    expect((await post({ title: 'Balises', text: `<p>${'y'.repeat(4000)}</p>` })).statusCode).toBe(201);
  });

  it('bad bodies -> 400 invalid_input: empty, unknown field, bad feature, bad date, text of tags only', async () => {
    for (const body of [{}, { title: 'a' }, { title: '', text: 'x' }, { title: 'a', text: 'x', extra: 1 }, { title: 'a', text: 'x', feature: 'ventes' }, { title: 'a', text: 'x', published_at: 'hier' }, { title: '<b></b>', text: 'x' }, { title: 'a', text: '<br>' }]) {
      const r = await post(body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
      expect(r.json().code).toBe('invalid_input');
    }
  });

  it('a body over 32 KB -> 413', async () => {
    const r = await post({ title: 'a', text: 'x'.repeat(40_000) });
    expect(r.statusCode).toBe(413);
  });

  it('is rate limited per IP', async () => {
    const limited = buildServer({ db: singleConnectionPool(t.db), config: testConfig({ siteWriteKey: KEY }) });
    await limited.ready();
    // the production limit is 60 an hour: the same server code with its own counter
    const codes: number[] = [];
    for (let i = 0; i < 62; i++) codes.push((await post({ title: 'Limite', text: 'Même texte' }, { 'x-mosaid-key': 'wrong' }, limited)).statusCode);
    await limited.close();
    expect(codes.slice(0, 60).every((c) => c === 401)).toBe(true);
    expect(codes[60]).toBe(429);
  });
});

describe('GET /v1/public/site-posts', () => {
  it('is public (no key, no cookie), cached 5 minutes, sets no cookie, CORS for the site only', async () => {
    const r = await get('', { origin: SITE });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('public, max-age=300');
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(r.headers['access-control-allow-origin']).toBe(SITE);
    expect(r.headers.vary).toMatch(/Origin/i);
    expect((await get('', { origin: 'https://evil.example' })).headers['access-control-allow-origin']).toBeUndefined();
    expect((await get()).statusCode).toBe(200);
  });

  it('lists published posts only, newest first, with the public fields only', async () => {
    await post({ title: 'Ancien article', text: 'a', published_at: '2020-01-01T00:00:00Z' });
    await post({ title: 'Futur article', text: 'b', published_at: '2999-01-01T00:00:00Z' });
    await post({ title: 'Caché article', text: 'c' });
    await t.asAdmin((q) => q(`UPDATE public.site_posts SET status = 'hidden' WHERE slug = 'cache-article'`));
    const posts = (await get()).json().posts as { slug: string; published_at: string }[];
    const slugs = posts.map((p) => p.slug);
    expect(slugs).toContain('ancien-article');
    expect(slugs).not.toContain('futur-article');
    expect(slugs).not.toContain('cache-article');
    const nouv = posts.find((p) => p.slug === 'nouveaute-tva')!;
    expect(nouv).toEqual({ slug: 'nouveaute-tva', title: 'Nouveauté TVA', text: '• Déclaration\n• Export', feature: 'tva', source_names: 'DGI', published_at: '2026-12-01T08:00:00.000Z' });
    expect(slugs.indexOf('nouveaute-tva')).toBeLessThan(slugs.indexOf('ancien-article'));
  });

  it('limit: 1..100, default 20; bad values -> 400', async () => {
    expect((await get('?limit=1')).json().posts).toHaveLength(1);
    expect((await get()).json().posts.length).toBeLessThanOrEqual(20);
    for (const q of ['?limit=0', '?limit=101', '?limit=abc', '?autre=1']) expect((await get(q)).statusCode, q).toBe(400);
  });

  it('an empty blog answers { posts: [] }', async () => {
    await t.asAdmin((q) => q('DELETE FROM public.site_posts'));
    const r = await get();
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ posts: [] });
  });
});
