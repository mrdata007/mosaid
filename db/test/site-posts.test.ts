// 1459: the « Actualités » blog of the public site (public.site_posts + auth.site_post_upsert / auth.site_posts_list).
// The API side (key, HTML stripping, slugs, cache) is in api/test/site-posts.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';

let t: TestDb;
let A: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
});

afterAll(async () => {
  await t.db.close();
});

const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });

type Up = { slug: string; created: boolean };
const upsert = (slug: string, title: string, body: string, feature: string | null = null, sources: string | null = null, at: string | null = null) =>
  asAuth((q) =>
    q<Up>('SELECT * FROM auth.site_post_upsert($1, $2, $3, $4, $5, $6::timestamptz)', [slug, title, body, feature, sources, at]),
  ).then((r) => r[0]!);
const list = (limit = 20) => asAuth((q) => q<{ slug: string }>('SELECT slug FROM auth.site_posts_list($1)', [limit])).then((r) => r.map((x) => x.slug));

describe('public.site_posts: who can touch it', () => {
  it('row security is enabled and forced', async () => {
    const r = await t.asAdmin((q) => q<{ a: boolean; f: boolean }>(`SELECT relrowsecurity AS a, relforcerowsecurity AS f FROM pg_class WHERE oid = 'public.site_posts'::regclass`));
    expect(r[0]).toEqual({ a: true, f: true });
  });

  it('a signed-in tenant (app_user) can neither read nor write the table', async () => {
    await upsert('premier', 'Premier', 'Texte');
    await expect(t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q('SELECT * FROM public.site_posts'))).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q(`INSERT INTO public.site_posts (slug, title, body_text) VALUES ('x', 'x', 'x')`)),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q(`UPDATE public.site_posts SET status = 'hidden'`))).rejects.toThrow(/permission denied/);
  });

  it('the public role (app_auth) cannot read the table directly, only through the two functions', async () => {
    await expect(asAuth((q) => q('SELECT * FROM public.site_posts'))).rejects.toThrow(/permission denied/);
    expect(await list()).toContain('premier');
  });

  it('app_user cannot call the functions', async () => {
    await expect(t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q('SELECT * FROM auth.site_posts_list(5)'))).rejects.toThrow(/permission denied/);
  });
});

describe('auth.site_post_upsert', () => {
  it('stores a post and answers its slug (created = true)', async () => {
    expect(await upsert('semaine-1', ' Semaine 1 ', ' • TVA\n• Stock ', 'tva', 'DGI', '2026-12-01T08:00:00Z')).toEqual({ slug: 'semaine-1', created: true });
    const row = await t.asAdmin((q) => q<Record<string, unknown>>(`SELECT title, body_text, feature, source_names, status FROM public.site_posts WHERE slug = 'semaine-1'`));
    expect(row[0]).toEqual({ title: 'Semaine 1', body_text: '• TVA\n• Stock', feature: 'tva', source_names: 'DGI', status: 'published' });
  });

  it('is idempotent: the same slug, title and text stores nothing more', async () => {
    const before = (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM public.site_posts')))[0]!.n;
    expect(await upsert('semaine-1', 'Semaine 1', '• TVA\n• Stock', 'tva')).toEqual({ slug: 'semaine-1', created: false });
    expect((await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM public.site_posts')))[0]!.n).toBe(before);
  });

  it('the same slug with other content gets -2, then -3', async () => {
    expect(await upsert('semaine-1', 'Semaine 1 bis', 'Autre texte')).toEqual({ slug: 'semaine-1-2', created: true });
    expect(await upsert('semaine-1', 'Semaine 1 ter', 'Encore un autre')).toEqual({ slug: 'semaine-1-3', created: true });
    expect(await upsert('semaine-1', 'Semaine 1 bis', 'Autre texte')).toEqual({ slug: 'semaine-1-2', created: false });
  });

  it('refuses bad values (invalid_input) and stores nothing', async () => {
    const bad: [string, string, string, string | null, string | null][] = [
      ['Bad Slug', 't', 'b', null, null],
      ['', 't', 'b', null, null],
      ['ok-1', '', 'b', null, null],
      ['ok-2', 'x'.repeat(121), 'b', null, null],
      ['ok-3', 't', '', null, null],
      ['ok-4', 't', 'x'.repeat(4001), null, null],
      ['ok-5', 't', 'b', 'inconnu', null],
      ['ok-6', 't', 'b', null, 'x'.repeat(501)],
      ['x'.repeat(71), 't', 'b', null, null],
    ];
    for (const [s, ti, b, f, so] of bad) await expect(upsert(s, ti, b, f, so)).rejects.toThrow(/invalid_input/);
    expect((await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM public.site_posts WHERE slug LIKE 'ok-%'`)))[0]!.n).toBe(0);
  });

  it('accepts the limits (title 120, text 4000) and every feature', async () => {
    expect((await upsert('limite', 'x'.repeat(120), 'y'.repeat(4000))).created).toBe(true);
    for (const f of ['tva', 'marches', 'stock', 'pointage', 'tresorerie', 'mobile']) expect((await upsert(`f-${f}`, f, f, f)).created).toBe(true);
  });
});

describe('auth.site_posts_list', () => {
  it('returns published posts only, newest first, not future-dated, with the limit', async () => {
    await upsert('liste-ancien', 'Ancien', 'a', null, null, '2020-01-01T00:00:00Z');
    await upsert('liste-recent', 'Récent', 'b', null, null, '2026-01-01T00:00:00Z');
    await upsert('liste-futur', 'Futur', 'c', null, null, '2999-01-01T00:00:00Z');
    await upsert('liste-cache', 'Caché', 'd', null, null, '2026-06-01T00:00:00Z');
    await t.asAdmin((q) => q(`UPDATE public.site_posts SET status = 'hidden' WHERE slug = 'liste-cache'`));
    const all = await list(100);
    expect(all).not.toContain('liste-cache');
    expect(all).not.toContain('liste-futur');
    expect(all.indexOf('liste-recent')).toBeLessThan(all.indexOf('liste-ancien'));
    expect(await list(2)).toHaveLength(2);
    expect((await list(0)).length).toBe(1);
  });

  it('the answer holds no id and no status', async () => {
    const r = await asAuth((q) => q<Record<string, unknown>>('SELECT * FROM auth.site_posts_list(1)'));
    expect(Object.keys(r[0]!).sort()).toEqual(['body_text', 'feature', 'published_at', 'slug', 'source_names', 'title']);
  });
});
