// 0696-0699: the tender agent V1 (spec specs/agent-tenders-2026-11-27.md §11 "db"). The shared notice reader's wall
// (privilege walk over every schema for erp_notice_reader), claim / reserve / finish (open notices only, no contact,
// one reading per (notice, hash), 2 tries, caps on the Casablanca day and month, cost computed here, worst case for a
// timeout, every span re-checked), the switch rule for real companies, reports (RLS, codes only), the ia_metier lift
// (switch on only, capped at "à étudier", never lowers, exclusions win, lot named; switch off = identical outputs),
// the J-7 / J-2 re-read of followed notices, and Casablanca time after 2026-09-20.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany; // test company (app.test_companies)
let B: SeededCompany; // real company
const ID: Record<string, string> = {};
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
const as = (co: SeededCompany, role: 'owner' | 'ventes' | 'chantier' = 'owner'): UserCtx => ({ userId: co.userIds[role as 'owner'], companyId: co.companyId });
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(c, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
}
/** Runs as the worker's LOGIN (erp_notice_reader, member of app_notice_reader only). */
async function asReader<T>(fn: (q: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>): Promise<T> {
  await t.db.exec('BEGIN');
  try {
    await t.db.query('SET LOCAL ROLE erp_notice_reader');
    const r = await fn((sql, params) => t.db.query<Record<string, unknown>>(sql, params));
    await t.db.exec('COMMIT');
    return r;
  } catch (e) {
    await t.db.exec('ROLLBACK');
    throw e;
  }
}

let seq = 0;
async function notice(key: string, f: { object: string; nature?: string; deadline?: string; qualification?: string; agrements?: string; domains?: string; place?: string; buyer?: string }) {
  const ref = String(910000 + ++seq);
  const r = await admin<{ id: string }>(
    `INSERT INTO tender_notices (portal_ref, portal_org, official_url, procedure, nature, reference, object, buyer_name, place,
                                 estimate_centimes, caution_centimes, qualification_text, agrements, activity_domains, submission_deadline, parse_status)
     VALUES ($1, 'tst', 'https://www.marchespublics.gov.ma/index.php?page=x&refConsultation=' || $1 || '&orgAcronyme=tst',
             'aoo', $2, 'REF-' || $1, $3, $4, $5, 100000000, 1000000, $6, $7, $8, $9::timestamptz, 'ok')
     RETURNING id::text AS id`,
    [ref, f.nature ?? 'travaux', f.object, f.buyer ?? 'Commune de Tiznit', f.place ?? 'Agadir', f.qualification ?? null, f.agrements ?? null,
     f.domains ?? null, f.deadline ?? new Date(Date.now() + 20 * 86_400_000).toISOString()],
  );
  ID[key] = r[0]!.id;
  return r[0]!.id;
}
const sha = async (id: string) => (await admin<{ s: string }>('SELECT app._notice_ai_sha(app._notice_ai_source($1)) AS s', [id]))[0]!.s;

async function enableReader(pack = 'tags@1.0.0') {
  await admin(`SELECT app.admin_set_notice_reader(true, 'claude-haiku-5-5', $1, false)`, [pack]);
}
/** One full reader pass on a notice as the worker would do it: reserve, then finish ok with these items. */
async function readAs(id: string, status: string, items: unknown[], tokens = [4000, 600, 0, 0]): Promise<Record<string, unknown>> {
  const h = await sha(id);
  return asReader(async (q) => {
    const u = (await q('SELECT notice_reader.reserve($1, $2) AS u', [id, h]))[0]!.u as string;
    return (await q('SELECT notice_reader.finish($1, $2, $3, $4, $5, $6::jsonb, 0, $7, $8, $9, $10) AS r', [u, id, h, 'ok', status, JSON.stringify(items), ...tokens]))[0]!
      .r as Record<string, unknown>;
  });
}

const PROFILE = {
  natures: ['travaux', 'fournitures'],
  estimate_min_centimes: 50_000_000,
  estimate_max_centimes: 2_000_000_000,
  caution_ceiling_centimes: 150_000_000,
  min_days: 5,
  max_same_week: 3,
  weights: { mots: 1, qualification: 1, zone: 1, taille: 1, charge: 1, caution: 1, papiers: 1, historique: 1, retours: 1 },
  terms: [
    { kind: 'domaine', label: 'Bâtiment', words: ['construction', 'réhabilitation'], region_code: null },
    { kind: 'exclusion', label: 'À éviter', words: ['gardiennage'], region_code: null },
    { kind: 'zone', label: 'Souss', words: ['Agadir', 'Tiznit'], region_code: null },
  ],
};

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP Souss Bâtiment (test construction)');
  B = await seedCompany(t, 'Entreprise réelle');
  await admin('INSERT INTO app.test_companies (company_id) VALUES ($1)', [A.companyId]);
  // the worker's login, as deploy/notice-reader-login.sql makes it (no password here)
  await admin(`DO $$ BEGIN
                 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_notice_reader') THEN
                   CREATE ROLE erp_notice_reader LOGIN NOBYPASSRLS;
                 END IF;
               END $$`);
  await admin('GRANT app_notice_reader TO erp_notice_reader');
}, 240_000);
afterAll(async () => {
  await t?.db.close();
});

