// 0068 (MP1): tenders — creation (Casablanca deadline, portal key, paper template, provisoire, Drive
// folder), the price schedule on the quote engine's maths (hand-checked), the owner-only cost column,
// VAT per lot and rate on the total (Verdict MP1 F1), the Checker gate and bid revisions (self-approval
// refused, F3), "Marquer déposé" refused while anything is red (lots F2, caution check F4, late entry
// F5), won / lost /
// cancel, the guarantee state machine and its amount rule, qualifications, the marches Drive root, the
// tender chatter and the company wall. Test values only (invented buyers and references).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedEstimateFixture } from './fixtures/estimate.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pA: SeededPartners;

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
const URL = 'https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=812345&orgAcronyme=X7Q';

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
const call = (c: UserCtx, sql: string, params: unknown[] = []) => t.asUser(c, (q) => q(sql, params));

const create = (c: UserCtx, fields: object, ev: string = crypto.randomUUID()) =>
  val<string>(c, 'SELECT app.tender_create_once($1, $2::jsonb)::text AS v', [ev, JSON.stringify(fields)]);
const line = (c: UserCtx, tender: string, fields: object, id: string | null = null) =>
  val<string>(c, 'SELECT app.tender_line_save($1, $2, $3::jsonb)::text AS v', [tender, id, JSON.stringify(fields)]);
const totals = (c: UserCtx, tender: string) =>
  t.asUser(c, (q) =>
    q<{ lot: string | null; ht: string; vat: string; ttc: string; n: number; unpriced: number; cost: string | null; margin: number | null }>(
      `SELECT lot_id::text AS lot, ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc, price_lines AS n,
              unpriced_lines AS unpriced, cost_centimes::text AS cost, margin_bp AS margin
         FROM app.tender_totals($1) WHERE is_total`,
      [tender],
    ),
  );
const checkState = (c: UserCtx, tender: string) => val<string>(c, 'SELECT app.tender_check_state($1) AS v', [tender]);
const stageOf = async (tender: string) => (await admin<{ s: string }>('SELECT stage AS s FROM tenders WHERE id = $1', [tender]))[0]!.s;
const reqs = (tender: string) =>
  admin<{ id: string; label: string; asked_from: string; doc_type: string | null }>(
    'SELECT id::text, label, asked_from, doc_type FROM tender_requirements WHERE tender_id = $1 ORDER BY position',
    [tender],
  );
const guarantees = (tender: string) =>
  admin<{ id: string; status: string; amount: string; lot: string | null }>(
    'SELECT id::text, status, amount_centimes::text AS amount, lot_id::text AS lot FROM guarantees WHERE tender_id = $1 ORDER BY created_at, id',
    [tender],
  );
/** A Drive document of company A in the Société root, with a doc type and an expiry. */
async function paper(docType: string | null, expiresOn: string | null, co: SeededCompany = A): Promise<string> {
  // docType null = an ordinary document (e.g. the portal's receipt).
  const r = await admin<{ id: string }>(
    `INSERT INTO drive_documents (company_id, folder_id, name, owner_id, doc_type, expires_on)
     SELECT $1, f.id, $2, $3, $4, $5::date FROM drive_folders f WHERE f.company_id = $1 AND f.system_key = 'societe'
     RETURNING id::text AS id`,
    [co.companyId, `Pièce ${crypto.randomUUID().slice(0, 8)}`, co.userIds.owner, docType, expiresOn],
  );
  return r[0]!.id;
}
/** A tender (no caution, no lot) with go, papers not applicable, one priced line and its bid check asked. */
async function ready(reference: string): Promise<string> {
  const T = await create(as(A, 'ventes'), { reference, buyer_name: 'B', object: 'O', nature: 'travaux', submission_deadline: '2030-01-01T10:00' });
  await line(as(A, 'ventes'), T, { designation: 'F', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 });
  await call(as(A, 'admin'), 'SELECT app.tender_decide_go($1, true, NULL)', [T]);
  for (const r of await reqs(T)) {
    if (r.asked_from === 'tous') await call(as(A, 'ventes'), `SELECT app.tender_requirement_save($1, $2, '{"not_applicable": true}'::jsonb)`, [T, r.id]);
  }
  await val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T]);
  return T;
}
const approveWaiting = async (tender: string) => {
  const w = await t.asUser(as(A, 'checker'), (q) =>
    q<{ id: string }>(`SELECT id::text FROM app.waiting_checks() WHERE subject_type = 'tender_bid' AND subject_id = $1`, [tender]),
  );
  expect(w).toHaveLength(1);
  await call(as(A, 'checker'), 'SELECT app.decide_text_check($1, true, NULL)', [w[0]!.id]);
};

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP A');
  B = await seedCompany(t, 'BTP B');
  pA = await seedPartners(t, A);
  await seedPartners(t, B);
});

afterAll(async () => {
  await t.db.close();
});

