// 0135: public tender notices (plan §6.10 MI1). The shared notices table (no company column), the
// importer's role locked out of every company table, dedupe on the portal key and on reference + buyer
// (spacing / case / accents), strict re-checks of what the importer sends, the follow (one tender per
// company and notice, replay-safe, pasted-link tender linked instead of a duplicate), rights and the
// company wall. Invented notices only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
const user = <R>(c: UserCtx, sql: string, params: unknown[] = []) => t.asUser(c, (q) => q<R & Record<string, unknown>>(sql, params));
/** As the importer's role, in one transaction. */
const importer = <R>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    return q<R & Record<string, unknown>>(sql, params);
  });

const future = (days: number, hm = '10:00') => {
  const d = new Date(Date.now() + days * 86_400_000);
  return `${d.toISOString().slice(0, 10)}T${hm}`;
};

function notice(ref: string, over: Record<string, unknown> = {}) {
  return {
    org: 'cmsale',
    ref,
    procedure: 'aoo',
    nature: 'travaux',
    reference: `${ref}/2026`,
    object: `Construction d'une école ${ref}`,
    buyer_name: 'Commune de Salé',
    place: 'Salé',
    estimate_centimes: 140_400_000,
    caution_centimes: 2_000_000,
    qualification_text: 'Secteur A, qualification A2, classe 3',
    submission_deadline_local: future(20),
    site_visit_local: future(10, '09:30'),
    opening_local: future(20, '10:30'),
    ...over,
  };
}

async function run(): Promise<string> {
  return (await importer<{ v: string }>('SELECT app.notice_import_begin()::text AS v'))[0]!.v;
}
async function publish(runId: string, list: unknown[]): Promise<{ new: number; known: number }> {
  return (await importer<{ v: { new: number; known: number } }>('SELECT app.notice_import_publish($1, $2::jsonb) AS v', [runId, JSON.stringify(list)]))[0]!.v;
}
async function noticeId(ref: string): Promise<string> {
  return (await admin<{ id: string }>('SELECT id::text AS id FROM tender_notices WHERE portal_ref = $1', [ref]))[0]!.id;
}
const follow = (c: UserCtx, id: string, nature: string | null = null, event: string = crypto.randomUUID()) =>
  user<{ tender_id: string; created: boolean }>(c, 'SELECT tender_id::text AS tender_id, created FROM app.tender_create_from_notice_once($1, $2, $3)', [
    event,
    id,
    nature,
  ]).then((r) => r[0]!);

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
}

let R1: string;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP A');
  B = await seedCompany(t, 'BTP B');
  await seedPartners(t, A);
  R1 = await run();
  await publish(R1, [
    notice('1001'),
    notice('1002', { estimate_centimes: null, place: null }),
    notice('1003', { reference: null, object: null }),
    notice('1004', { nature: null }),
    notice('1005', { submission_deadline_local: '2020-01-10T10:00' }),
  ]);
});
afterAll(async () => {
  await t.db.close();
});