describe('the wall: erp_notice_reader holds only notice_reader.* (walk over every schema)', () => {
  it('no table, sequence or function privilege anywhere but EXECUTE on notice_reader.*; USAGE on notice_reader only', async () => {
    const tables = await admin<{ obj: string }>(
      `SELECT n.nspname || '.' || c.relname AS obj
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
          AND (has_table_privilege('erp_notice_reader', c.oid, 'SELECT') OR has_table_privilege('erp_notice_reader', c.oid, 'INSERT')
               OR has_table_privilege('erp_notice_reader', c.oid, 'UPDATE') OR has_table_privilege('erp_notice_reader', c.oid, 'DELETE')
               OR has_table_privilege('erp_notice_reader', c.oid, 'TRUNCATE') OR has_table_privilege('erp_notice_reader', c.oid, 'REFERENCES')
               OR has_table_privilege('erp_notice_reader', c.oid, 'TRIGGER'))`,
    );
    expect(tables.map((r) => r.obj)).toEqual([]);
    // Fable NIT: column grants too (a column grant does not show in has_table_privilege)
    const cols = await admin<{ obj: string }>(
      `SELECT n.nspname || '.' || c.relname AS obj
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
          AND has_any_column_privilege('erp_notice_reader', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')`,
    );
    expect(cols.map((r) => r.obj)).toEqual([]);
    const seqs = await admin<{ obj: string }>(
      `SELECT n.nspname || '.' || c.relname AS obj
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'S' AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND (has_sequence_privilege('erp_notice_reader', c.oid, 'USAGE') OR has_sequence_privilege('erp_notice_reader', c.oid, 'SELECT')
               OR has_sequence_privilege('erp_notice_reader', c.oid, 'UPDATE'))`,
    );
    expect(seqs.map((r) => r.obj)).toEqual([]);
    // A function is reachable only with EXECUTE on it AND USAGE on its schema (PUBLIC keeps EXECUTE on functions that
    // never revoked it; the schema usage is what closes them): every reachable function is a notice_reader one.
    const fns = await admin<{ obj: string }>(
      `SELECT p.oid::regprocedure::text AS obj
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND has_function_privilege('erp_notice_reader', p.oid, 'EXECUTE') AND has_schema_privilege('erp_notice_reader', n.oid, 'USAGE')
        ORDER BY 1`,
    );
    const reachable = fns.map((r) => r.obj);
    const outside = reachable.filter((f) => !f.startsWith('notice_reader.'));
    // public schema: extension functions only (pgcrypto & co. are created there with PUBLIC execute); none touches a table
    const extFns = await admin<{ obj: string }>(
      `SELECT p.oid::regprocedure::text AS obj FROM pg_proc p JOIN pg_depend d ON d.objid = p.oid AND d.deptype = 'e'`,
    );
    const ext = new Set(extFns.map((r) => r.obj));
    expect(outside.filter((f) => !ext.has(f))).toEqual([]);
    expect(reachable.filter((f) => f.startsWith('notice_reader.')).sort()).toEqual([
      'notice_reader.claim(integer)',
      'notice_reader.finish(uuid,uuid,text,text,text,jsonb,integer,integer,integer,integer,integer)',
      'notice_reader.reserve(uuid,text)',
      'notice_reader.status()',
      'notice_reader.tz_ok()',
    ]);
    const schemas = await admin<{ s: string }>(
      `SELECT n.nspname AS s FROM pg_namespace n
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'public') AND n.nspname NOT LIKE 'pg_%'
          AND has_schema_privilege('erp_notice_reader', n.oid, 'USAGE') ORDER BY 1`,
    );
    expect(schemas.map((r) => r.s)).toEqual(['notice_reader']);
    // no CREATE in any schema (public included; the per-session temporary schemas are the database TEMP right below)
    const creates = await admin<{ s: string }>(
      `SELECT n.nspname AS s FROM pg_namespace n
        WHERE n.nspname NOT LIKE 'pg\_temp\_%' AND n.nspname NOT LIKE 'pg\_toast\_temp\_%'
          AND has_schema_privilege('erp_notice_reader', n.oid, 'CREATE') ORDER BY 1`,
    );
    expect(creates.map((r) => r.s)).toEqual([]);
    // the database: CONNECT; TEMP only as PostgreSQL gives it to PUBLIC (a temporary table holds nothing of ours: noted)
    const dbp = (await admin<{ create: boolean; temp: boolean; pub_temp: boolean }>(
      `SELECT has_database_privilege('erp_notice_reader', current_database(), 'CREATE') AS create,
              has_database_privilege('erp_notice_reader', current_database(), 'TEMP') AS temp,
              has_database_privilege('public', current_database(), 'TEMP') AS pub_temp`,
    ))[0]!;
    expect(dbp.create).toBe(false);
    expect(dbp.temp).toBe(dbp.pub_temp);
    // its only membership
    const member = await admin<{ r: string }>(
      `SELECT g.rolname AS r FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = 'erp_notice_reader'`,
    );
    expect(member.map((r) => r.r)).toEqual(['app_notice_reader']);
  });

  it('as the login: a company table is refused, the worker functions answer', async () => {
    expect(await code(asReader((q) => q('SELECT count(*) FROM public.tenders')))).toMatch(/permission denied/);
    expect(await code(asReader((q) => q('SELECT count(*) FROM public.tender_notices')))).toMatch(/permission denied/);
    expect(await code(asReader((q) => q('SELECT app.current_company_id()')))).toMatch(/permission denied/);
    expect((await asReader((q) => q('SELECT notice_reader.tz_ok() AS ok')))[0]!.ok).toBe(true);
  });
});

