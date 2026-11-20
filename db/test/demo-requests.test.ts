// 0190 / 0191: demo requests from the public site (REVIEW STOP: public endpoint, personal data).
// The API side (Zod, honeypot, rate limit, CORS, no-JS redirect) is in api/test/demo-request.test.ts.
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

type Args = [string, string, string, string, string, string, string | null, string | null];
const good = (over: Partial<Record<number, string | null>> = {}): Args => {
  const a: Args = ['  Salma ', 'Bennani', ' Salma@Exemple.MA ', '11-50', 'Exemple Travaux SARL', '001234567000089', 'Gérante', ''];
  for (const [k, v] of Object.entries(over)) (a as (string | null)[])[Number(k)] = v ?? null;
  return a;
};
const submit = (a: Args) =>
  asAuth((q) => q<{ r: string }>('SELECT auth.submit_demo_request($1, $2, $3, $4, $5, $6, $7, $8) AS r', a)).then((r) => r[0]?.r);
const count = () => t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM public.demo_requests')).then((r) => r[0]?.n ?? -1);

describe('auth.submit_demo_request', () => {
  it('stores a normalised row and answers received (no value echoed)', async () => {
    const before = await count();
    expect(await submit(good())).toBe('received');
    expect(await count()).toBe(before + 1);
    const row = await t.asAdmin((q) =>
      q<Record<string, unknown>>(`SELECT first_name, email, ice, job_role, heard_from FROM public.demo_requests WHERE ice = '001234567000089'`),
    );
    expect(row[0]).toEqual({ first_name: 'Salma', email: 'salma@exemple.ma', ice: '001234567000089', job_role: 'Gérante', heard_from: null });
  });

  it('same e-mail + ICE within 24 h -> already_received, stored once (case and spaces ignored)', async () => {
    const before = await count();
    expect(await submit(good({ 2: 'SALMA@exemple.ma', 0: 'Autre prénom' }))).toBe('already_received');
    expect(await count()).toBe(before);
  });

  it('same e-mail with another ICE, or the same pair after 24 h -> a new row', async () => {
    const before = await count();
    expect(await submit(good({ 5: '009999999000011' }))).toBe('received');
    await t.asAdmin((q) => q(`UPDATE public.demo_requests SET created_at = now() - interval '25 hours' WHERE ice = '001234567000089'`));
    expect(await submit(good())).toBe('received');
    expect(await count()).toBe(before + 2);
  });

  it.each([
    ['ICE of 14 digits', { 5: '00123456700008' }],
    ['ICE of 16 digits', { 5: '0012345670000890' }],
    ['ICE with a letter', { 5: '00123456700008A' }],
    ['bad e-mail', { 2: 'salma.exemple.ma' }],
    ['e-mail with a space', { 2: 'sal ma@exemple.ma' }],
    ['empty first name', { 0: '   ' }],
    ['first name of 81 characters', { 0: 'x'.repeat(81) }],
    ['company name of 1 character', { 4: 'X' }],
    ['unknown company size', { 3: '1-1000' }],
    ['role of 121 characters', { 6: 'r'.repeat(121) }],
  ])('%s -> invalid_input, nothing stored', async (_name, over) => {
    const before = await count();
    await expect(submit(good(over as Partial<Record<number, string | null>>))).rejects.toThrow(/invalid_input/);
    expect(await count()).toBe(before);
  });
});