describe('the importer role sees no company data', () => {
  const companyTables = ['companies', 'users', 'memberships', 'tenders', 'customers', 'invoices', 'drive_documents', 'employees', 'items'];
  for (const tb of companyTables) {
    it(`cannot SELECT ${tb}`, async () => {
      expect(await code(importer(`SELECT 1 FROM public.${tb} LIMIT 1`))).toMatch(/permission denied/);
    });
  }

  it('cannot read or write the notice tables directly, only through its functions', async () => {
    expect(await code(importer('SELECT 1 FROM public.tender_notices LIMIT 1'))).toMatch(/permission denied/);
    expect(await code(importer(`INSERT INTO public.notice_import_runs DEFAULT VALUES`))).toMatch(/permission denied/);
    expect(await code(importer(`UPDATE public.tender_notices SET object = 'x'`))).toMatch(/permission denied/);
  });

  it('cannot call a company function (business ops refuse the role)', async () => {
    expect(await code(importer(`SELECT app.tender_create_once(gen_random_uuid(), '{}'::jsonb)`))).toMatch(/permission denied/);
    expect(await code(importer('SELECT * FROM app.tender_notices_status()'))).toMatch(/permission denied/);
  });

  it('holds no table privilege anywhere and no BYPASSRLS', async () => {
    const r = await admin<{ n: number; bypass: boolean }>(
      `SELECT (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname IN ('public', 'app', 'auth') AND c.relkind IN ('r', 'p', 'v', 'm')
                  AND has_table_privilege('app_notice_importer', c.oid, 'SELECT,INSERT,UPDATE,DELETE')) AS n,
              (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'app_notice_importer') AS bypass`,
    );
    expect(r[0]).toEqual({ n: 0, bypass: false });
  });

  it('executes exactly the five import functions among the definer functions (a new one forgetting its PUBLIC revoke fails here)', async () => {
    const r = await admin<{ f: string }>(
      `SELECT p.proname AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('app', 'auth', 'public') AND p.prosecdef AND has_function_privilege('app_notice_importer', p.oid, 'EXECUTE')
        ORDER BY 1`,
    );
    // + the refresh pass (0218)
    expect(r.map((x) => x.f)).toEqual([
      'notice_import_begin',
      'notice_import_end',
      'notice_import_history',
      'notice_import_publish',
      'notice_import_refresh',
      // + the J-7 / J-2 re-read of followed notices (0698)
      'notice_import_reread',
      'notice_known',
      'notice_refresh_due',
      'notice_reread_due',
    ]);
  });

  it('app_user cannot call the import functions', async () => {
    expect(await code(user(as(A, 'owner'), 'SELECT app.notice_import_begin()'))).toMatch(/permission denied/);
    expect(await code(user(as(A, 'owner'), `SELECT app.notice_import_publish(gen_random_uuid(), '[]')`))).toMatch(/permission denied/);
    expect(await code(user(as(A, 'owner'), `SELECT app.notice_import_refresh(gen_random_uuid(), '[]')`))).toMatch(/permission denied/);
    expect(await code(user(as(A, 'owner'), `SELECT * FROM app.notice_refresh_due(10)`))).toMatch(/permission denied/);
  });
});