describe('claim / reserve / finish', () => {
  it('switch off: claim gives nothing and reserve refuses', async () => {
    const id = await notice('off', { object: 'Travaux de construction du siège de la commune' });
    expect(await asReader((q) => q('SELECT * FROM notice_reader.claim(10)'))).toEqual([]);
    expect(await code(asReader((q) => q('SELECT notice_reader.reserve($1, $2)', [id, 'a'.repeat(64)])))).toBe('ai_off');
  });

  it('open notices only, never a contact field, lots with their own fields; newest first', async () => {
    await enableReader();
    await notice('closed', { object: 'Travaux de voirie anciens', deadline: new Date(Date.now() - 86_400_000).toISOString() });
    const id = await notice('contact', { object: 'Construction école, contact ahmed@example.com', qualification: 'Secteur A classe 3', place: 'Tiznit' });
    await admin(`INSERT INTO tender_notice_lots (notice_id, lot_no, object, qualification_text) VALUES ($1, 1, 'Lot gros oeuvre', NULL), ($1, 2, 'Lot électricité', 'Secteur L')`, [id]);
    const rows = await asReader((q) => q('SELECT notice_id::text AS id, source, source_sha256 FROM notice_reader.claim(50)'));
    const ids = rows.map((r) => r.id);
    expect(ids).not.toContain(ID.closed);
    const mine = rows.find((r) => r.id === id)!;
    const src = mine.source as { notice: Record<string, unknown>; lots: Record<string, unknown>[] };
    expect(src.notice.object).toBeUndefined(); // an e-mail inside: the whole field is left out (0212 rule)
    expect(src.notice.qualification_text).toBe('Secteur A classe 3');
    expect(JSON.stringify(src)).not.toMatch(/@/);
    expect(src.lots).toEqual([{ lot_no: 1, object: 'Lot gros oeuvre' }, { lot_no: 2, object: 'Lot électricité', qualification_text: 'Secteur L' }]);
    expect(mine.source_sha256).toBe(await sha(id));
    expect(ids[0]).toBe(id); // newest first
  });

  it('a stored reading: items re-checked against the source span; unique (notice, hash); not claimed again', async () => {
    const id = await notice('read1', { object: 'Travaux de réhabilitation du centre de santé - visite des lieux obligatoire', domains: 'Bâtiment / gros oeuvre' });
    const items = [
      { kind: 'trade', code: 'gros_oeuvre', lotNo: null, field: 'object', span: 'Travaux de réhabilitation du centre de santé' },
      { kind: 'req', code: 'visite_obligatoire', lotNo: null, field: 'object', span: 'visite des lieux obligatoire' },
    ];
    expect(await readAs(id, 'lu', items)).toEqual({ stored: true, status: 'lu' });
    const row = (await admin<{ items: unknown[]; status: string; attempts: number }>('SELECT items, status, attempts FROM tender_notice_ai WHERE notice_id = $1', [id]))[0]!;
    expect(row.status).toBe('lu');
    expect(row.items).toHaveLength(2);
    // acceptance 3: every stored item passes the span check again on the stored source
    const recheck = await admin<{ ok: boolean }>(
      `SELECT bool_and(app._notice_ai_span_ok(a.notice_id, (i.e ->> 'lotNo')::int, i.e ->> 'field', i.e ->> 'span')) AS ok
         FROM tender_notice_ai a CROSS JOIN LATERAL jsonb_array_elements(a.items) i (e)`,
    );
    expect(recheck[0]!.ok).toBe(true);
    const claimed = (await asReader((q) => q('SELECT notice_id::text AS id FROM notice_reader.claim(400)'))).map((r) => r.id);
    expect(claimed).not.toContain(id);
    expect(await code(admin('INSERT INTO tender_notice_ai (notice_id, source_sha256, status, model, try_version) VALUES ($1, $2, $3, $4, $5)', [id, await sha(id), 'echec', 'm', 'v']))).toMatch(/duplicate|unique/);
  });

  it('a span not in its field, a lot field cited on the notice, an unknown code or lot -> refused (nothing stored)', async () => {
    const id = await notice('bad', { object: 'Fourniture de matériel électrique pour éclairage public' });
    for (const bad of [
      { kind: 'trade', code: 'electricite', lotNo: null, field: 'object', span: 'matériel électrique pour la mosquée' },
      { kind: 'trade', code: 'electricite', lotNo: 3, field: 'object', span: 'matériel électrique' },
      { kind: 'trade', code: 'plongee', lotNo: null, field: 'object', span: 'matériel électrique' },
      { kind: 'trade', code: 'electricite', lotNo: null, field: 'withdrawal_address', span: 'matériel électrique' },
      { kind: 'trade', code: 'electricite', lotNo: null, field: 'object', span: 'matériel\u202E électrique' },
    ]) {
      expect(await code(readAs(id, 'lu', [bad]))).toMatch(/invalid_input|invalid_event/);
    }
    expect((await admin('SELECT 1 FROM tender_notice_ai WHERE notice_id = $1', [id])).length).toBe(0);
  });

  it('a failed call: retried once, then echec for good; a version bump re-reads and keeps the old reading on failure', async () => {
    const id = await notice('fail', { object: 'Travaux de terrassement et de remblai' });
    const h = await sha(id);
    const failOnce = () =>
      asReader(async (q) => {
        const u = (await q('SELECT notice_reader.reserve($1, $2) AS u', [id, h]))[0]!.u;
        return q(`SELECT notice_reader.finish($1, $2, $3, 'refus', 'echec', '[]'::jsonb, 0, 100, 0, 0, 0)`, [u, id, h]);
      });
    await failOnce();
    expect((await asReader((q) => q('SELECT notice_id::text AS id FROM notice_reader.claim(400)'))).map((r) => r.id)).toContain(id);
    await failOnce();
    expect((await asReader((q) => q('SELECT notice_id::text AS id FROM notice_reader.claim(400)'))).map((r) => r.id)).not.toContain(id);
    expect((await admin<{ attempts: number; status: string }>('SELECT attempts, status FROM tender_notice_ai WHERE notice_id = $1', [id]))[0]).toEqual({ attempts: 2, status: 'echec' });

    // version bump: a good reading of v1 is tried again under v2; two failures keep the v1 reading
    const id2 = await notice('bump', { object: 'Travaux de terrassement de la piste rurale' });
    await readAs(id2, 'lu', [{ kind: 'trade', code: 'terrassement', lotNo: null, field: 'object', span: 'Travaux de terrassement de la piste rurale' }]);
    await enableReader('tags@1.0.1');
    expect((await asReader((q) => q('SELECT notice_id::text AS id FROM notice_reader.claim(400)'))).map((r) => r.id)).toContain(id2);
    const h2 = await sha(id2);
    for (let i = 0; i < 2; i++) {
      await asReader(async (q) => {
        const u = (await q('SELECT notice_reader.reserve($1, $2) AS u', [id2, h2]))[0]!.u;
        return q(`SELECT notice_reader.finish($1, $2, $3, 'echec', 'echec', '[]'::jsonb, 0, 0, 0, 0, 0)`, [u, id2, h2]);
      });
    }
    const kept = (await admin<{ status: string; pack_version: string; attempts: number }>('SELECT status, pack_version, attempts FROM tender_notice_ai WHERE notice_id = $1', [id2]))[0]!;
    expect(kept).toEqual({ status: 'lu', pack_version: 'tags@1.0.0', attempts: 2 });
    expect((await asReader((q) => q('SELECT notice_id::text AS id FROM notice_reader.claim(400)'))).map((r) => r.id)).not.toContain(id2);
    await enableReader('tags@1.0.0');
  });

  it('cost computed here; a timeout costs the worst case; the daily cap stops reserve', async () => {
    const id = await notice('cost', { object: 'Travaux de construction de la maison des jeunes' });
    const h = await sha(id);
    const r = await asReader(async (q) => {
      const u = (await q('SELECT notice_reader.reserve($1, $2) AS u', [id, h]))[0]!.u as string;
      await q(`SELECT notice_reader.finish($1, $2, $3, 'timeout', 'echec', '[]'::jsonb, 0, 0, 0, 0, 0)`, [u, id, h]);
      return u;
    });
    const row = (await admin<{ cost: string; reserved: string }>('SELECT cost_micro_usd::text AS cost, reserved_micro_usd::text AS reserved FROM ai_platform_usage WHERE id = $1', [r]))[0]!;
    // worst case of Haiku 5.5: 12 000 cache-write tokens at 0.125 + 1 500 output at 0.50 = 2 250 micro-USD
    expect(row).toEqual({ cost: '2250', reserved: '2250' });
    const priced = (await admin<{ c: string }>(`SELECT app._ai_cost_micro('claude-haiku-5-5', 4000, 600, 0, 0)::text AS c`))[0]!.c;
    expect(priced).toBe('700');
    // the daily cap: spend already near 1 USD -> refused before any call
    await admin(`INSERT INTO ai_platform_usage (task, model, reserved_micro_usd, cost_micro_usd, outcome, finished_at) VALUES ('notice_tags', 'claude-haiku-5-5', 999000, 999000, 'ok', now())`);
    const id3 = await notice('cap', { object: 'Travaux de construction du marché couvert' });
    expect(await code(asReader((q) => q('SELECT notice_reader.reserve($1, $2)', [id3, 'b'.repeat(64)])))).toBe('ai_budget_exceeded');
    // the month: moved to yesterday the daily cap frees, the monthly cap (15 USD) still counts it
    await admin(`UPDATE ai_platform_usage SET created_at = app._ai_day_start() - interval '1 hour' WHERE reserved_micro_usd = 999000`);
    await admin(`INSERT INTO ai_platform_usage (task, model, reserved_micro_usd, cost_micro_usd, outcome, finished_at, created_at)
                 VALUES ('notice_tags', 'claude-haiku-5-5', 14999000, 14999000, 'ok', now(), app._ai_day_start() - interval '2 hours')`);
    const sameMonth = (await admin<{ s: boolean }>(`SELECT app._ai_day_start() - interval '2 hours' >= app._ai_month_start() AS s`))[0]!.s;
    if (sameMonth) expect(await code(asReader((q) => q('SELECT notice_reader.reserve($1, $2)', [id3, 'b'.repeat(64)])))).toBe('ai_budget_exceeded');
    // an open call counts at its worst case (status); cleanup for the next tests
    const st = (await asReader((q) => q('SELECT notice_reader.status() AS s')))[0]!.s as Record<string, number>;
    expect(st.dailyLimitMicroUsd).toBe(1_000_000);
    expect(st.monthlyLimitMicroUsd).toBe(15_000_000);
    await admin(`DELETE FROM ai_platform_usage WHERE reserved_micro_usd IN (999000, 14999000)`);
    // the caps are CHECKs: raising them needs a migration
    expect(await code(admin('UPDATE ai_platform_budget SET daily_limit_micro_usd = 2000000'))).toMatch(/check/);
    expect(await code(admin('UPDATE ai_platform_budget SET max_per_run = 401'))).toMatch(/check/);
  });

  it('Fable review: span floor 10 characters and 2 words in SQL; unbilled = no try; already read = no second reserve', async () => {
    const id = await notice('fable', { object: 'Travaux de voirie et réseaux divers - VRD lot b' });
    // 'VRD lot b' (9 characters) and 'Travaux' (one word) are refused by the SQL check itself
    for (const span of ['VRD lot b', 'Travaux']) {
      expect(await code(readAs(id, 'lu', [{ kind: 'trade', code: 'voirie', lotNo: null, field: 'object', span }]))).toMatch(/invalid_input/);
    }
    const h = await sha(id);
    const r = await asReader(async (q) => {
      const u = (await q('SELECT notice_reader.reserve($1, $2) AS u', [id, h]))[0]!.u;
      return (await q(`SELECT notice_reader.finish($1, $2, $3, 'unbilled', 'echec', '[]'::jsonb, 0, 0, 0, 0, 0) AS r`, [u, id, h]))[0]!.r;
    });
    expect(r).toEqual({ stored: false, status: 'unbilled' });
    expect((await admin('SELECT 1 FROM tender_notice_ai WHERE notice_id = $1', [id])).length).toBe(0);
    // unbilled with tokens: refused (it was billed)
    expect(await code(asReader(async (q) => {
      const u = (await q('SELECT notice_reader.reserve($1, $2) AS u', [id, h]))[0]!.u;
      return q(`SELECT notice_reader.finish($1, $2, $3, 'unbilled', 'echec', '[]'::jsonb, 0, 10, 0, 0, 0)`, [u, id, h]);
    }))).toBe('invalid_input');
    await readAs(id, 'lu', [{ kind: 'trade', code: 'voirie', lotNo: null, field: 'object', span: 'Travaux de voirie et réseaux divers' }]);
    expect(await code(asReader((q) => q('SELECT notice_reader.reserve($1, $2)', [id, h])))).toBe('already_read');
  });

  it('a stale hash stores nothing; a text change drops the reading (trigger)', async () => {
    const id = await notice('stale', { object: 'Travaux de construction de la salle omnisports' });
    const h = await sha(id);
    const u = await asReader(async (q) => (await q('SELECT notice_reader.reserve($1, $2) AS u', [id, h]))[0]!.u as string);
    await admin(`UPDATE tender_notices SET object = 'Travaux de construction de la salle couverte' WHERE id = $1`, [id]);
    const r = await asReader(async (q) => (await q(`SELECT notice_reader.finish($1, $2, $3, 'ok', 'lu', '[]'::jsonb, 0, 10, 10, 0, 0) AS r`, [u, id, h]))[0]!.r);
    expect(r).toEqual({ stored: false, status: 'stale' });
    await readAs(id, 'lu', [{ kind: 'trade', code: 'gros_oeuvre', lotNo: null, field: 'object', span: 'Travaux de construction de la salle couverte' }]);
    expect((await admin('SELECT 1 FROM tender_notice_ai WHERE notice_id = $1', [id])).length).toBe(1);
    await admin(`UPDATE tender_notices SET object = 'Travaux de construction de la salle couverte (additif)' WHERE id = $1`, [id]);
    expect((await admin('SELECT 1 FROM tender_notice_ai WHERE notice_id = $1', [id])).length).toBe(0);
  });

  it('an Arabic-object notice is not claimed while tag_arabic is off', async () => {
    const id = await notice('ar', { object: 'أشغال بناء مدرسة جماعية بتزنيت' });
    expect((await asReader((q) => q('SELECT notice_id::text AS id FROM notice_reader.claim(400)'))).map((r) => r.id)).not.toContain(id);
    await admin(`SELECT app.admin_set_notice_reader(true, NULL, NULL, true)`);
    expect((await asReader((q) => q('SELECT notice_id::text AS id FROM notice_reader.claim(400)'))).map((r) => r.id)).toContain(id);
    await admin(`SELECT app.admin_set_notice_reader(true, NULL, NULL, false)`);
  });

  it('the SQL cleaning removes every Cc / Cf character, tatweel and diacritics (NFKC first)', async () => {
    const v = (await admin<{ v: string }>(`SELECT app._ai_clean(E'\\u00ADvi\\u200Bsite\\u2060  \\u061Cobligatoire\\u2066 زيـــار\u064Eة\u064C إجبارية\\t\\nﻻ') AS v`))[0]!.v;
    expect(v).toBe('visite obligatoire زيارة إجبارية لا');
  });
});