describe('access', () => {
  it('the table refuses bad values even from the owner (CHECKs)', async () => {
    await expect(
      t.asAdmin((q) =>
        q(`INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice)
           VALUES ('a', 'b', 'a@b.ma', '1-10', 'Société', '12345')`),
      ),
    ).rejects.toThrow();
  });

  it('app_user can neither read, write nor call anything about demo requests', async () => {
    const owner = { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId };
    await expect(t.asUser(owner, (q) => q('SELECT * FROM public.demo_requests'))).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(owner, (q) => q(`INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice) VALUES ('a','b','a@b.ma','1-10','Soc','123456789012345')`)),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(owner, (q) => q('SELECT auth.submit_demo_request($1,$2,$3,$4,$5,$6,$7,$8)', good()))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(owner, (q) => q('SELECT * FROM app.admin_list_demo_requests(NULL)'))).rejects.toThrow(/permission denied/);
  });

  it('app_auth can only submit: no read of the table, no admin list', async () => {
    await expect(asAuth((q) => q('SELECT * FROM public.demo_requests'))).rejects.toThrow(/permission denied/);
    await expect(asAuth((q) => q('SELECT * FROM app.admin_list_demo_requests(NULL)'))).rejects.toThrow(/permission denied/);
  });

  it('privileges: RLS forced, owner app_owner, no grant to app_user / app_auth / PUBLIC', async () => {
    const r = await t.asAdmin((q) =>
      q<Record<string, unknown>>(`
        SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forced, pg_get_userbyid(c.relowner) AS owner,
               has_table_privilege('app_user', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS app_user,
               has_table_privilege('app_auth', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS app_auth,
               has_function_privilege('app_auth', 'app.admin_list_demo_requests(timestamptz)', 'EXECUTE') AS auth_list,
               has_function_privilege('app_user', 'auth.submit_demo_request(text,text,text,text,text,text,text,text)', 'EXECUTE') AS user_submit
          FROM pg_class c WHERE c.oid = 'public.demo_requests'::regclass`),
    );
    expect(r[0]).toEqual({ rls: true, forced: true, owner: 'app_owner', app_user: false, app_auth: false, auth_list: false, user_submit: false });
  });

  it('the admin list returns rows newest first, filtered by date', async () => {
    const all = await t.asAdmin((q) => q<{ created_at: Date }>('SELECT created_at FROM app.admin_list_demo_requests(NULL)'));
    expect(all.length).toBeGreaterThanOrEqual(3);
    const times = all.map((x) => new Date(x.created_at).getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const recent = await t.asAdmin((q) => q('SELECT 1 FROM app.admin_list_demo_requests(now() - interval \'1 hour\')'));
    expect(recent.length).toBe(all.length - 1); // the row moved 25 hours back is older
  });
});

describe('0192 purge after 12 months', () => {
  const at = (iso: string) => new Date(iso).toISOString();
  async function seed(email: string, createdAt: string) {
    await submit(good({ 2: email, 5: '005555555000055' }));
    await t.asAdmin((q) => q('UPDATE public.demo_requests SET created_at = $2 WHERE email = $1', [email, createdAt]));
  }
  const exists = (email: string) => t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM public.demo_requests WHERE email = $1', [email])).then((r) => r[0]?.n);

  it('a 13-month-old request goes, an 11-month-old one stays; dry run counts and deletes nothing', async () => {
    const now = '2027-12-15T10:00:00Z';
    await seed('old13@exemple.ma', at('2026-11-15T10:00:00Z')); // 13 months before now
    await seed('young11@exemple.ma', at('2027-01-15T10:00:00Z')); // 11 months before now
    const dry = await t.asAdmin((q) => q<{ n: number }>('SELECT app.purge_demo_requests(true, $1) AS n', [now]));
    expect(dry[0]?.n).toBeGreaterThanOrEqual(1);
    expect(await exists('old13@exemple.ma')).toBe(1);
    await t.asAdmin((q) => q('SELECT app.purge_demo_requests(false, $1)', [now]));
    expect(await exists('old13@exemple.ma')).toBe(0);
    expect(await exists('young11@exemple.ma')).toBe(1);
  });

  it('NULL dry-run flag counts only (safe default)', async () => {
    await seed('old13b@exemple.ma', at('2020-01-01T00:00:00Z'));
    await t.asAdmin((q) => q('SELECT app.purge_demo_requests(NULL, now())'));
    expect(await exists('old13b@exemple.ma')).toBe(1);
  });

  it('app_user and app_auth cannot run the purge (granted to nobody)', async () => {
    const owner = { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId };
    await expect(t.asUser(owner, (q) => q('SELECT app.purge_demo_requests(false, now())'))).rejects.toThrow(/permission denied/);
    await expect(asAuth((q) => q('SELECT app.purge_demo_requests(false, now())'))).rejects.toThrow(/permission denied/);
    const r = await t.asAdmin((q) =>
      q<Record<string, boolean>>(`SELECT has_function_privilege('app_user', 'app.purge_demo_requests(boolean,timestamptz)', 'EXECUTE') AS u,
                                         has_function_privilege('app_auth', 'app.purge_demo_requests(boolean,timestamptz)', 'EXECUTE') AS a`),
    );
    expect(r[0]).toEqual({ u: false, a: false });
  });
});