describe('create: Casablanca deadline, portal key, template, provisoire, Drive folder', () => {
  let T1 = '';

  it('a typed time is Casablanca wall-clock: 2026-07-01T10:00 = 09:00 UTC (+01 outside Ramadan)', async () => {
    const r = await admin<{ u: string; back: string }>(
      `SELECT to_char(app._casablanca_ts('2026-07-01T10:00') AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS u,
              app.casablanca_local(app._casablanca_ts('2026-07-01T10:00')) AS back`,
    );
    expect(r[0]).toEqual({ u: '2026-07-01 09:00', back: '2026-07-01T10:00' });
  });

  it('2026-12-15T10:00 Casablanca = 10:00 UTC (Morocco on UTC+0 since 2026-09-20, tzdata 2026c)', async () => {
    const r = await admin<{ u: string }>(`SELECT to_char(app._casablanca_ts('2026-12-15T10:00') AT TIME ZONE 'UTC', 'HH24:MI') AS u`);
    expect(r[0]!.u).toBe('10:00');
  });

  it('ventes creates; the deadline is stored as the Casablanca instant and printed back as typed; same event -> same id', async () => {
    const ev = crypto.randomUUID();
    const fields = {
      reference: '31/BG2/2030',
      buyer_name: 'Commune Test',
      object: 'Aménagement de la place centrale',
      nature: 'travaux',
      procedure: 'aoo',
      portal_url: URL,
      estimate_centimes: 75_000_000,
      caution_centimes: 1_500_000,
      submission_deadline: '2030-06-10T10:00',
      site_visit_at: '2030-05-20T09:30',
      place: 'Casablanca',
    };
    T1 = await create(as(A, 'ventes'), fields, ev);
    expect(await create(as(A, 'ventes'), fields, ev)).toBe(T1);
    const r = (
      await admin<{ same: boolean; local: string; ref: string; org: string; stage: string; rev: number; incl: boolean }>(
        `SELECT submission_deadline = ('2030-06-10 10:00'::timestamp AT TIME ZONE 'Africa/Casablanca') AS same,
                app.casablanca_local(submission_deadline) AS local,
                portal_ref AS ref, portal_org AS org, stage, bid_rev AS rev, prices_include_vat AS incl
           FROM tenders WHERE id = $1`,
        [T1],
      )
    )[0];
    expect(r).toEqual({ same: true, local: '2030-06-10T10:00', ref: '812345', org: 'X7Q', stage: 'repere', rev: 1, incl: false });
  });

  it('the travaux template (11 papers, to check) is applied; the provisoire is prepared a_constituer at the caution', async () => {
    const r = await reqs(T1);
    expect(r).toHaveLength(11);
    expect(r.filter((x) => x.asked_from === 'attributaire').map((x) => x.doc_type).sort()).toEqual([
      'attestation_cnss',
      'attestation_fiscale',
      'registre_commerce',
    ]);
    expect(await guarantees(T1)).toEqual([{ id: expect.any(String), status: 'a_constituer', amount: '1500000', lot: null }]);
    const tpl = await admin<{ n: number; checked: number }>(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE to_check)::int AS checked FROM tender_requirement_templates WHERE company_id = $1 AND nature = 'travaux'`,
      [A.companyId],
    );
    expect(tpl[0]).toEqual({ n: 11, checked: 11 });
    const others = await admin<{ n: number }>(
      `SELECT count(*)::int AS n FROM tender_requirement_templates WHERE company_id = $1 AND nature <> 'travaux'`,
      [A.companyId],
    );
    expect(others[0]!.n).toBe(21); // 0216: fournitures 10 + services 11
  });

  it('Drive: Marchés publics / 2030 / 31-BG2-2030 with nine sub-folders', async () => {
    const f = await admin<{ name: string; parent: string; root: string; subs: number }>(
      `SELECT f.name, p.name AS parent, r.system_key AS root,
              (SELECT count(*)::int FROM drive_folders s WHERE s.parent_id = f.id) AS subs
         FROM tenders t JOIN drive_folders f ON f.id = t.drive_folder_id
         JOIN drive_folders p ON p.id = f.parent_id JOIN drive_folders r ON r.id = p.parent_id
        WHERE t.id = $1`,
      [T1],
    );
    expect(f).toEqual([{ name: '31-BG2-2030', parent: '2030', root: 'marches', subs: 9 }]);
  });

  it('the same portal notice twice -> duplicate_document; a deadline in the past -> invalid_date; another host -> invalid_event', async () => {
    const base = { reference: 'X-1', buyer_name: 'Office Test', object: 'Fournitures', nature: 'fournitures' };
    await expect(create(as(A, 'ventes'), { ...base, portal_url: URL })).rejects.toThrow('duplicate_document');
    await expect(create(as(A, 'ventes'), { ...base, submission_deadline: '2020-01-01T10:00' })).rejects.toThrow('invalid_date');
    for (const u of ['https://evil.ma/marchespublics.gov.ma/', 'http://www.marchespublics.gov.ma/x', 'https://www.marchespublics.gov.ma.evil.ma/']) {
      await expect(create(as(A, 'ventes'), { ...base, portal_url: u }), u).rejects.toThrow('invalid_event');
    }
    await expect(create(as(A, 'ventes'), { ...base, submission_deadline: '2030-13-01T10:00' })).rejects.toThrow('invalid_event');
    // Company B may follow the same notice.
    expect(await create(as(B, 'owner'), { ...base, portal_url: URL })).toMatch(/[0-9a-f-]{36}/);
  });

  it('rights: tenders.manage writes (owner, admin, ventes); checker reads; achats / production / worker see nothing', async () => {
    for (const r of ['checker', 'achats', 'production', 'worker', 'finance'] as const) {
      await expect(create(as(A, r), { reference: 'R', buyer_name: 'B', object: 'O', nature: 'travaux' }), r).rejects.toThrow('forbidden_role');
    }
    expect(await create(as(A, 'admin'), { reference: 'ADM-1', buyer_name: 'B', object: 'O', nature: 'services' })).toBeTruthy();
    expect(await val<number>(as(A, 'checker'), 'SELECT count(*)::int AS v FROM tenders WHERE id = $1', [T1])).toBe(1);
    for (const r of ['achats', 'production', 'worker', 'finance'] as const) {
      expect(await val<number>(as(A, r), 'SELECT count(*)::int AS v FROM tenders', []), r).toBe(0);
      expect(await val<number>(as(A, r), 'SELECT count(*)::int AS v FROM guarantees', []), r).toBe(0);
    }
  });

  it('deadline chip: green > 14 days, neutral 8-14, orange 3-7, red <= 2, grey passed / not open', async () => {
    const chip = (sql: string, open = true) => val<string>(as(A, 'worker'), `SELECT (app.deadline_chip(${sql}, $1)).chip AS v`, [open]);
    expect(await chip(`now() + interval '20 days'`)).toBe('green');
    expect(await chip(`now() + interval '11 days'`)).toBe('neutral');
    expect(await chip(`now() + interval '5 days'`)).toBe('orange');
    expect(await chip(`now() + interval '1 day'`)).toBe('red');
    expect(await chip(`now() - interval '1 hour'`)).toBe('grey');
    expect(await chip(`now() + interval '20 days'`, false)).toBe('grey');
  });

  it('public buyer: partners.edit marks a customer; a type without the flag -> invalid_event', async () => {
    await call(as(A, 'ventes'), `SELECT app.customer_set_public_buyer($1, true, 'collectivite')`, [pA.customer]);
    expect((await admin<{ p: boolean; ty: string }>('SELECT is_public_buyer AS p, buyer_type AS ty FROM customers WHERE id = $1', [pA.customer]))[0]).toEqual({
      p: true,
      ty: 'collectivite',
    });
    await expect(call(as(A, 'ventes'), `SELECT app.customer_set_public_buyer($1, false, 'etat')`, [pA.customer])).rejects.toThrow('invalid_event');
    await expect(call(as(A, 'checker'), `SELECT app.customer_set_public_buyer($1, false, NULL)`, [pA.customer])).rejects.toThrow('forbidden_role');
  });
});

describe('price schedule: the quote engine maths (hand-checked), owner-only cost', () => {
  let T = '';
  let L1 = '';

  beforeAll(async () => {
    T = await create(as(A, 'ventes'), { reference: 'BPU-1', buyer_name: 'Agence Test', object: 'Voirie', nature: 'travaux', submission_deadline: '2030-07-01T11:00' });
  });

  it('HT tender: 12.5 x 850.50 DH at 20 % -> 10 631.25 + 2 126.25 = 12 757.50; 3 x 333.33 -> 999.99 + 200.00 = 1 199.99', async () => {
    await line(as(A, 'ventes'), T, { kind: 'section', designation: 'Terrassements' });
    L1 = await line(as(A, 'ventes'), T, { price_no: '1.1', designation: 'Déblais', unit: 'm3', quantity: 12.5, unit_price_centimes: 85050, vat_rate_bp: 2000 });
    await line(as(A, 'ventes'), T, { price_no: '1.2', designation: 'Remblais', unit: 'm3', quantity: 3, unit_price_centimes: 33333, vat_rate_bp: 2000 });
    const rows = await admin<{ ht: string | null; vat: string | null; ttc: string | null; pos: number }>(
      'SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc, position AS pos FROM tender_price_lines WHERE tender_id = $1 ORDER BY position',
      [T],
    );
    expect(rows).toEqual([
      { ht: null, vat: null, ttc: null, pos: 1 },
      { ht: '1063125', vat: '212625', ttc: '1275750', pos: 2 },
      { ht: '99999', vat: '20000', ttc: '119999', pos: 3 },
    ]);
    expect(await totals(as(A, 'checker'), T)).toEqual([
      { lot: null, ht: '1163124', vat: '232625', ttc: '1395749', n: 2, unpriced: 0, cost: null, margin: null },
    ]);
  });

  it('TTC refused: bids are HT only (no create key, the column cannot be true)', async () => {
    await expect(create(as(A, 'ventes'), { reference: 'BPU-TTC', buyer_name: 'A', object: 'X', nature: 'fournitures', prices_include_vat: true })).rejects.toThrow(
      'invalid_event',
    );
    const T2 = await create(as(A, 'ventes'), { reference: 'BPU-TTC', buyer_name: 'Agence Test', object: 'X', nature: 'fournitures' });
    await expect(admin('UPDATE tenders SET prices_include_vat = true WHERE id = $1', [T2])).rejects.toThrow(/check constraint/);
  });

  it('VAT on the total (F1): 7 lines of 1 x 10.12 DH at 20 % -> HT 70.84, VAT 14.17 (14.14 per line), TTC 85.01', async () => {
    const T7 = await create(as(A, 'ventes'), { reference: 'BPU-7', buyer_name: 'Agence Test', object: 'Fournitures', nature: 'fournitures' });
    for (let i = 1; i <= 7; i++) await line(as(A, 'ventes'), T7, { price_no: String(i), designation: `Article ${i}`, quantity: 1, unit_price_centimes: 1012, vat_rate_bp: 2000 });
    expect((await totals(as(A, 'checker'), T7))[0]).toMatchObject({ ht: '7084', vat: '1417', ttc: '8501' });
    const perLine = await admin<{ v: string }>('SELECT sum(vat_centimes)::text AS v FROM tender_price_lines WHERE tender_id = $1', [T7]);
    expect(perLine[0]!.v).toBe('1414');
  });

  it('a two-rate lot: 20 % on 10.00 and 10 % on 10.05 -> VAT 2.00 + 1.01 (half away from zero) = 3.01, by rate', async () => {
    await admin(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, 'test 10') ON CONFLICT DO NOTHING`, [A.companyId]);
    const T8 = await create(as(A, 'ventes'), { reference: 'BPU-2R', buyer_name: 'Agence Test', object: 'Mixte', nature: 'fournitures' });
    const lot = await val<string>(as(A, 'ventes'), `SELECT app.tender_lot_save($1, NULL, '{"lot_no": 1, "object": "Lot 1"}'::jsonb)::text AS v`, [T8]);
    await line(as(A, 'ventes'), T8, { lot_id: lot, designation: 'A', quantity: 1, unit_price_centimes: 1000, vat_rate_bp: 2000 });
    await line(as(A, 'ventes'), T8, { lot_id: lot, designation: 'B', quantity: 1, unit_price_centimes: 1005, vat_rate_bp: 1000 });
    const rows = await t.asUser(as(A, 'ventes'), (q) =>
      q<{ lot: string | null; tot: boolean; ht: string; vat: string; ttc: string; by: unknown }>(
        'SELECT lot_id::text AS lot, is_total AS tot, ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc, vat_by_rate AS by FROM app.tender_totals($1) ORDER BY is_total',
        [T8],
      ),
    );
    expect(rows).toEqual([
      { lot, tot: false, ht: '2005', vat: '301', ttc: '2306', by: [{ rateBp: 1000, htCentimes: 1005, vatCentimes: 101 }, { rateBp: 2000, htCentimes: 1000, vatCentimes: 200 }] },
      { lot: null, tot: true, ht: '2005', vat: '301', ttc: '2306', by: [{ rateBp: 1000, htCentimes: 1005, vatCentimes: 101 }, { rateBp: 2000, htCentimes: 1000, vatCentimes: 200 }] },
    ]);
  });

  it('a section with a price -> invalid_event; an inactive rate -> invalid_rate; a line unpriced counts as unpriced', async () => {
    await expect(line(as(A, 'ventes'), T, { kind: 'section', designation: 'S', unit_price_centimes: 1 })).rejects.toThrow('invalid_event');
    await expect(line(as(A, 'ventes'), T, { designation: 'P', quantity: 1, unit_price_centimes: 1, vat_rate_bp: 1234 })).rejects.toThrow('invalid_rate');
    const L4 = await line(as(A, 'ventes'), T, { price_no: '1.3', designation: 'Évacuation', unit: 'm3', quantity: 2 });
    expect((await totals(as(A, 'ventes'), T))[0]).toMatchObject({ n: 3, unpriced: 1 });
    await call(as(A, 'ventes'), 'SELECT app.tender_line_delete($1)', [L4]);
  });

  it('cost: ventes cannot write it (nothing saved), cannot read it; the owner writes and reads it; the margin is on HT', async () => {
    await expect(line(as(A, 'ventes'), T, { estimated_cost_centimes: 800000, designation: 'Déblais' }, L1)).rejects.toThrow('forbidden_role');
    await line(as(A, 'owner'), T, { estimated_cost_centimes: 850500 }, L1);
    for (const r of ['owner', 'ventes', 'checker'] as const) {
      await expect(call(as(A, r), 'SELECT estimated_cost_centimes FROM tender_price_lines WHERE id = $1', [L1]), r).rejects.toThrow(/permission denied/);
    }
    expect(await val<number>(as(A, 'ventes'), 'SELECT count(*)::int AS v FROM app.tender_line_costs($1)', [T])).toBe(0);
    expect(await val<number>(as(A, 'checker'), 'SELECT count(*)::int AS v FROM app.tender_line_costs($1)', [T])).toBe(0);
    expect(await val<string>(as(A, 'owner'), 'SELECT estimated_cost_centimes::text AS v FROM app.tender_line_costs($1) WHERE line_id = $2', [T, L1])).toBe('850500');
    // (1063125 - 850500) x 10000 / 1063125 = 2000 bp (the line with a cost only).
    expect((await totals(as(A, 'owner'), T))[0]).toMatchObject({ cost: '850500', margin: 2000 });
    expect((await totals(as(A, 'ventes'), T))[0]).toMatchObject({ cost: null, margin: null });
  });

  it('import: 2 lines appended at the end, all or nothing (one bad line -> nothing)', async () => {
    const before = (await admin<{ n: number }>('SELECT count(*)::int AS n FROM tender_price_lines WHERE tender_id = $1', [T]))[0]!.n;
    const n = await val<number>(as(A, 'ventes'), 'SELECT app.tender_lines_import($1, NULL, $2::jsonb) AS v', [
      T,
      JSON.stringify([
        { price_no: '2.1', designation: 'Béton', unit: 'm3', quantity: 4, unit_price_centimes: 120000, vat_rate_bp: 2000 },
        { price_no: '2.2', designation: 'Acier', unit: 'kg', quantity: 100, unit_price_centimes: 1500, vat_rate_bp: 2000 },
      ]),
    ]);
    expect(n).toBe(2);
    await expect(
      call(as(A, 'ventes'), 'SELECT app.tender_lines_import($1, NULL, $2::jsonb)', [
        T,
        JSON.stringify([{ designation: 'OK', quantity: 1 }, { designation: 'Bad', vat_rate_bp: 999 }]),
      ]),
    ).rejects.toThrow('invalid_rate');
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM tender_price_lines WHERE tender_id = $1', [T]))[0]!.n).toBe(before + 2);
  });

  it('price from the estimate (owner): cost 380000 for 10, margin 20 % -> HT 4 750.00, unit 475.00 HT; finance / ventes refused', async () => {
    const C = await seedCompany(t, 'BTP Estimate');
    const fx = await seedEstimateFixture(t, C.companyId);
    await seedPartners(t, C);
    const T3 = await create(as(C, 'owner'), { reference: 'EST-1', buyer_name: 'Commune', object: 'Mobilier', nature: 'fournitures' });
    const L = await line(as(C, 'owner'), T3, { designation: 'Chaises', product_id: fx.product, quantity: 10, vat_rate_bp: 2000 });
    for (const r of ['ventes', 'finance', 'admin'] as const) {
      await expect(call(as(C, r), 'SELECT app.tender_line_price_from_estimate($1, 2000)', [L]), r).rejects.toThrow('forbidden_role');
    }
    expect(await val<string>(as(C, 'owner'), 'SELECT app.tender_line_price_from_estimate($1, 2000)::text AS v', [L])).toBe('47500');
    expect((await totals(as(C, 'owner'), T3))[0]).toMatchObject({ ht: '475000', vat: '95000', ttc: '570000', cost: '380000', margin: 2000 });
    const L2 = await line(as(C, 'owner'), T3, { designation: 'Sans produit', quantity: 1, vat_rate_bp: 2000 });
    await expect(call(as(C, 'owner'), 'SELECT app.tender_line_price_from_estimate($1, 2000)', [L2])).rejects.toThrow('invalid_event');
  });
});