describe('the switch rule (app.set_ai_doc_switch)', () => {
  const sw = (co: string, on: boolean, real: boolean | null, note: string | null, doc = 'marches_veille') =>
    admin('SELECT app.set_ai_doc_switch($1, $2, $3, $4, $5, NULL, coalesce($6, false), $7)', [co, doc, on, 'claude-haiku-5-5', 'tags@1.0.0', real, note]);
  it('a test company: on without flag; a real company: forbidden_role without flag + note (10 chars)', async () => {
    expect(await code(sw(A.companyId, true, null, null))).toBe('ok');
    expect(await code(sw(B.companyId, true, null, null))).toBe('forbidden_role');
    expect(await code(sw(B.companyId, true, true, 'court'))).toBe('forbidden_role');
    expect(await code(sw(B.companyId, true, false, 'premier client BTP réel'))).toBe('forbidden_role');
    expect(await code(sw(B.companyId, true, null, null, 'marches_chiffrage'))).toBe('forbidden_role');
    // other doc types: unchanged rule
    expect(await code(sw(B.companyId, true, null, null, 'marches_lecture'))).toBe('ok');
    // the old 6-argument call still works (defaults) for the other doc types
    expect(await code(admin(`SELECT app.set_ai_doc_switch($1, 'marches_avis', true, 'claude-sonnet-5-5', 'btp@1.1.0')`, [B.companyId]))).toBe('ok');
    expect(await code(sw(B.companyId, true, true, 'premier client BTP réel, run propre sur 144068c8'))).toBe('ok');
    // already on: a model change is not "turning on"; off always allowed
    expect(await code(sw(B.companyId, true, null, null))).toBe('ok');
    expect(await code(sw(B.companyId, false, null, null))).toBe('ok');
    expect(await code(sw(B.companyId, true, null, null))).toBe('forbidden_role');
  });
});