describe('publish: strict re-checks, status and dedupe', () => {
  it('builds the official link from the key and computes the status', async () => {
    const rows = await admin<{ portal_ref: string; parse_status: string; missing_fields: string[]; official_url: string }>(
      `SELECT portal_ref, parse_status, missing_fields, official_url FROM tender_notices ORDER BY portal_ref`,
    );
    expect(rows.map((r) => [r.portal_ref, r.parse_status])).toEqual([
      ['1001', 'ok'],
      ['1002', 'partiel'],
      ['1003', 'illisible'],
      ['1004', 'ok'],
      ['1005', 'ok'],
    ]);
    expect(rows[0]!.official_url).toBe(
      'https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=1001&orgAcronyme=cmsale',
    );
    expect(rows[1]!.missing_fields.sort()).toEqual(['estimate', 'place']);
    expect(rows[3]!.missing_fields).toEqual(['nature']);
  });

  it('a second sighting changes nothing (same key; same reference + buyer with other spacing / case / accents)', async () => {
    const before = await admin<{ object: string }>(`SELECT object FROM tender_notices WHERE portal_ref = '1001'`);
    const r2 = await run();
    expect(
      await publish(r2, [
        notice('1001', { object: 'Changed object' }),
        notice('2001', { reference: ' 1001 / 2026 ', buyer_name: 'COMMUNE DE SALE' }),
        notice('2002', { reference: '1001-2026', buyer_name: 'Commune  de  Salé' }),
        notice('2003', { reference: '1001/2026', buyer_name: 'Commune de Rabat' }),
      ]),
    ).toEqual({ new: 1, known: 3 });
    expect(await admin(`SELECT object FROM tender_notices WHERE portal_ref = '1001'`)).toEqual(before);
    expect((await admin<{ n: number }>(`SELECT count(*)::int AS n FROM tender_notices WHERE portal_ref IN ('2001', '2002')`))[0]!.n).toBe(0);
    await importer('SELECT app.notice_import_end($1, 5, 0, 0, NULL)', [r2]);
  });

  it('bad values are dropped and listed missing, never stored or guessed', async () => {
    const r3 = await run();
    await publish(r3, [
      notice('3001', {
        procedure: 'nimporte',
        nature: 'autre',
        estimate_centimes: -5,
        caution_centimes: 1.5,
        submission_deadline_local: '2026-02-30T10:00',
        site_visit_local: '12/12/2026',
        place: 'x'.repeat(201),
        qualification_text: 'ligne\u0007bip',
        buyer_name: '<b>Commune</b>',
      }),
    ]);
    const r = (
      await admin<Record<string, unknown>>(
        `SELECT procedure, nature, estimate_centimes, caution_centimes, submission_deadline, site_visit_at, place, qualification_text,
                buyer_name, parse_status, missing_fields FROM tender_notices WHERE portal_ref = '3001'`,
      )
    )[0]!;
    expect(r).toMatchObject({
      procedure: null,
      nature: null,
      estimate_centimes: null,
      caution_centimes: null,
      submission_deadline: null,
      site_visit_at: null,
      place: null,
      qualification_text: null,
      // Stored as plain text (the web shows it as text, never as HTML).
      buyer_name: '<b>Commune</b>',
      parse_status: 'partiel',
    });
    await importer('SELECT app.notice_import_end($1, 1, 0, 0, NULL)', [r3]);
  });

  it('refuses a malformed key or a finished run', async () => {
    const r4 = await run();
    expect(await code(publish(r4, [{ org: 'x/../y', ref: '1' }]))).toBe('invalid_event');
    expect(await code(publish(r4, [{ org: 'cmsale', ref: '12a' }]))).toBe('invalid_event');
    await importer('SELECT app.notice_import_end($1, 0, 0, 0, NULL)', [r4]);
    expect(await code(publish(r4, [notice('4001')]))).toBe('not_found');
  });

  it('notice_known answers the keys already read', async () => {
    const r = await importer<{ v: string[] }>(`SELECT app.notice_known(ARRAY['cmsale/1001', 'cmsale/9999', 'cmsale/2003', 'cmsale/2001', 'cmsale/2002']) AS v`);
    // 2001 / 2002: the same reference + buyer as 1001 under other keys -> known (alias), never stored as notices.
    expect(r[0]!.v.sort()).toEqual(['cmsale/1001', 'cmsale/2001', 'cmsale/2002', 'cmsale/2003']);
    const a = await admin<{ alias_keys: string[]; object: string }>(`SELECT alias_keys, object FROM tender_notices WHERE portal_ref = '1001'`);
    expect(a[0]).toEqual({ alias_keys: ['cmsale/2001', 'cmsale/2002'], object: "Construction d'une école 1001" });
  });
});