describe('Checker gate and bid revisions', () => {
  let T = '';
  let L = '';

  beforeAll(async () => {
    T = await create(as(A, 'ventes'), { reference: 'CHK-1', buyer_name: 'Région Test', object: 'Bâtiment', nature: 'travaux', submission_deadline: '2030-09-01T10:00' });
  });

  it('no priced line -> tender_not_ready; priced -> one waiting check, asked twice = same id; the Checker approves', async () => {
    await expect(val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T])).rejects.toThrow('tender_not_ready');
    L = await line(as(A, 'ventes'), T, { designation: 'Gros œuvre', unit: 'forfait', quantity: 1, unit_price_centimes: 50_000_000, vat_rate_bp: 2000 });
    const c1 = await val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T]);
    expect(await val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T])).toBe(c1);
    expect(await checkState(as(A, 'ventes'), T)).toBe('waiting');
    await approveWaiting(T);
    expect(await checkState(as(A, 'checker'), T)).toBe('approved');
    await expect(val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T])).rejects.toThrow('already_decided');
  });

  it('F3: whoever asked the check cannot approve it (admin refused); the Checker can; the owner may (flagged)', async () => {
    const T3 = await create(as(A, 'admin'), { reference: 'SELF-1', buyer_name: 'B', object: 'O', nature: 'travaux', submission_deadline: '2030-09-01T10:00' });
    await line(as(A, 'admin'), T3, { designation: 'F', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 });
    const c = await val<string>(as(A, 'admin'), 'SELECT app.tender_request_check($1)::text AS v', [T3]);
    await expect(call(as(A, 'admin'), 'SELECT app.decide_text_check($1, true, NULL)', [c])).rejects.toThrow('forbidden_role');
    await call(as(A, 'checker'), 'SELECT app.decide_text_check($1, true, NULL)', [c]);
    expect(await checkState(as(A, 'admin'), T3)).toBe('approved');
    // The owner asks and approves himself (allowed by app._owner_may_self_approve(), shown as selfApproved).
    const T4 = await create(as(A, 'owner'), { reference: 'SELF-2', buyer_name: 'B', object: 'O', nature: 'travaux', submission_deadline: '2030-09-01T10:00' });
    await line(as(A, 'owner'), T4, { designation: 'F', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 });
    const c2 = await val<string>(as(A, 'owner'), 'SELECT app.tender_request_check($1)::text AS v', [T4]);
    await call(as(A, 'owner'), 'SELECT app.decide_text_check($1, true, NULL)', [c2]);
    expect(await val<boolean>(as(A, 'owner'), `SELECT (app.text_check_get($1) ->> 'selfApproved')::boolean AS v`, [c2])).toBe(true);
    // A guarantee and a qualification row likewise.
    const q = await val<string>(as(A, 'admin'), `SELECT app.company_qualification_save(NULL, '{"sector_code": "Z"}'::jsonb)::text AS v`);
    const cq = await val<string>(as(A, 'admin'), 'SELECT app.company_qualification_request_check($1)::text AS v', [q]);
    await expect(call(as(A, 'admin'), 'SELECT app.decide_text_check($1, true, NULL)', [cq])).rejects.toThrow('forbidden_role');
  });

  it('an edited line re-opens the check (state none); a cost edit does not; a paper ticked ready does not; a paper added does', async () => {
    await line(as(A, 'owner'), T, { estimated_cost_centimes: 40_000_000 }, L);
    expect(await checkState(as(A, 'ventes'), T)).toBe('approved');
    const r = (await reqs(T)).find((x) => x.doc_type === null)!;
    await call(as(A, 'ventes'), `SELECT app.tender_requirement_save($1, $2, '{"marked_ready": true}'::jsonb)`, [T, r.id]);
    expect(await checkState(as(A, 'ventes'), T)).toBe('approved');
    await line(as(A, 'ventes'), T, { unit_price_centimes: 49_000_000 }, L);
    expect(await checkState(as(A, 'ventes'), T)).toBe('none');
    await val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T]);
    await call(as(A, 'ventes'), `SELECT app.tender_requirement_save($1, NULL, '{"envelope": "technique", "label": "Planning"}'::jsonb)`, [T]);
    expect(await checkState(as(A, 'ventes'), T)).toBe('none');
    // The waiting check of the older revision was superseded.
    expect(await val<number>(as(A, 'checker'), `SELECT count(*)::int AS v FROM app.waiting_checks() WHERE subject_id = $1`, [T])).toBe(0);
  });

  it('a header change (deadline) re-opens it; a rejected revision asked again opens a new revision', async () => {
    await val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T]);
    const w = await t.asUser(as(A, 'checker'), (q) => q<{ id: string }>(`SELECT id::text FROM app.waiting_checks() WHERE subject_id = $1`, [T]));
    await call(as(A, 'checker'), `SELECT app.decide_text_check($1, false, 'Quantité page 4')`, [w[0]!.id]);
    expect(await checkState(as(A, 'ventes'), T)).toBe('rejected');
    const again = await val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T]);
    expect(again).not.toBe(w[0]!.id);
    expect(await checkState(as(A, 'ventes'), T)).toBe('waiting');
    await call(as(A, 'ventes'), `SELECT app.tender_update($1, '{"submission_deadline": "2030-09-02T10:00"}'::jsonb)`, [T]);
    expect(await checkState(as(A, 'ventes'), T)).toBe('none');
    // A field the Checker does not check (place) is not a new revision.
    const rev = (await admin<{ r: number }>('SELECT bid_rev AS r FROM tenders WHERE id = $1', [T]))[0]!.r;
    await call(as(A, 'ventes'), `SELECT app.tender_update($1, '{"place": "Rabat"}'::jsonb)`, [T]);
    expect((await admin<{ r: number }>('SELECT bid_rev AS r FROM tenders WHERE id = $1', [T]))[0]!.r).toBe(rev);
  });
});