describe('Vos métiers, reports, notice_ai.get', () => {
  it('trades saved through marches_reco_profile_save (closed list, rev, stale)', async () => {
    const rev = await val<number>(as(A, 'ventes'), 'SELECT app.marches_reco_profile_save($1::jsonb, 0) AS v', [JSON.stringify({ ...PROFILE, trades: ['gros_oeuvre', 'electricite'] })]);
    expect(rev).toBe(1);
    expect(await val(as(A), 'SELECT app.reco_profile_trades() AS v')).toEqual(['gros_oeuvre', 'electricite']);
    expect(await val<number>(as(A, 'ventes'), 'SELECT app.marches_reco_profile_save($1::jsonb, 1) AS v', [JSON.stringify({ ...PROFILE, trades: ['gros_oeuvre', 'electricite'] })])).toBe(1);
    expect(await val<number>(as(A, 'ventes'), 'SELECT app.marches_reco_profile_save($1::jsonb, 1) AS v', [JSON.stringify(PROFILE)])).toBe(1);
    expect(await code(val(as(A, 'ventes'), 'SELECT app.marches_reco_profile_save($1::jsonb, 0) AS v', [JSON.stringify({ ...PROFILE, trades: ['voirie'] })]))).toBe('stale');
    expect(await code(val(as(A, 'ventes'), 'SELECT app.marches_reco_profile_save($1::jsonb, 1) AS v', [JSON.stringify({ ...PROFILE, trades: ['plongee'] })]))).toBe('invalid_event');
    // electricity is NOT in the trades for the score tests below
    expect(await val<number>(as(A, 'ventes'), 'SELECT app.marches_reco_profile_save($1::jsonb, 1) AS v', [JSON.stringify({ ...PROFILE, trades: ['gros_oeuvre', 'voirie'] })])).toBe(2);
  });

  it('notice_ai.get: null while off; the reading (keys, spans) while on; reports by code, RLS', async () => {
    await admin(`SELECT app.set_ai_doc_switch($1, 'marches_veille', false, NULL, NULL)`, [B.companyId]);
    expect(await val(as(B), 'SELECT app.notice_ai_get($1) AS v', [ID.read1])).toBeNull();
    const r = await val<{ status: string; items: { key: string; span: string }[]; myReports: unknown[] }>(as(A), 'SELECT app.notice_ai_get($1) AS v', [ID.read1]);
    expect(r.status).toBe('lu');
    expect(r.items.map((i) => i.key)).toEqual(['trade:gros_oeuvre:-', 'req:visite_obligatoire:-']);
    expect(r.myReports).toEqual([]);
    expect(await code(t.asUser(as(A), (q) => q(`SELECT app.notice_ai_report($1, 'trade:gros_oeuvre:-', 'mauvais_metier')`, [ID.read1])))).toBe('ok');
    expect(await code(t.asUser(as(A), (q) => q(`SELECT app.notice_ai_report($1, 'trade:gros_oeuvre:-', 'autre')`, [ID.read1])))).toBe('ok');
    expect(await code(t.asUser(as(A), (q) => q(`SELECT app.notice_ai_report($1, 'trade:voirie:-', 'autre')`, [ID.read1])))).toBe('invalid_event');
    expect(await code(t.asUser(as(A), (q) => q(`SELECT app.notice_ai_report($1, 'trade:gros_oeuvre:-', 'texte libre')`, [ID.read1])))).toBe('invalid_event');
    expect(await code(t.asUser(as(B), (q) => q(`SELECT app.notice_ai_report($1, 'trade:gros_oeuvre:-', 'autre')`, [ID.read1])))).toBe('not_found');
    const mine = await val<{ myReports: unknown[] }>(as(A), 'SELECT app.notice_ai_get($1) AS v', [ID.read1]);
    expect(mine.myReports).toEqual([{ key: 'trade:gros_oeuvre:-', reason: 'autre' }]);
    expect(await t.asUser(as(B), (q) => q('SELECT * FROM tender_notice_ai_reports'))).toEqual([]);
    // no app_user grant on the shared reading
    expect(await code(t.asUser(as(A), (q) => q('SELECT * FROM tender_notice_ai')))).toMatch(/permission denied/);
  });
});