describe('reading the notices', () => {
  const count = (c: UserCtx) => user<{ n: number }>(c, 'SELECT count(*)::int AS n FROM tender_notices').then((r) => r[0]!.n);

  it('any company with tenders.view reads the same shared list', async () => {
    const a = await count(as(A, 'ventes'));
    expect(a).toBeGreaterThanOrEqual(6);
    expect(await count(as(B, 'checker'))).toBe(a);
    expect(await count(as(A, 'owner'))).toBe(a);
  });

  it('a member without tenders.view reads nothing (worker, shop-style roles)', async () => {
    expect(await count(as(A, 'worker'))).toBe(0);
    expect(await count(as(A, 'magasin'))).toBe(0);
  });

  it('nobody writes a notice through app_user', async () => {
    expect(await code(user(as(A, 'owner'), `UPDATE tender_notices SET object = 'x'`))).toMatch(/permission denied/);
    expect(await code(user(as(A, 'owner'), `DELETE FROM tender_notices`))).toMatch(/permission denied/);
    expect(await code(user(as(A, 'owner'), `SELECT * FROM notice_import_runs`))).toMatch(/permission denied/);
  });

  it('status: last good run, stopped, halted after three refused nights', async () => {
    const st = () => user<{ stopped: boolean; stopped_reason: string | null; halted: boolean; good: boolean }>(
      as(A, 'checker'),
      'SELECT stopped, stopped_reason, halted, last_good_run_at IS NOT NULL AS good FROM app.tender_notices_status()',
    ).then((r) => r[0]!);
    expect(await st()).toEqual({ stopped: false, stopped_reason: null, halted: false, good: true });
    for (const reason of ['blocked', 'robots_unreadable', 'blocked']) {
      const r = await run();
      await importer('SELECT app.notice_import_end($1, 1, 0, 0, $2)', [r, reason]);
    }
    expect(await st()).toEqual({ stopped: true, stopped_reason: 'blocked', halted: true, good: true });
    expect(await code(user(as(A, 'worker'), 'SELECT * FROM app.tender_notices_status()'))).toBe('forbidden_role');
  });

  it('status: runs that share the same start time still resolve to the last one begun', async () => {
    for (const reason of ['portal_changed', 'budget_reached', 'blocked']) {
      const r = await run();
      await importer('SELECT app.notice_import_end($1, 1, 0, 0, $2)', [r, reason]);
    }
    // Same started_at on every run (what a coarse clock or one shared transaction would give).
    await admin(`UPDATE notice_import_runs SET started_at = '2026-01-01T00:00:00Z'`);
    const st = await user<{ stopped_reason: string | null }>(as(A, 'checker'), 'SELECT stopped_reason FROM app.tender_notices_status()');
    expect(st[0]!.stopped_reason).toBe('blocked');
    const h = await importer<{ v: string[] }>('SELECT app.notice_import_history(3) AS v');
    expect(h[0]!.v).toEqual(['blocked', 'budget_reached', 'portal_changed']);
  });
});