describe('"Marquer déposé" is refused while anything is red', () => {
  let T = '';
  let G = '';
  const submit = (c: UserCtx = as(A, 'admin')) => call(c, 'SELECT app.tender_mark_submitted($1, NULL, NULL, NULL)', [T]);
  const gState = () => val<string>(as(A, 'checker'), `SELECT app.marches_check_state('guarantee', $1) AS v`, [G]);

  beforeAll(async () => {
    T = await create(as(A, 'ventes'), {
      reference: 'DEP-1',
      buyer_name: 'Ministère Test',
      object: 'Réhabilitation',
      nature: 'travaux',
      caution_centimes: 200_000,
      submission_deadline: '2030-10-15T10:00',
    });
    await line(as(A, 'ventes'), T, { designation: 'Forfait', quantity: 1, unit_price_centimes: 10_000_000, vat_rate_bp: 2000 });
    G = (await guarantees(T))[0]!.id;
  });

  it('ventes may not mark it filed nor decide go (tenders.submit)', async () => {
    await expect(submit(as(A, 'ventes'))).rejects.toThrow('forbidden_role');
    await expect(call(as(A, 'ventes'), 'SELECT app.tender_decide_go($1, true, NULL)', [T])).rejects.toThrow('forbidden_role');
  });

  it('stage repere -> tender_not_ready; go -> preparation', async () => {
    await expect(submit()).rejects.toThrow('tender_not_ready');
    await call(as(A, 'admin'), `SELECT app.tender_decide_go($1, true, 'Marge correcte')`, [T]);
    expect(await stageOf(T)).toBe('preparation');
  });

  it('papers: missing -> red, refused; a paper expiring before the deadline -> orange, refused; valid -> green', async () => {
    await expect(submit()).rejects.toThrow('tender_not_ready');
    // Keep two "tous" papers: pouvoirs (a vault type) and the déclaration (ticked by hand); the rest not applicable.
    for (const r of await reqs(T)) {
      if (r.asked_from !== 'tous' || r.doc_type === 'pouvoirs' || r.label.startsWith('Déclaration')) continue;
      await call(as(A, 'ventes'), `SELECT app.tender_requirement_save($1, $2, '{"not_applicable": true}'::jsonb)`, [T, r.id]);
    }
    const decl = (await reqs(T)).find((r) => r.label.startsWith('Déclaration'))!;
    await call(as(A, 'ventes'), `SELECT app.tender_requirement_save($1, $2, '{"marked_ready": true}'::jsonb)`, [T, decl.id]);
    const ring = () => val<string>(as(A, 'ventes'), 'SELECT ring AS v FROM app.tender_papers(ARRAY[$1::uuid])', [T]);
    expect(await ring()).toBe('red');
    await paper('pouvoirs', '2030-10-14');
    expect(await ring()).toBe('orange');
    await expect(submit()).rejects.toThrow('tender_not_ready');
    const pouv = await paper('pouvoirs', '2030-10-15');
    expect(await ring()).toBe('green');
    // Attached explicitly, the attached document decides.
    const req = (await reqs(T)).find((r) => r.doc_type === 'pouvoirs')!;
    await call(as(A, 'ventes'), 'SELECT app.tender_requirement_attach($1, $2)', [req.id, pouv]);
    const states = await t.asUser(as(A, 'checker'), (q) =>
      q<{ state: string; name: string | null }>('SELECT state, document_name AS name FROM app.tender_requirement_states($1) WHERE requirement_id = $2', [T, req.id]),
    );
    expect(states[0]).toMatchObject({ state: 'pret', name: expect.stringMatching(/^Pièce /) });
  });

  it('caution asked but not active -> refused; the amount must match the caution or carry a reason', async () => {
    await expect(submit()).rejects.toThrow('tender_not_ready');
    const save = (fields: object) => call(as(A, 'ventes'), 'SELECT app.guarantee_save($1, $2::jsonb)', [G, JSON.stringify(fields)]);
    await expect(save({ amount_centimes: 150_000 })).rejects.toThrow('invalid_amount');
    await expect(save({ status: 'active', issued_on: '2026-11-01' })).rejects.toThrow('invalid_event');
    await save({ status: 'active', bank: 'Banque Test', reference: 'CP-778', issued_on: '2026-11-01' });
    expect((await guarantees(T))[0]).toMatchObject({ status: 'active', amount: '200000' });
  });

  it('no approved check of this revision -> check_required; then the caution check (F4): never asked, waiting, approved then edited -> check_required; approved -> filed', async () => {
    await expect(submit()).rejects.toThrow('check_required');
    await val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T]);
    await approveWaiting(T);
    // Bid approved; the active caution was never asked.
    await expect(submit()).rejects.toThrow('check_required');
    const c1 = await val<string>(as(A, 'ventes'), 'SELECT app.guarantee_request_check($1)::text AS v', [G]);
    expect(await gState()).toBe('waiting');
    await expect(submit()).rejects.toThrow('check_required');
    await call(as(A, 'checker'), 'SELECT app.decide_text_check($1, true, NULL)', [c1]);
    expect(await gState()).toBe('approved');
    // An edit after the tick re-opens it.
    await call(as(A, 'ventes'), 'SELECT app.guarantee_save($1, $2::jsonb)', [G, JSON.stringify({ reference: 'CP-779' })]);
    expect(await gState()).toBe('none');
    await expect(submit()).rejects.toThrow('check_required');
    const c2 = await val<string>(as(A, 'ventes'), 'SELECT app.guarantee_request_check($1)::text AS v', [G]);
    await call(as(A, 'checker'), 'SELECT app.decide_text_check($1, true, NULL)', [c2]);
    await submit();
    const r = (await admin<{ stage: string; rev: number; srev: number; by: string }>(
      'SELECT stage, bid_rev AS rev, submitted_rev AS srev, submitted_by::text AS by FROM tenders WHERE id = $1',
      [T],
    ))[0];
    expect(r).toEqual({ stage: 'depose', rev: r!.srev, srev: r!.rev, by: A.userIds.admin });
    await expect(line(as(A, 'ventes'), T, { designation: 'Ajout', quantity: 1 })).rejects.toThrow('already_decided');
    await expect(call(as(A, 'ventes'), `SELECT app.tender_update($1, '{"object": "Autre"}'::jsonb)`, [T])).rejects.toThrow('already_decided');
    await call(as(A, 'ventes'), `SELECT app.tender_update($1, $2::jsonb)`, [T, JSON.stringify({ responsible_user_id: A.userIds.admin })]);
    await expect(submit()).rejects.toThrow('already_decided');
  });

  it('F2: with lots, a bid lot without a price line or a line without a lot -> tender_not_ready', async () => {
    const T5 = await ready('LOTS-1');
    const lot1 = await val<string>(as(A, 'ventes'), `SELECT app.tender_lot_save($1, NULL, '{"lot_no": 1, "object": "Lot 1"}'::jsonb)::text AS v`, [T5]);
    const lot2 = await val<string>(as(A, 'ventes'), `SELECT app.tender_lot_save($1, NULL, '{"lot_no": 2, "object": "Lot 2"}'::jsonb)::text AS v`, [T5]);
    const lines = await admin<{ id: string }>('SELECT id::text FROM tender_price_lines WHERE tender_id = $1', [T5]);
    await line(as(A, 'ventes'), T5, { lot_id: lot1 }, lines[0]!.id);
    const ready5 = () => admin<{ r: boolean }>('SELECT app._tender_lines_ready($1) AS r', [T5]);
    expect((await ready5())[0]!.r).toBe(false); // lot 2 has no line
    const L2 = await line(as(A, 'ventes'), T5, { lot_id: lot2, designation: 'L2', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 });
    expect((await ready5())[0]!.r).toBe(true);
    await line(as(A, 'ventes'), T5, { designation: 'Sans lot', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 });
    expect((await ready5())[0]!.r).toBe(false); // a line without a lot
    await expect(val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T5])).rejects.toThrow('tender_not_ready');
    // Two bid lots, lines on one only -> refused; a lot not bid needs none.
    const loose = (await admin<{ id: string }>(`SELECT id::text FROM tender_price_lines WHERE tender_id = $1 AND lot_id IS NULL`, [T5]))[0]!.id;
    await call(as(A, 'ventes'), 'SELECT app.tender_line_delete($1)', [loose]);
    await call(as(A, 'ventes'), 'SELECT app.tender_line_delete($1)', [L2]);
    expect((await ready5())[0]!.r).toBe(false);
    await call(as(A, 'ventes'), `SELECT app.tender_lot_save($1, $2, '{"we_bid": false}'::jsonb)`, [T5, lot2]);
    expect((await ready5())[0]!.r).toBe(true);
  });

  it('F5: after the deadline, null time / no note / no receipt / a time after the deadline -> deadline_passed; all three -> filed, flagged, one chatter line', async () => {
    const T9 = await ready('LATE-1');
    await approveWaiting(T9);
    await admin(`UPDATE tenders SET submission_deadline = now() - interval '1 hour' WHERE id = $1`, [T9]);
    const local = (await admin<{ l: string }>(`SELECT app.casablanca_local(now() - interval '2 hours') AS l`))[0]!.l;
    const after = (await admin<{ l: string }>(`SELECT app.casablanca_local(now() - interval '30 minutes') AS l`))[0]!.l;
    const receipt = await paper(null, null);
    const sub = (at: string | null, note: string | null, rec: string | null) =>
      call(as(A, 'admin'), 'SELECT app.tender_mark_submitted($1, $2, $3, $4)', [T9, at, note, rec]);
    await expect(sub(null, 'Déposé à 09:50, saisi plus tard', receipt)).rejects.toThrow('deadline_passed');
    await expect(sub(local, null, receipt)).rejects.toThrow('deadline_passed');
    await expect(sub(local, 'en retard', receipt)).rejects.toThrow('deadline_passed');
    await expect(sub(local, 'Déposé à temps, saisi plus tard', null)).rejects.toThrow('deadline_passed');
    await expect(sub(after, 'Déposé à temps, saisi plus tard', receipt)).rejects.toThrow('deadline_passed');
    await expect(val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T9])).rejects.toThrow('deadline_passed');
    await sub(local, 'Déposé à temps, saisi plus tard', receipt);
    const r = (await admin<{ stage: string; late: boolean; note: string; local: string }>(
      'SELECT stage, submitted_late_entry AS late, submitted_note AS note, app.casablanca_local(submitted_at) AS local FROM tenders WHERE id = $1',
      [T9],
    ))[0];
    expect(r).toEqual({ stage: 'depose', late: true, note: 'Déposé à temps, saisi plus tard', local });
    const notes = await admin<{ body: string }>(`SELECT body FROM record_notes WHERE record_type = 'tender' AND record_id = $1`, [T9]);
    expect(notes.map((n) => n.body)).toEqual(['Dépôt saisi après la date limite — Déposé à temps, saisi plus tard']);
    // Before the deadline the flag stays false (DEP-1 above).
    expect((await admin<{ late: boolean }>('SELECT submitted_late_entry AS late FROM tenders WHERE id = $1', [T]))[0]!.late).toBe(false);
  });

  it('won: lots and amount; then the provisoire stays active (released once the définitive exists, MP3a)', async () => {
    await call(as(A, 'ventes'), 'SELECT app.tender_mark_won($1, NULL, NULL)', [T]);
    const r = (await admin<{ stage: string; amt: string; rank: number }>(
      'SELECT stage, winning_amount_centimes::text AS amt, our_rank AS rank FROM tenders WHERE id = $1',
      [T],
    ))[0];
    expect(r).toEqual({ stage: 'gagne', amt: '12000000', rank: 1 });
    expect((await guarantees(T))[0]!.status).toBe('active');
    await expect(call(as(A, 'ventes'), `SELECT app.tender_mark_lost($1, 'X', NULL, NULL, NULL)`, [T])).rejects.toThrow('invalid_transition');
  });
});