describe('the score: ia_metier', () => {
  type Reason = { criterion: string | null; data: Record<string, unknown> };
  type Detail = { tier: string | null; score: number | null; status: string; reasons: Reason[]; setAside: { code: string }[] };
  const detail = (co: SeededCompany, id: string) => val<Detail>(as(co), 'SELECT app.tender_recommendation($1) AS v', [id]);
  const mots = (d: Detail) => d.reasons.find((r) => r.criterion === 'mots')!.data;
  let plain = '';
  let lotted = '';
  let excluded = '';
  let elec = '';

  beforeAll(async () => {
    // A notice with no family word of the profile in its object, tagged gros_oeuvre by the reader.
    plain = await notice('ia-plain', { object: 'Aménagement du siège de la province de Tiznit', place: 'Tiznit' });
    await readAs(plain, 'lu', [{ kind: 'trade', code: 'gros_oeuvre', lotNo: null, field: 'object', span: 'Aménagement du siège de la province de Tiznit' }]);
    lotted = await notice('ia-lot', { object: 'Travaux divers en plusieurs lots - province de Tiznit', place: 'Tiznit' });
    await admin(`INSERT INTO tender_notice_lots (notice_id, lot_no, object) VALUES ($1, 2, 'Lot 2 : chaussée et trottoirs')`, [lotted]);
    await readAs(lotted, 'lu', [{ kind: 'trade', code: 'voirie', lotNo: 2, field: 'object', span: 'chaussée et trottoirs' }]);
    excluded = await notice('ia-excl', { object: 'Prestations de gardiennage du siège', place: 'Tiznit' });
    await readAs(excluded, 'lu', [{ kind: 'trade', code: 'gros_oeuvre', lotNo: null, field: 'object', span: 'Prestations de gardiennage du siège' }]);
    elec = await notice('ia-elec', { object: 'Éclairage du stade municipal', place: 'Tiznit' });
    await readAs(elec, 'lu', [{ kind: 'trade', code: 'electricite', lotNo: null, field: 'object', span: 'Éclairage du stade municipal' }]);
    await admin(`SELECT app.set_ai_doc_switch($1, 'marches_veille', true, 'claude-haiku-5-5', 'tags@1.0.0')`, [A.companyId]);
  });

  it('switch on: the AI trade lifts to 0,5 (support ia_metier), capped at "à étudier", the lot named', async () => {
    const d = await detail(A, plain);
    expect(mots(d).support).toBe('ia_metier');
    expect(mots(d).aiTrades).toEqual([{ code: 'gros_oeuvre', lotNo: null }]);
    expect(d.tier).not.toBe('tres_bon');
    const l = await detail(A, lotted);
    expect(mots(l).support).toBe('ia_metier');
    expect(mots(l).aiTrades).toEqual([{ code: 'voirie', lotNo: 2 }]);
    // a tag outside the company's trades: no lift
    expect(mots(await detail(A, elec)).support).toBeNull();
    // exclusion wins
    const x = await detail(A, excluded);
    expect(x.status).toBe('ecarte_auto');
    expect(x.setAside.map((s) => s.code)).toContain('mot_exclu');
  });

  it('never "Très bon" from an AI tag alone, even with every other criterion at full value; never lowers', async () => {
    const ids = [plain, lotted];
    await admin(`SELECT app.set_ai_doc_switch($1, 'marches_veille', false, NULL, NULL)`, [A.companyId]);
    const before = await Promise.all(ids.map(async (id) => ({ id, score: (await detail(A, id)).score })));
    await admin(`SELECT app.set_ai_doc_switch($1, 'marches_veille', true, NULL, NULL)`, [A.companyId]);
    const after = await Promise.all(ids.map(async (id) => ({ id, ...(await detail(A, id)) })));
    for (const a of after) {
      const b = before.find((x) => x.id === a.id)!;
      expect(a.score ?? 0).toBeGreaterThanOrEqual(b.score ?? 0);
      expect(a.tier).not.toBe('tres_bon');
      expect(a.score ?? 0).toBeLessThan(90);
    }
    // every AI-tagged notice, any company state
    const tagged = (await admin<{ id: string }>('SELECT notice_id::text AS id FROM tender_notice_ai')).map((r) => r.id);
    const all = (await Promise.all(tagged.map((id) => detail(A, id)))).filter((d) => mots(d).support === 'ia_metier');
    expect(all.length).toBeGreaterThan(0);
    expect(all.filter((r) => r.tier === 'tres_bon')).toEqual([]);
  });

  it('switch off: list, detail, similar and digest exactly as with no AI data at all (no new key)', async () => {
    await admin(`SELECT app.set_ai_doc_switch($1, 'marches_veille', false, NULL, NULL)`, [A.companyId]);
    const snap = async () => ({
      list: await t.asUser(as(A), (q) => q(`SELECT * FROM app.tender_recommendations('pour_vous', 'pertinence', '{}'::text[], false, false, NULL, false, 100, 0)`)),
      ecartes: await t.asUser(as(A), (q) => q(`SELECT * FROM app.tender_recommendations('ecartes', 'pertinence', '{}'::text[], false, false, NULL, false, 100, 0)`)),
      detail: await Promise.all([plain, lotted, excluded, elec].map((id) => detail(A, id))),
      digest: await val(as(A), 'SELECT app.marches_reco_digest() AS v'),
      similar: await t.asUser(as(A), (q) => q('SELECT * FROM app.tender_recommendation_similar($1)', [plain])),
      aiOnly: await t.asUser(as(A), (q) => q(`SELECT * FROM app.tender_recommendations('pour_vous', 'pertinence', '{}'::text[], false, false, NULL, true, 100, 0)`)),
    });
    const withAi = await snap();
    const saved = await admin('SELECT * FROM tender_notice_ai');
    await admin('ALTER TABLE tender_notice_ai DISABLE TRIGGER ALL');
    await admin('DELETE FROM tender_notice_ai');
    const without = await snap();
    expect(JSON.stringify(withAi)).toBe(JSON.stringify(without));
    expect(JSON.stringify(withAi)).not.toMatch(/aiTrades|ia_metier|"ai_read":\{/);
    expect(withAi.aiOnly).toEqual([]);
    for (const r of saved) {
      await admin(
        `INSERT INTO tender_notice_ai (id, notice_id, source_sha256, attempts, status, model, pack_version, try_version, items, dropped, read_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)`,
        [r.id, r.notice_id, r.source_sha256, r.attempts, r.status, r.model, r.pack_version, r.try_version, JSON.stringify(r.items), r.dropped, r.read_at],
      );
    }
    await admin('ALTER TABLE tender_notice_ai ENABLE TRIGGER ALL');
  });

  it('switch on: ai_read on the summaries, the "Lu par l\'IA" filter, ia / lu le on the digest picks', async () => {
    await admin(`SELECT app.set_ai_doc_switch($1, 'marches_veille', true, NULL, NULL)`, [A.companyId]);
    const rows = await t.asUser(as(A), (q) =>
      q<{ id: string; ai_read: { status: string; ia: boolean } }>(`SELECT notice_id::text AS id, ai_read FROM app.tender_recommendations('pour_vous', 'pertinence', '{}'::text[], false, false, NULL, true, 100, 0)`),
    );
    // every row carries one of the company's trades in its reading; the lifted ones say ia
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.ai_read.status).toBe('lu');
    for (const r of rows.filter((x) => x.id === plain || x.id === lotted)) expect(r.ai_read.ia).toBe(true);
    expect(rows.map((r) => r.id)).not.toContain(elec);
    const dg = await val<{ picks: { noticeId: string; ia?: boolean; readAtLocal?: string }[] }>(as(A), 'SELECT app.marches_reco_digest() AS v');
    for (const p of dg.picks) {
      expect(typeof p.ia).toBe('boolean');
      expect(p.readAtLocal).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    }
  });
});

