// 1370: the owner's industry ("Votre mÃ©tier"): RLS, permission, audit, the Premiers pas step, the demo-request prefill,
// the staff read, and the guarantee that the owner's choice never touches sectors, packs or the plan.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const as = (co: SeededCompany, role: keyof SeededCompany['userIds']) => ({ userId: co.userIds[role], companyId: co.companyId });
const get = (co: SeededCompany, role: keyof SeededCompany['userIds'] = 'owner') =>
  t.asUser(as(co, role), (q) => q<{ v: Record<string, unknown> }>('SELECT app.company_industry_get() AS v')).then((r) => r[0]!.v);
const set = (co: SeededCompany, role: keyof SeededCompany['userIds'], input: object) =>
  t.asUser(as(co, role), (q) => q<{ v: boolean }>('SELECT app.company_set_industry($1::jsonb) AS v', [JSON.stringify(input)])).then((r) => r[0]!.v);
const status = (co: SeededCompany, role: keyof SeededCompany['userIds'] = 'owner') =>
  t.asUser(as(co, role), (q) => q<{ s: { steps: { key: string; state: string }[]; done: number; total: number } }>('SELECT app.onboarding_status() AS s')).then((r) => r[0]!.s);
const later = (co: SeededCompany, role: keyof SeededCompany['userIds'], step: string, on: boolean) =>
  t.asUser(as(co, role), (q) => q('SELECT app.onboarding_set_later($1, $2)', [step, on]));
const rows = (co: SeededCompany) =>
  t.asAdmin((q) => q<{ industry: string; is_primary: boolean; detail: string | null }>(
    'SELECT industry, is_primary, detail FROM public.company_industries WHERE company_id = $1 ORDER BY industry', [co.companyId]));
const fails = (p: Promise<unknown>, message: string) => expect(p).rejects.toThrow(message);
// Zero-width, bidi and BOM controls: refused in the free text (it may reach an AI prompt or a printed quote).
const INVISIBLE = [0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff]
  .map((c) => String.fromCodePoint(c));

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'MÃ©tier A');
  B = await seedCompany(t, 'MÃ©tier B');
}, 120_000);
afterAll(async () => {
  await t?.db.close();
});