describe('lost / cancelled: provisoires released, activity planned; the guarantee state machine', () => {
  let T = '';
  let G = '';
  let blocked = 0;

  beforeAll(async () => {
    T = await create(as(A, 'ventes'), { reference: 'LOST-1', buyer_name: 'Commune', object: 'Piste', nature: 'travaux', submission_deadline: '2030-11-01T10:00' });
    await call(as(A, 'ventes'), `SELECT app.tender_lot_save($1, NULL, '{"lot_no": 1, "object": "Lot 1", "caution_centimes": 50000}'::jsonb)`, [T]);
    await call(as(A, 'ventes'), `SELECT app.tender_lot_save($1, NULL, '{"lot_no": 2, "object": "Lot 2", "caution_centimes": 70000}'::jsonb)`, [T]);
    await expect(call(as(A, 'ventes'), `SELECT app.tender_lot_save($1, NULL, '{"lot_no": 2, "object": "Doublon"}'::jsonb)`, [T])).rejects.toThrow('code_taken');
  });

  it('each lot with a caution gets its provisoire; a lot not bid loses it; a second live provisoire -> duplicate_document', async () => {
    const g = await guarantees(T);
    expect(g.map((x) => x.amount).sort()).toEqual(['50000', '70000']);
    const lot2 = (await admin<{ id: string }>('SELECT id::text FROM tender_lots WHERE tender_id = $1 AND lot_no = 2', [T]))[0]!.id;
    await call(as(A, 'ventes'), `SELECT app.tender_lot_save($1, $2, '{"we_bid": false}'::jsonb)`, [T, lot2]);
    expect((await guarantees(T)).map((x) => x.amount)).toEqual(['50000']);
    G = (await guarantees(T))[0]!.id;
    const lot1 = (await guarantees(T))[0]!.lot;
    await expect(
      call(as(A, 'ventes'), 'SELECT app.guarantee_save(NULL, $1::jsonb)', [JSON.stringify({ tender_id: T, lot_id: lot1, amount_centimes: 50000 })]),
    ).rejects.toThrow('duplicate_document');
    const before = Number(await val<string>(as(A, 'checker'), 'SELECT blocked_centimes::text AS v FROM app.guarantees_blocked()'));
    await call(as(A, 'ventes'), 'SELECT app.guarantee_save($1, $2::jsonb)', [G, JSON.stringify({ status: 'active', form: 'depot', issued_on: '2026-11-10' })]);
    blocked = Number(await val<string>(as(A, 'checker'), 'SELECT blocked_centimes::text AS v FROM app.guarantees_blocked()'));
    expect(blocked - before).toBe(50000);
  });

  it('lost: active -> a_liberer and "Récupérer la caution provisoire" planned for the responsible person', async () => {
    await line(as(A, 'ventes'), T, { designation: 'F', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 });
    await admin(`UPDATE tenders SET stage = 'depose', submitted_at = now(), submitted_by = $2, submitted_rev = bid_rev WHERE id = $1`, [T, A.userIds.admin]);
    await call(as(A, 'ventes'), `SELECT app.tender_mark_lost($1, 'Entreprise Gagnante', 9500000, 2, 'Prix')`, [T]);
    expect((await guarantees(T)).map((x) => x.status)).toEqual(['a_liberer']);
    const act = await admin<{ s: string; who: string; type: string }>(
      `SELECT a.summary AS s, a.assigned_user_id::text AS who, a.record_type::text AS type FROM record_activities a WHERE a.record_id = $1`,
      [T],
    );
    expect(act).toEqual([{ s: 'Récupérer la caution provisoire', who: A.userIds.ventes, type: 'tender' }]);
    // Still tied up at the bank until it is given back.
    expect(Number(await val<string>(as(A, 'checker'), 'SELECT blocked_centimes::text AS v FROM app.guarantees_blocked()'))).toBe(blocked);
  });

  it('state machine: a_liberer -> mainlevee_demandee -> liberee; liberee cannot be called; edits refused once decided', async () => {
    await expect(call(as(A, 'ventes'), `SELECT app.guarantee_request_release($1, '2099-01-01')`, [G])).rejects.toThrow('invalid_date');
    await call(as(A, 'ventes'), 'SELECT app.guarantee_request_release($1, NULL)', [G]);
    await call(as(A, 'ventes'), 'SELECT app.guarantee_mark_released($1, NULL)', [G]);
    expect((await guarantees(T))[0]!.status).toBe('liberee');
    await expect(call(as(A, 'ventes'), 'SELECT app.guarantee_mark_called($1, NULL, NULL)', [G])).rejects.toThrow('invalid_transition');
    await expect(call(as(A, 'ventes'), `SELECT app.guarantee_save($1, '{"bank": "X"}'::jsonb)`, [G])).rejects.toThrow('already_decided');
    await expect(call(as(A, 'checker'), 'SELECT app.guarantee_request_release($1, NULL)', [G])).rejects.toThrow('forbidden_role');
  });

  it('called: active -> saisie with a date and a note; cancelled tender: a_constituer provisoire deleted', async () => {
    const T2 = await create(as(A, 'ventes'), { reference: 'CALL-1', buyer_name: 'B', object: 'O', nature: 'travaux', caution_centimes: 10000 });
    const g = (await guarantees(T2))[0]!.id;
    await call(as(A, 'ventes'), 'SELECT app.guarantee_save($1, $2::jsonb)', [g, JSON.stringify({ status: 'active', bank: 'BT', reference: 'R1', issued_on: '2026-11-01' })]);
    await call(as(A, 'ventes'), `SELECT app.guarantee_mark_called($1, NULL, 'Retrait de l''offre')`, [g]);
    expect((await guarantees(T2))[0]!.status).toBe('saisie');
    const T3 = await create(as(A, 'ventes'), { reference: 'CANC-1', buyer_name: 'B', object: 'O', nature: 'travaux', caution_centimes: 10000 });
    await call(as(A, 'ventes'), `SELECT app.tender_cancel($1, 'Infructueux')`, [T3]);
    expect(await guarantees(T3)).toEqual([]);
    expect(await stageOf(T3)).toBe('annule');
  });

  it('Checker on a guarantee: request (not while a_constituer), approve; an amount change re-opens it', async () => {
    const T4 = await create(as(A, 'ventes'), { reference: 'GCHK-1', buyer_name: 'B', object: 'O', nature: 'travaux', caution_centimes: 30000 });
    const g = (await guarantees(T4))[0]!.id;
    await expect(call(as(A, 'ventes'), 'SELECT app.guarantee_request_check($1)', [g])).rejects.toThrow('invalid_transition');
    await call(as(A, 'ventes'), 'SELECT app.guarantee_save($1, $2::jsonb)', [g, JSON.stringify({ status: 'active', bank: 'BT', reference: 'R2', issued_on: '2026-11-02' })]);
    const c = await val<string>(as(A, 'ventes'), 'SELECT app.guarantee_request_check($1)::text AS v', [g]);
    await call(as(A, 'checker'), 'SELECT app.decide_text_check($1, true, NULL)', [c]);
    expect(await val<string>(as(A, 'checker'), `SELECT app.marches_check_state('guarantee', $1) AS v`, [g])).toBe('approved');
    await call(as(A, 'ventes'), 'SELECT app.guarantee_save($1, $2::jsonb)', [g, JSON.stringify({ amount_centimes: 31000, amount_reason: 'Arrondi banque' })]);
    expect(await val<string>(as(A, 'checker'), `SELECT app.marches_check_state('guarantee', $1) AS v`, [g])).toBe('none');
  });
});