describe('J-7 / J-2 re-read of followed notices (0698)', () => {
  it('due only for followed open notices; overwrites what the page gives, keeps what it misses; a failure is flagged', async () => {
    const d6 = await notice('rr7', { object: 'Travaux de construction du dispensaire', deadline: new Date(Date.now() + 6 * 86_400_000).toISOString() });
    const d1 = await notice('rr2', { object: 'Travaux de voirie urbaine', deadline: new Date(Date.now() + 1 * 86_400_000 + 3_600_000).toISOString() });
    await notice('rr-notfollowed', { object: 'Travaux non suivis', deadline: new Date(Date.now() + 3 * 86_400_000).toISOString() });
    for (const id of [d6, d1]) {
      await admin(
        `INSERT INTO tenders (company_id, reference, buyer_name, object, nature, stage, submission_deadline, created_by, notice_id)
         VALUES ($1, 'T-' || left($2::text, 8), 'Commune', 'objet', 'travaux', 'etude', now() + interval '5 days', $3, $2::uuid)`,
        [A.companyId, id, A.userIds.owner],
      );
    }
    await admin('GRANT app_notice_importer TO erp_notice_reader'); // only to call as the importer role below
    const due = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_notice_importer');
      return q<{ key: string; stage: number }>('SELECT key, stage FROM app.notice_reread_due(50)');
    });
    await admin('REVOKE app_notice_importer FROM erp_notice_reader');
    const keyOf = async (id: string) => (await admin<{ k: string }>(`SELECT portal_org || '/' || portal_ref AS k FROM tender_notices WHERE id = $1`, [id]))[0]!.k;
    expect(due).toEqual(expect.arrayContaining([{ key: await keyOf(d1), stage: 2 }, { key: await keyOf(d6), stage: 7 }]));
    expect(due.map((x) => x.key)).not.toContain(await keyOf(ID['rr-notfollowed']!));
    const run = (await admin<{ id: string }>('SELECT app.notice_import_begin()::text AS id'))[0]!.id;
    const [o6, r6] = (await keyOf(d6)).split('/');
    const [o1, r1] = (await keyOf(d1)).split('/');
    const [oN, rN] = (await keyOf(ID['rr-notfollowed']!)).split('/');
    const res = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_notice_importer');
      return (await q<{ v: unknown }>('SELECT app.notice_import_reread($1, $2::jsonb) AS v', [run, JSON.stringify([
        { org: o6, ref: r6, stage: 7, submission_deadline_local: '2026-12-20T10:00', object: 'Travaux de construction du dispensaire (additif n°1)' },
        { org: o1, ref: r1, stage: 2, failed: true },
        // Fable S5: a notice nobody follows is never touched, even when the importer sends it
        { org: oN, ref: rN, stage: 7, object: 'Travaux réécrits par erreur' },
      ])]))[0]!.v;
    });
    expect(res).toEqual({ reread: 2, changed: 1 });
    const n6 = (await admin<{ dl: string; object: string; place: string; stage: number; reread: boolean }>(
      `SELECT app.casablanca_local(submission_deadline) AS dl, object, place, reread_stage AS stage, reread_at IS NOT NULL AS reread FROM tender_notices WHERE id = $1`, [d6]))[0]!;
    expect(n6).toEqual({ dl: '2026-12-20T10:00', object: 'Travaux de construction du dispensaire (additif n°1)', place: 'Agadir', stage: 7, reread: true });
    const n1 = (await admin<{ stage: number; failed: boolean; reread: boolean }>(`SELECT reread_stage AS stage, reread_failed_at IS NOT NULL AS failed, reread_at IS NOT NULL AS reread FROM tender_notices WHERE id = $1`, [d1]))[0]!;
    expect(n1).toEqual({ stage: 2, failed: true, reread: false });
    expect((await admin<{ object: string; stage: number }>('SELECT object, reread_stage AS stage FROM tender_notices WHERE id = $1', [ID['rr-notfollowed']]))[0]).toEqual({ object: 'Travaux non suivis', stage: 0 });
  });
});

describe('Casablanca time (UTC+0 since 2026-09-20)', () => {
  it('a deadline typed after 2026-09-20 is stored at UTC+0; the worker check passes', async () => {
    const v = (await admin<{ a: string; b: string }>(
      `SELECT to_char(app._casablanca_ts('2026-12-01T10:00') AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS a,
              to_char(app._casablanca_ts('2026-09-01T10:00') AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS b`,
    ))[0]!;
    expect(v.a).toBe('2026-12-01 10:00');
    expect(v.b).toBe('2026-09-01 09:00');
    expect((await admin<{ ok: boolean }>('SELECT notice_reader.tz_ok() AS ok'))[0]!.ok).toBe(true);
  });
});