describe('company industry (1370)', () => {
  it('starts empty, then stores several industries with one primary and the free text on autre only', async () => {
    expect(await get(A)).toEqual({ industries: [], primary: null, detail: null, suggested: null });
    await expect(set(A, 'owner', { industries: ['menuiserie', 'peinture', 'autre'], primary: 'peinture', detail: '  Marbrerie  ' })).resolves.toBe(true);
    expect(await get(A)).toEqual({ industries: ['peinture', 'autre', 'menuiserie'], primary: 'peinture', detail: 'Marbrerie', suggested: null });
    expect(await rows(A)).toEqual([
      { industry: 'autre', is_primary: false, detail: 'Marbrerie' },
      { industry: 'menuiserie', is_primary: false, detail: null },
      { industry: 'peinture', is_primary: true, detail: null },
    ]);
  });

  it('replaces the whole choice, moves the primary, drops the free text with autre, and clears on []', async () => {
    await set(A, 'owner', { industries: ['menuiserie', 'peinture'], primary: 'menuiserie' });
    expect(await rows(A)).toEqual([
      { industry: 'menuiserie', is_primary: true, detail: null },
      { industry: 'peinture', is_primary: false, detail: null },
    ]);
    await set(A, 'owner', { industries: ['btp_gros_oeuvre'] });
    expect(await get(A)).toMatchObject({ industries: ['btp_gros_oeuvre'], primary: 'btp_gros_oeuvre', detail: null });
    await set(A, 'owner', { industries: [] });
    expect(await rows(A)).toEqual([]);
  });

  it('refuses bad payloads and changes nothing', async () => {
    await set(A, 'owner', { industries: ['services'] });
    for (const input of [
      {}, { industries: 'services' }, { industries: ['forge'] }, { industries: [1] }, { industries: ['services', 'services'], primary: 'services' },
      { industries: ['services', 'peinture'] }, { industries: ['services'], primary: 'peinture' }, { industries: [], primary: 'services' },
      { industries: ['services'], detail: 'x' }, { industries: ['autre'], detail: 'x'.repeat(81) }, { industries: ['autre'], detail: 'a\nb' },
      ...INVISIBLE.map((ch) => ({ industries: ['autre'], detail: `Marb${ch}rerie` })),
      ...INVISIBLE.map((ch) => ({ industries: ['autre'], detail: `${ch}Marbrerie` })),
      { industries: ['services'], companyId: B.companyId }, { industries: ['services'], sector: 'btp' }, { industries: ['services'], primary: 5 },
    ]) {
      await fails(set(A, 'owner', input), 'invalid_event');
    }
    expect(await rows(A)).toEqual([{ industry: 'services', is_primary: true, detail: null }]);
  });

  it('also refuses invisible controls at the table itself, and still stores Arabic and accented text', async () => {
    await set(A, 'owner', { industries: ['autre'], detail: 'نجارة ألمنيوم' });
    expect(await get(A)).toMatchObject({ industries: ['autre'], detail: 'نجارة ألمنيوم' });
    for (const ch of INVISIBLE) {
      await expect(t.asAdmin((q) => q(
        `UPDATE public.company_industries SET detail = $2 WHERE company_id = $1 AND industry = 'autre'`,
        [A.companyId, `Marb${ch}rerie`]))).rejects.toThrow(/check/i);
    }
    expect(await rows(A)).toEqual([{ industry: 'autre', is_primary: true, detail: 'نجارة ألمنيوم' }]);
    await set(A, 'owner', { industries: ['services'] });
  });

  it('needs company.edit to write, lets any member read, and keeps each company to its own rows', async () => {
    await fails(set(A, 'ventes', { industries: ['peinture'] }), 'forbidden_role');
    await fails(set(A, 'magasin', { industries: ['peinture'] }), 'forbidden_role');
    await expect(set(A, 'admin', { industries: ['peinture'] })).resolves.toBe(true);
    expect(await get(A, 'ventes')).toMatchObject({ industries: ['peinture'], primary: 'peinture' });
    expect(await get(B)).toEqual({ industries: [], primary: null, detail: null, suggested: null });
    await set(B, 'owner', { industries: ['menuiserie'] });
    expect(await get(A)).toMatchObject({ industries: ['peinture'] });
    expect(await rows(B)).toEqual([{ industry: 'menuiserie', is_primary: true, detail: null }]);
    await t.asUser({ userId: randomUUID(), companyId: A.companyId }, (q) => q('SELECT 1')).catch(() => undefined);
    await fails(t.asUser({ userId: A.userIds.owner, companyId: null as never }, (q) => q('SELECT app.company_industry_get()')), 'not_member');
  });

  it('lets the company own users read their rows through RLS (like company_sectors) but never write them', async () => {
    await set(A, 'owner', { industries: ['menuiserie', 'peinture'], primary: 'peinture' });
    await set(B, 'owner', { industries: ['transport_logistique'] });
    const own = await t.asUser(as(A, 'ventes'), (q) => q<{ company_id: string; industry: string }>('SELECT company_id, industry FROM public.company_industries ORDER BY industry'));
    expect(own).toEqual([
      { company_id: A.companyId, industry: 'menuiserie' }, { company_id: A.companyId, industry: 'peinture' },
    ]);
    expect(await t.asUser(as(B, 'owner'), (q) => q('SELECT industry FROM public.company_industries'))).toEqual([{ industry: 'transport_logistique' }]);
    const owner = as(A, 'owner');
    await fails(t.asUser(owner, (q) => q("INSERT INTO public.company_industries (company_id, industry, is_primary) VALUES ($1, 'services', false)", [A.companyId])), 'permission denied');
    await fails(t.asUser(owner, (q) => q('DELETE FROM public.company_industries')), 'permission denied');
    await fails(t.asUser(owner, (q) => q('UPDATE public.company_industries SET is_primary = false')), 'permission denied');
  });

  it('enforces one primary and the free-text rule in the table itself', async () => {
    await set(A, 'owner', { industries: ['menuiserie', 'peinture'], primary: 'menuiserie' });
    await fails(t.asAdmin((q) => q("UPDATE public.company_industries SET is_primary = true WHERE company_id = $1 AND industry = 'peinture'", [A.companyId])), 'company_industries_one_primary');
    await fails(t.asAdmin((q) => q("UPDATE public.company_industries SET detail = 'x' WHERE company_id = $1 AND industry = 'peinture'", [A.companyId])), 'violates check constraint');
  });

  it('audits every change with the person who made it', async () => {
    await set(A, 'owner', { industries: [] });
    const before = await t.asAdmin((q) => q<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'company_industries' AND company_id = $1", [A.companyId]));
    await set(A, 'owner', { industries: ['agroalimentaire'] });
    await set(A, 'owner', { industries: ['commerce_detail'] });
    const log = await t.asAdmin((q) => q<{ action: string; user_id: string | null; row_id: string }>(
      "SELECT action, user_id::text, row_id FROM audit_log WHERE table_name = 'company_industries' AND company_id = $1 ORDER BY id", [A.companyId]));
    expect(log.length - before[0]!.n).toBe(3);
    expect(log.slice(-3).map((r) => [r.action, r.row_id])).toEqual([
      ['insert', 'agroalimentaire'], ['delete', 'agroalimentaire'], ['insert', 'commerce_detail'],
    ]);
    expect(log.slice(-3).every((r) => r.user_id === A.userIds.owner)).toBe(true);
  });

  it('never touches the staff sectors, the construction pack, the AI switches or the plan', async () => {
    await t.asAdmin((q) => q("SELECT app.admin_add_company_sector($1, 'negoce')", [B.companyId]));
    const snapshot = () => t.asAdmin((q) => q<Record<string, unknown>>(
      `SELECT (SELECT coalesce(array_agg(sector ORDER BY sector), '{}') FROM public.company_sectors WHERE company_id = $1) AS sectors,
              (SELECT count(*)::int FROM public.ai_doc_switches WHERE company_id = $1) AS switches,
              c.construction_pack, c.plan_state::text, c.plan_tier
         FROM public.companies c WHERE c.id = $1`, [B.companyId])).then((r) => r[0]);
    const before = await snapshot();
    for (const code of ['btp_gros_oeuvre', 'btp_second_oeuvre', 'charpente_metallique', 'atelier_fabrication', 'negoce_distribution']) {
      await set(B, 'owner', { industries: [code] });
    }
    expect(await snapshot()).toEqual(before);
    expect(before).toMatchObject({ sectors: ['negoce'], switches: 0 });
  });
});

describe('Premiers pas: the industry step (1370)', () => {
  it('is the first step for company.edit, counts only once chosen, and can be skipped and resumed', async () => {
    await set(A, 'owner', { industries: [] });
    const s = await status(A);
    expect(s.steps[0]).toMatchObject({ key: 'industry', state: 'open' });
    expect(s.total).toBe(s.steps.length);
    expect(s.steps.map((x) => x.key)).toEqual(['industry', 'company', 'data', 'team', 'document', 'phone']);
    await later(A, 'owner', 'industry', true);
    expect((await status(A)).steps[0]).toMatchObject({ key: 'industry', state: 'later' });
    expect((await status(A)).done).toBe(s.done);
    await later(A, 'owner', 'industry', false);
    expect((await status(A)).steps[0]!.state).toBe('open');
    await later(A, 'owner', 'industry', true);
    await set(A, 'owner', { industries: ['menuiserie'] });
    const done = await status(A);
    expect(done.steps[0]).toMatchObject({ key: 'industry', state: 'done' });
    expect(done.done).toBe(s.done + 1);
    await set(A, 'owner', { industries: [] });
    expect((await status(A)).steps[0]!.state).toBe('later');
  });

  it('is absent for a manager without company.edit and cannot be skipped by one', async () => {
    // A real manager: a custom role with users.manage (so the guide opens for them) and NO company.edit.
    const roleId = await t.asAdmin(async (q) => {
      const r = await q<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, 'Gestion sans societe') RETURNING id::text AS id`, [A.companyId]);
      await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'users.manage')`, [A.companyId, r[0]!.id]);
      return r[0]!.id;
    });
    const userId = await t.asAdmin(async (q) => {
      const u = await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Gestion sans societe') RETURNING id::text AS id`);
      await q(`INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [A.companyId, u[0]!.id, roleId]);
      return u[0]!.id;
    });
    const manager = { userId, companyId: A.companyId };
    const held = (code: string) => t.asUser(manager, (q) => q<{ v: boolean }>('SELECT app.has_permission($1) AS v', [code])).then((r) => r[0]!.v);
    expect(await held('users.manage')).toBe(true);
    expect(await held('company.edit')).toBe(false);

    await set(A, 'owner', { industries: [] });
    const own = await status(A, 'owner');
    expect(own.steps.some((x) => x.key === 'industry')).toBe(true);
    const s = await t.asUser(manager, (q) => q<{ s: { steps: { key: string }[]; done: number; total: number } }>('SELECT app.onboarding_status() AS s')).then((r) => r[0]!.s);
    expect(s.steps.some((x) => x.key === 'industry')).toBe(false);
    expect(s.total).toBe(s.steps.length);
    expect(s.steps.map((x) => x.key)).toEqual(['team']);
    await expect(t.asUser(manager, (q) => q('SELECT app.onboarding_set_later($1, $2)', ['industry', true]))).rejects.toThrow('forbidden_role');
    // Without users.manage as well, the guide is closed altogether.
    await fails(status(A, 'ventes'), 'forbidden_role');
    await fails(later(A, 'ventes', 'industry', true), 'forbidden_role');
  });
});

describe('prefill from a converted demo request (1370)', () => {
  const request = (co: SeededCompany, trade: string | null, status: string) =>
    t.asAdmin((q) => q(
      `INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice, trade, status, company_id)
       VALUES ('Test', 'Demo', $1, '1-10', 'SociÃ©tÃ© test', $2, $3, $4, $5)`,
      [`${randomUUID().slice(0, 8)}@example.test`, String(Math.floor(Math.random() * 1e15)).padStart(15, '1'), trade, status, status === 'converted' ? co.companyId : null]));

  it('suggests the mapped industry, stores nothing, and the owner confirms it', async () => {
    const C = await seedCompany(t, 'MÃ©tier C');
    await request(C, 'btp', 'converted');
    expect(await get(C)).toEqual({ industries: [], primary: null, detail: null, suggested: 'btp_gros_oeuvre' });
    expect(await rows(C)).toEqual([]);
    expect((await status(C)).steps[0]).toMatchObject({ key: 'industry', state: 'open' });
    await set(C, 'owner', { industries: ['btp_gros_oeuvre'] });
    expect(await get(C)).toMatchObject({ industries: ['btp_gros_oeuvre'], suggested: null });
  });

  it.each([
    ['negoce', 'negoce_distribution'], ['btp', 'btp_gros_oeuvre'], ['atelier', 'atelier_fabrication'], ['services', 'services'],
    ['autre', null], [null, null],
  ])('maps trade %s to %s', async (trade, expected) => {
    const C = await seedCompany(t, `MÃ©tier ${trade}`);
    await request(C, trade, 'converted');
    expect((await get(C)).suggested).toBe(expected);
  });

  it('ignores a request that was not converted and hides the suggestion from people who cannot edit', async () => {
    const C = await seedCompany(t, 'MÃ©tier D');
    await request(C, 'negoce', 'new');
    expect((await get(C)).suggested).toBeNull();
    const E = await seedCompany(t, 'MÃ©tier E');
    await request(E, 'negoce', 'converted');
    expect((await get(E, 'ventes')).suggested).toBeNull();
    expect((await get(E, 'owner')).suggested).toBe('negoce_distribution');
  });
});

// The staff company page (staff.company_get 'industries': codes only, no free text) is asserted in staff-reads.test.ts.