describe('qualifications (C-11), Drive marches root, chatter, company wall', () => {
  it('qualification rows: tenders.manage writes, tenders.view reads, the Checker checks; an edit re-opens', async () => {
    const q = await val<string>(as(A, 'ventes'), 'SELECT app.company_qualification_save(NULL, $1::jsonb)::text AS v', [
      JSON.stringify({ sector_code: 'A', sector_label: 'Construction', qualification_code: 'A.5', class: '3', certificate_no: 'QC-1', expires_on: '2031-01-01' }),
    ]);
    const c = await val<string>(as(A, 'ventes'), 'SELECT app.company_qualification_request_check($1)::text AS v', [q]);
    expect(await val<string>(as(A, 'checker'), `SELECT app.marches_check_state('company_qualification', $1) AS v`, [q])).toBe('waiting');
    await call(as(A, 'ventes'), `SELECT app.company_qualification_save($1, '{"class": "2"}'::jsonb)`, [q]);
    expect(await val<string>(as(A, 'checker'), `SELECT app.marches_check_state('company_qualification', $1) AS v`, [q])).toBe('none');
    expect(await val<string>(as(A, 'checker'), `SELECT status::text AS v FROM text_checks WHERE id = $1`, [c])).toBe('superseded');
    await expect(call(as(A, 'checker'), `SELECT app.company_qualification_save(NULL, '{"sector_code": "B"}'::jsonb)`)).rejects.toThrow('forbidden_role');
    expect(await val<number>(as(A, 'achats'), 'SELECT count(*)::int AS v FROM company_qualifications')).toBe(0);
  });

  it('Drive: the marches root is closed to drive.view roles without tenders.view (achats, rh), open to ventes and the Checker', async () => {
    const root = (await admin<{ id: string }>(`SELECT id::text FROM drive_folders WHERE company_id = $1 AND system_key = 'marches'`, [A.companyId]))[0]!.id;
    const sub = (await admin<{ id: string }>('SELECT f.id::text FROM tenders t JOIN drive_folders f ON f.id = t.drive_folder_id WHERE t.company_id = $1 LIMIT 1', [A.companyId]))[0]!.id;
    const level = (r: Role, f: string) => val<string>(as(A, r), 'SELECT app.drive_level($1) AS v', [f]);
    for (const f of [root, sub]) {
      expect(await level('achats', f)).toBe('none');
      expect(await level('rh', f)).toBe('none');
      expect(await level('ventes', f)).toBe('write');
      expect(await level('checker', f)).toBe('read');
      expect(await level('owner', f)).toBe('write');
    }
    // RH is unchanged (verdict D1 F2): ventes sees nothing there.
    const rh = (await admin<{ id: string }>(`SELECT id::text FROM drive_folders WHERE company_id = $1 AND system_key = 'rh'`, [A.companyId]))[0]!.id;
    expect(await level('ventes', rh)).toBe('none');
    expect(await level('rh', rh)).toBe('write');
  });

  it('chatter: a tender and a guarantee are records (tenders.view to read, chatter.post to write)', async () => {
    const T = (await admin<{ id: string }>(`SELECT id::text FROM tenders WHERE company_id = $1 AND reference = 'CHK-1'`, [A.companyId]))[0]!.id;
    await call(as(A, 'checker'), `SELECT app.chatter_require('tender', $1, false)`, [T]);
    await expect(call(as(A, 'achats'), `SELECT app.chatter_require('tender', $1, false)`, [T])).rejects.toThrow('forbidden_role');
    await call(as(A, 'ventes'), `SELECT app.post_note('tender', $1, 'Visite faite', gen_random_uuid())`, [T]);
    const G = (await admin<{ id: string }>('SELECT id::text FROM guarantees WHERE company_id = $1 LIMIT 1', [A.companyId]))[0]!.id;
    await call(as(A, 'checker'), `SELECT app.chatter_require('guarantee', $1, false)`, [G]);
    await expect(call(as(B, 'owner'), `SELECT app.chatter_require('tender', $1, false)`, [T])).rejects.toThrow('not_found');
  });

  it("company wall: B's owner reads none of A's rows and every write on A's ids -> not_found", async () => {
    const T = (await admin<{ id: string }>(`SELECT id::text FROM tenders WHERE company_id = $1 AND reference = 'CHK-1'`, [A.companyId]))[0]!.id;
    const L = (await admin<{ id: string }>('SELECT id::text FROM tender_price_lines WHERE tender_id = $1 LIMIT 1', [T]))[0]!.id;
    const R = (await reqs(T))[0]!.id;
    const G = (await admin<{ id: string }>('SELECT id::text FROM guarantees WHERE company_id = $1 LIMIT 1', [A.companyId]))[0]!.id;
    const b = as(B, 'owner');
    for (const tbl of ['tenders', 'tender_lots', 'tender_requirements', 'tender_price_lines', 'guarantees', 'company_qualifications']) {
      expect(await val<number>(b, `SELECT count(*)::int AS v FROM ${tbl} WHERE company_id = $1`, [A.companyId]), tbl).toBe(0);
    }
    const writes: [string, unknown[]][] = [
      [`SELECT app.tender_update($1, '{"place": "X"}'::jsonb)`, [T]],
      [`SELECT app.tender_set_stage($1, 'etude')`, [T]],
      [`SELECT app.tender_line_save($1, NULL, '{"designation": "X"}'::jsonb)`, [T]],
      [`SELECT app.tender_line_delete($1)`, [L]],
      [`SELECT app.tender_requirement_attach($1, NULL)`, [R]],
      [`SELECT app.guarantee_save($1, '{"bank": "X"}'::jsonb)`, [G]],
      [`SELECT app.guarantee_mark_released($1, NULL)`, [G]],
      [`SELECT app.tender_cancel($1, 'x')`, [T]],
    ];
    for (const [sql, p] of writes) await expect(call(b, sql, p), sql).rejects.toThrow('not_found');
    expect(await val<string | null>(b, 'SELECT app.tender_check_state($1) AS v', [T])).toBeNull();
    expect(await val<number>(b, 'SELECT count(*)::int AS v FROM app.tender_totals($1)', [T])).toBe(0);
    // A document of B cannot be attached on A's side, nor A's on B's.
    const docA = await paper('pouvoirs', null);
    const TB = await create(b, { reference: 'B-1', buyer_name: 'B', object: 'O', nature: 'travaux' });
    const RB = (await reqs(TB))[0]!.id;
    await expect(call(b, 'SELECT app.tender_requirement_attach($1, $2)', [RB, docA])).rejects.toThrow('not_found');
  });
});