describe('following a notice (tenders.create_from_notice)', () => {
  it('copies the fields into a tender at repere with papers and the caution provisoire prepared', async () => {
    const id = await noticeId('1001');
    const r = await follow(as(A, 'ventes'), id);
    expect(r.created).toBe(true);
    const tn = (
      await user<Record<string, unknown>>(
        as(A, 'ventes'),
        `SELECT reference, buyer_name, object, nature, procedure, stage, portal_ref, portal_org, estimate_centimes::text AS estimate_centimes, caution_centimes::text AS caution_centimes, place,
                qualification_text, notice_id::text AS notice_id, app.casablanca_local(submission_deadline) AS deadline, drive_folder_id IS NOT NULL AS folder,
                (SELECT count(*)::int FROM tender_requirements q WHERE q.tender_id = t.id) AS papers,
                (SELECT status FROM guarantees g WHERE g.tender_id = t.id AND g.kind = 'provisoire') AS provisoire
           FROM tenders t WHERE id = $1`,
        [r.tender_id],
      )
    )[0]!;
    expect(tn).toMatchObject({
      reference: '1001/2026',
      buyer_name: 'Commune de Salé',
      nature: 'travaux',
      procedure: 'aoo',
      stage: 'repere',
      portal_ref: '1001',
      portal_org: 'cmsale',
      estimate_centimes: '140400000',
      caution_centimes: '2000000',
      place: 'Salé',
      notice_id: id,
      folder: true,
      provisoire: 'a_constituer',
    });
    expect(Number(tn.papers)).toBeGreaterThan(0);
    expect(tn.deadline).toBe(notice('1001').submission_deadline_local);
  });

  it('follow twice (new click, other person) = the same tender, created false', async () => {
    const id = await noticeId('1001');
    const first = (await user<{ id: string }>(as(A, 'ventes'), 'SELECT id::text AS id FROM tenders WHERE notice_id = $1', [id]))[0]!.id;
    expect(await follow(as(A, 'owner'), id)).toEqual({ tender_id: first, created: false });
    expect((await user<{ n: number }>(as(A, 'owner'), 'SELECT count(*)::int AS n FROM tenders WHERE portal_ref = $1', ['1001']))[0]!.n).toBe(1);
  });

  it('the same event replayed answers the first result; other content under that event is refused', async () => {
    const id = await noticeId('1002');
    const ev = crypto.randomUUID();
    const a = await follow(as(A, 'ventes'), id, null, ev);
    expect(a.created).toBe(true);
    expect((await follow(as(A, 'ventes'), id, null, ev)).tender_id).toBe(a.tender_id);
    expect(await code(follow(as(A, 'ventes'), id, 'services', ev))).toBe('invalid_event');
  });

  it('duplicate guard on the portal reference: a tender from the pasted link is linked, not doubled', async () => {
    const id = await noticeId('2003');
    const pasted = (
      await user<{ v: string }>(as(A, 'ventes'), 'SELECT app.tender_create_once($1, $2::jsonb)::text AS v', [
        crypto.randomUUID(),
        JSON.stringify({
          reference: 'AO typed by hand',
          buyer_name: 'Commune de Rabat',
          object: 'Typed',
          nature: 'travaux',
          portal_url: 'https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=2003&orgAcronyme=cmsale',
        }),
      ])
    )[0]!.v;
    expect(await follow(as(A, 'ventes'), id)).toEqual({ tender_id: pasted, created: false });
    const t2 = (await user<{ notice_id: string; reference: string }>(as(A, 'ventes'), 'SELECT notice_id::text AS notice_id, reference FROM tenders WHERE id = $1', [pasted]))[0]!;
    // Linked; the company's own text is kept (nothing copied over it).
    expect(t2).toEqual({ notice_id: id, reference: 'AO typed by hand' });
  });

  it('refusals: unreadable notice, closed notice, no nature', async () => {
    expect(await code(follow(as(A, 'ventes'), await noticeId('1003')))).toBe('notice_unreadable');
    expect(await code(follow(as(A, 'ventes'), await noticeId('1005')))).toBe('deadline_passed');
    expect(await code(follow(as(A, 'ventes'), await noticeId('1004')))).toBe('invalid_event');
    expect((await follow(as(A, 'ventes'), await noticeId('1004'), 'fournitures')).created).toBe(true);
    expect(await code(follow(as(A, 'ventes'), crypto.randomUUID()))).toBe('not_found');
  });

  it('rights: tenders.manage to follow (checker and worker refused)', async () => {
    const id = await noticeId('1001');
    expect(await code(follow(as(A, 'checker'), id))).toBe('forbidden_role');
    expect(await code(follow(as(A, 'worker'), id))).toBe('forbidden_role');
  });

  it("company wall: B follows the same notice as its own tender; A's tender stays invisible to B", async () => {
    const id = await noticeId('1001');
    const b = await follow(as(B, 'owner'), id);
    expect(b.created).toBe(true);
    const aTender = (await admin<{ id: string }>('SELECT id::text AS id FROM tenders WHERE company_id = $1 AND notice_id = $2', [A.companyId, id]))[0]!.id;
    expect(b.tender_id).not.toBe(aTender);
    expect((await user<{ n: number }>(as(B, 'owner'), 'SELECT count(*)::int AS n FROM tenders WHERE id = $1', [aTender]))[0]!.n).toBe(0);
    expect((await user<{ n: number }>(as(B, 'owner'), 'SELECT count(*)::int AS n FROM tenders WHERE notice_id = $1', [id]))[0]!.n).toBe(1);
  });

  it('a company cannot edit the notice through its tender: editing the tender leaves the notice as read', async () => {
    const id = await noticeId('1001');
    const tid = (await user<{ id: string }>(as(A, 'ventes'), 'SELECT id::text AS id FROM tenders WHERE notice_id = $1', [id]))[0]!.id;
    await user(as(A, 'ventes'), 'SELECT app.tender_update($1, $2::jsonb)', [tid, JSON.stringify({ object: 'Corrigé par la société' })]);
    expect((await admin<{ object: string }>('SELECT object FROM tender_notices WHERE id = $1', [id]))[0]!.object).toBe("Construction d'une école 1001");
  });
});
