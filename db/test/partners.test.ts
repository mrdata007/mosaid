// Plan 3 Task 6: customers, suppliers, company legal details, VAT rates and the Checker gate (D6).
// A change to a partner's legal fields (legal_name, ice, tax_id, address, city, is_company) or to
// any company legal column bumps its revision and opens a `waiting` text check; approval is per
// revision. The ICE shape (15 digits) lives only in app.is_valid_ice [Verify]. No VAT rate is
// seeded; 2000 bp is a TEST value only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
});

afterAll(async () => {
  await t.db.close();
});

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });

async function one<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<T>(sql, params));
  return rows[0]!;
}

const createCustomer = async (c: UserCtx, name: string, photo: string, legal: object = {}): Promise<string> =>
  (await one<{ id: string }>(c, 'SELECT app.create_customer($1, $2, $3::jsonb)::text AS id', [name, photo, JSON.stringify(legal)])).id;

const updateCustomer = (c: UserCtx, id: string, fields: object): Promise<unknown> =>
  t.asUser(c, (q) => q('SELECT app.update_customer($1, $2::jsonb)', [id, JSON.stringify(fields)]));

const status = async (c: UserCtx, type: string, id: string): Promise<string> =>
  (await one<{ s: string }>(c, 'SELECT app.text_check_status($1, $2) AS s', [type, id])).s;

interface CheckRow {
  id: string;
  rev: number;
  status: string;
  snapshot: Record<string, unknown>;
  requested_by: string;
  decided_by: string | null;
}
async function checks(type: string, id: string): Promise<CheckRow[]> {
  return t.asAdmin((q) =>
    q<CheckRow>(
      `SELECT id::text, subject_rev AS rev, status::text, snapshot, requested_by::text, decided_by::text
         FROM text_checks WHERE subject_type = $1 AND subject_id = $2 ORDER BY subject_rev`,
      [type, id],
    ),
  );
}

async function rev(table: string, id: string): Promise<number> {
  const rows = await t.asAdmin((q) => q<{ r: number }>(`SELECT legal_rev AS r FROM ${table} WHERE id = $1`, [id]));
  return rows[0]!.r;
}

const decide = (c: UserCtx, check: string, approve: boolean, note: string | null = null): Promise<unknown> =>
  t.asUser(c, (q) => q('SELECT app.decide_text_check($1, $2, $3)', [check, approve, note]));

describe('customers: create, ICE, duplicates', () => {
  let cafe: string;

  it("create_customer('Café Atlas', photo, legal) -> legal_rev 1, one waiting check with the legal keys", async () => {
    cafe = await createCustomer(as(A, 'office'), 'Café Atlas', 'test/c1.jpg', { legal_name: 'Café Atlas SARL', ice: '001234567000089' });
    expect(await rev('customers', cafe)).toBe(1);
    const cs = await checks('customer', cafe);
    expect(cs.length).toBe(1);
    expect(cs[0]).toMatchObject({ rev: 1, status: 'waiting', requested_by: A.userIds.office, decided_by: null });
    // 0197: + trade_register (RC), its court city, professional_tax (patente)
    expect(Object.keys(cs[0]!.snapshot).sort()).toEqual(
      ['address', 'city', 'ice', 'is_company', 'legal_name', 'professional_tax', 'tax_id', 'trade_register', 'trade_register_city'],
    );
    expect(cs[0]!.snapshot).toMatchObject({ legal_name: 'Café Atlas SARL', ice: '001234567000089', is_company: true });
    expect(await status(as(A, 'office'), 'customer', cafe)).toBe('waiting');
  });

  it("ICE '12345' -> invalid_ice; blank photo -> invalid_event; same ICE in A -> duplicate_partner; in B -> fine", async () => {
    await expect(createCustomer(as(A, 'office'), 'X', 'test/x.jpg', { ice: '12345' })).rejects.toThrow('invalid_ice');
    await expect(createCustomer(as(A, 'office'), 'X', 'test/x.jpg', { ice: '00123456700008A' })).rejects.toThrow('invalid_ice');
    await expect(createCustomer(as(A, 'office'), 'X', '  ')).rejects.toThrow('invalid_event');
    await expect(createCustomer(as(A, 'office'), ' ', 'test/x.jpg')).rejects.toThrow('invalid_event');
    await expect(createCustomer(as(A, 'office'), 'X', 'test/x.jpg', { ice: '001234567000089' })).rejects.toThrow('duplicate_partner');
    await expect(updateCustomer(as(A, 'office'), await createCustomer(as(A, 'office'), 'Y', 'test/y.jpg'), { ice: '001234567000089' })).rejects.toThrow(
      'duplicate_partner',
    );
    const inB = await createCustomer(as(B, 'office'), 'Café Atlas', 'test/c1.jpg', { ice: '001234567000089' });
    expect(inB).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('unknown key or wrong type in the jsonb -> invalid_event', async () => {
    await expect(createCustomer(as(A, 'office'), 'Z', 'test/z.jpg', { colour: 'red' })).rejects.toThrow('invalid_event');
    await expect(createCustomer(as(A, 'office'), 'Z', 'test/z.jpg', { legal_name: 12 })).rejects.toThrow('invalid_event');
    await expect(createCustomer(as(A, 'office'), 'Z', 'test/z.jpg', { is_company: 'yes' })).rejects.toThrow('invalid_event');
    await expect(createCustomer(as(A, 'office'), 'Z', 'test/z.jpg', { payment_terms_days: 1.5 })).rejects.toThrow('invalid_event');
    await expect(updateCustomer(as(A, 'office'), cafe, { name: null })).rejects.toThrow('invalid_event');
  });

  it('checker approves -> approved; phone change keeps rev 1 approved; legal_name change -> rev 2 waiting, rev 1 row kept', async () => {
    const [c1] = await checks('customer', cafe);
    await decide(as(A, 'checker'), c1!.id, true, 'ok');
    expect(await status(as(A, 'office'), 'customer', cafe)).toBe('approved');

    await updateCustomer(as(A, 'office'), cafe, { phone: '0522000000', payment_terms_days: 60, name: 'Café Atlas Maarif' });
    expect(await rev('customers', cafe)).toBe(1);
    expect(await status(as(A, 'office'), 'customer', cafe)).toBe('approved');

    await updateCustomer(as(A, 'office'), cafe, { legal_name: 'Café Atlas SA' });
    expect(await rev('customers', cafe)).toBe(2);
    expect(await status(as(A, 'office'), 'customer', cafe)).toBe('waiting');
    const cs = await checks('customer', cafe);
    expect(cs.map((c) => [c.rev, c.status])).toEqual([
      [1, 'approved'],
      [2, 'waiting'],
    ]);
    expect(cs[0]!.decided_by).toBe(A.userIds.checker);
    expect(cs[1]!.snapshot.legal_name).toBe('Café Atlas SA');
  });

  it('two legal edits before a decision -> first superseded, exactly one waiting; deciding a decided check -> already_decided', async () => {
    await updateCustomer(as(A, 'office'), cafe, { city: 'Casablanca' });
    const cs = await checks('customer', cafe);
    expect(cs.map((c) => [c.rev, c.status])).toEqual([
      [1, 'approved'],
      [2, 'superseded'],
      [3, 'waiting'],
    ]);
    await expect(decide(as(A, 'checker'), cs[1]!.id, true)).rejects.toThrow('already_decided');
    await expect(decide(as(A, 'checker'), cs[0]!.id, false)).rejects.toThrow('already_decided');
    await decide(as(A, 'checker'), cs[2]!.id, false, 'adresse incomplète');
    expect(await status(as(A, 'office'), 'customer', cafe)).toBe('rejected');
  });

  it("office decide -> forbidden_role; worker sees 0 customers; B's checker on A's check -> not_found", async () => {
    const [c1] = await checks('customer', cafe);
    await expect(decide(as(A, 'office'), c1!.id, true)).rejects.toThrow('forbidden_role');
    expect((await t.asUser(as(A, 'worker'), (q) => q('SELECT id FROM customers'))).length).toBe(0);
    expect((await t.asUser(as(A, 'office'), (q) => q('SELECT id FROM customers'))).length).toBeGreaterThan(0);
    expect((await t.asUser(as(A, 'office'), (q) => q('SELECT id FROM text_checks'))).length).toBe(0);
    const fresh = await createCustomer(as(A, 'office'), 'Hôtel Sud', 'test/h.jpg');
    const [w] = await checks('customer', fresh);
    await expect(decide(as(B, 'checker'), w!.id, true)).rejects.toThrow('not_found');
    await expect(updateCustomer(as(B, 'office'), fresh, { phone: '1' })).rejects.toThrow('not_found');
    await expect(t.asUser(as(B, 'office'), (q) => q('SELECT app.text_check_status($1, $2)', ['customer', fresh]))).rejects.toThrow('not_found');
    // B's customers are not A's.
    const seen = await t.asUser(as(B, 'office'), (q) => q<{ id: string }>('SELECT id::text FROM customers'));
    expect(seen.map((r) => r.id)).not.toContain(fresh);
  });

  it('waiting_checks lists only waiting checks of the company; worker cannot call it', async () => {
    const waiting = await t.asUser(as(A, 'checker'), (q) =>
      q<{ subject_type: string; subject_id: string }>('SELECT subject_type, subject_id::text FROM app.waiting_checks()'),
    );
    expect(waiting.length).toBeGreaterThan(0);
    for (const w of waiting) {
      const cs = await checks(w.subject_type, w.subject_id);
      expect(cs[cs.length - 1]!.status).toBe('waiting');
    }
    expect(waiting.map((w) => w.subject_id)).not.toContain(cafe); // rejected, not waiting
    await expect(t.asUser(as(A, 'worker'), (q) => q('SELECT * FROM app.waiting_checks()'))).rejects.toThrow('forbidden_role');
  });

  it('no direct write on customers / suppliers / text_checks for app_user', async () => {
    await expect(
      t.asUser(as(A, 'owner'), (q) => q(`INSERT INTO customers (company_id, name, photo_path) VALUES ($1, 'x', 'x')`, [A.companyId])),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as(A, 'owner'), (q) => q(`UPDATE customers SET legal_rev = 9`))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as(A, 'owner'), (q) => q(`UPDATE text_checks SET status = 'approved'`))).rejects.toThrow(/permission denied/);
  });
});

describe('suppliers', () => {
  it('same rules: rev 1 + waiting check; ICE checks; legal edit bumps; worker sees none', async () => {
    const s = (await one<{ id: string }>(as(A, 'admin'), `SELECT app.create_supplier('Bois du Nord', 'test/s.jpg', '{"ice":"002345678000012"}')::text AS id`)).id;
    expect(await rev('suppliers', s)).toBe(1);
    expect((await checks('supplier', s)).map((c) => c.status)).toEqual(['waiting']);
    await expect(t.asUser(as(A, 'admin'), (q) => q(`SELECT app.create_supplier('X', 'x.jpg', '{"ice":"1"}')`))).rejects.toThrow('invalid_ice');
    await expect(
      t.asUser(as(A, 'admin'), (q) => q(`SELECT app.create_supplier('X', 'x.jpg', '{"ice":"002345678000012"}')`)),
    ).rejects.toThrow('duplicate_partner');
    // A customer and a supplier may share an ICE (the same firm both buys and sells).
    await createCustomer(as(A, 'office'), 'Bois du Nord', 'test/s.jpg', { ice: '002345678000012' });
    await t.asUser(as(A, 'admin'), (q) => q(`SELECT app.update_supplier($1, '{"tax_id":"1234567"}')`, [s]) /* 0197: IF digits only */);
    expect(await rev('suppliers', s)).toBe(2);
    expect(await status(as(A, 'admin'), 'supplier', s)).toBe('waiting');
    expect((await t.asUser(as(A, 'worker'), (q) => q('SELECT id FROM suppliers'))).length).toBe(0);
    await expect(t.asUser(as(A, 'checker'), (q) => q(`SELECT app.create_supplier('X', 'x.jpg')`))).rejects.toThrow('forbidden_role');
  });
});

describe('company legal details', () => {
  it('office -> forbidden_role; owner -> revision 1 then 2, each waiting; readable by every member', async () => {
    await expect(
      t.asUser(as(A, 'office'), (q) => q(`SELECT app.set_company_legal_details('{"legal_name":"Atelier A SARL"}')`)),
    ).rejects.toThrow('forbidden_role');
    const r1 = await one<{ r: number }>(
      as(A, 'owner'),
      `SELECT app.set_company_legal_details('{"legal_name":"Atelier A SARL","ice":"003456789000034","city":"Fès"}') AS r`,
    );
    expect(r1.r).toBe(1);
    expect((await checks('company_legal', A.companyId)).map((c) => [c.rev, c.status])).toEqual([[1, 'waiting']]);
    const r2 = await one<{ r: number }>(as(A, 'owner'), `SELECT app.set_company_legal_details('{"bank_name":"Banque X"}') AS r`);
    expect(r2.r).toBe(2);
    const cs = await checks('company_legal', A.companyId);
    expect(cs.map((c) => [c.rev, c.status])).toEqual([
      [1, 'superseded'],
      [2, 'waiting'],
    ]);
    expect(cs[1]!.snapshot).toMatchObject({ legal_name: 'Atelier A SARL', ice: '003456789000034', city: 'Fès', bank_name: 'Banque X' });
    // 14 columns of 0024 + trade_register_city (0106).
    expect(Object.keys(cs[1]!.snapshot).length).toBe(15);
    // Same values again: no new revision.
    const r3 = await one<{ r: number }>(as(A, 'owner'), `SELECT app.set_company_legal_details('{"bank_name":"Banque X"}') AS r`);
    expect(r3.r).toBe(2);
    expect(await status(as(A, 'checker'), 'company_legal', A.companyId)).toBe('waiting');
    const seen = await t.asUser(as(A, 'worker'), (q) => q<{ legal_name: string }>('SELECT legal_name FROM company_legal_details'));
    expect(seen).toEqual([{ legal_name: 'Atelier A SARL' }]);
    expect((await t.asUser(as(B, 'owner'), (q) => q('SELECT 1 FROM company_legal_details'))).length).toBe(0);
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT app.set_company_legal_details('{"ice":"12"}')`))).rejects.toThrow('invalid_ice');
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT app.set_company_legal_details('{"motto":"x"}')`))).rejects.toThrow(
      'invalid_event',
    );
  });
});

describe('VAT rates', () => {
  const MOROCCO = [
    { rate_bp: 0, label: 'Exonéré (0 %)', active: true },
    // 0653: 7 % and 14 % kept for 2025 history but inactive (only 0 / 10 / 20 % from 2026)
    { rate_bp: 700, label: 'TVA 7 %', active: false },
    { rate_bp: 1000, label: 'TVA 10 %', active: true },
    { rate_bp: 1400, label: 'TVA 14 %', active: false },
    { rate_bp: 2000, label: 'TVA 20 %', active: true },
  ];
  const ratesOf = (u: ReturnType<typeof as>) =>
    t.asUser(u, (q) => q<{ rate_bp: number; label: string; active: boolean }>('SELECT rate_bp, label, active FROM vat_rates ORDER BY rate_bp'));

  it('0217: a new company starts with the five Moroccan rates, only its own', async () => {
    const C = await seedCompany(t, 'Atelier C');
    expect(await ratesOf(as(C, 'worker'))).toEqual(MOROCCO);
    expect((await t.asAdmin((q) => q('SELECT id FROM vat_rates WHERE company_id = $1', [C.companyId]))).length).toBe(5);
    // A rate of C never shows in A (RLS) and A's own list is unchanged by C's creation.
    expect((await ratesOf(as(A, 'worker'))).length).toBe((await t.asAdmin((q) => q('SELECT id FROM vat_rates WHERE company_id = $1', [A.companyId]))).length);
  });

  it('set_vat_rate: same rate updates it (no second row); 10001 / -1 -> invalid_amount; long or control label -> invalid_event; office -> forbidden_role', async () => {
    const C = await seedCompany(t, 'Atelier C2');
    const owner = as(C, 'owner');
    await t.asUser(owner, (q) => q(`SELECT app.set_vat_rate(2000, 'test', false)`));
    // 0653: from 2026 a rate outside 0 / 10 / 20 % is saved inactive only (5,5 % active -> vat_rate_retired)
    await expect(t.asUser(owner, (q) => q(`SELECT app.set_vat_rate(550, ' TVA 5,5 % ')`))).rejects.toThrow('vat_rate_retired');
    await t.asUser(owner, (q) => q(`SELECT app.set_vat_rate(550, ' TVA 5,5 % ', false)`));
    const rows = await ratesOf(as(C, 'worker'));
    expect(rows.length).toBe(6);
    expect(rows.find((r) => r.rate_bp === 2000)).toEqual({ rate_bp: 2000, label: 'test', active: false });
    expect(rows.find((r) => r.rate_bp === 550)).toEqual({ rate_bp: 550, label: 'TVA 5,5 %', active: false });
    // Blank label = none.
    await t.asUser(owner, (q) => q(`SELECT app.set_vat_rate(550, '   ', false)`));
    expect((await ratesOf(owner)).find((r) => r.rate_bp === 550)?.label).toBeNull();
    await expect(t.asUser(owner, (q) => q(`SELECT app.set_vat_rate(10001, 'x')`))).rejects.toThrow('invalid_amount');
    await expect(t.asUser(owner, (q) => q(`SELECT app.set_vat_rate(-1, 'x')`))).rejects.toThrow('invalid_amount');
    await expect(t.asUser(owner, (q) => q(`SELECT app.set_vat_rate(900, $1)`, ['x'.repeat(61)]))).rejects.toThrow('invalid_event');
    await expect(t.asUser(owner, (q) => q(`SELECT app.set_vat_rate(900, $1)`, ['a\nb']))).rejects.toThrow('invalid_event');
    await t.asUser(owner, (q) => q(`SELECT app.set_vat_rate(900, $1, false)`, ['x'.repeat(60)]));
    await expect(t.asUser(as(C, 'office'), (q) => q(`SELECT app.set_vat_rate(1000, 'x')`))).rejects.toThrow('forbidden_role');
    // Nobody can delete a rate (no DELETE grant; no function).
    await expect(t.asUser(owner, (q) => q(`DELETE FROM vat_rates WHERE rate_bp = 2000`))).rejects.toThrow();
  });

  it('0217 back-fill: a company with no rate gets the five; one with rates is left as it is', async () => {
    const E = await seedCompany(t, 'Atelier E');
    const F = await seedCompany(t, 'Atelier F');
    await t.asAdmin((q) => q('DELETE FROM vat_rates WHERE company_id = ANY($1::uuid[])', [[E.companyId, F.companyId]]));
    await t.asAdmin((q) => q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 2000, 'à la main')`, [F.companyId]));
    // The migration's back-fill statement, as written in 0217.
    await t.asAdmin((q) =>
      q(`SELECT app._seed_vat_rates(c.id) FROM public.companies c WHERE NOT EXISTS (SELECT 1 FROM public.vat_rates v WHERE v.company_id = c.id)`),
    );
    expect(await ratesOf(as(E, 'worker'))).toEqual(MOROCCO);
    expect(await ratesOf(as(F, 'worker'))).toEqual([{ rate_bp: 2000, label: 'à la main', active: true }]);
  });

  it('0217 grants: seed functions owned by app_owner and granted to nobody; set_vat_rate to app_user', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ name: string; owner: string; users: boolean }>(
        `SELECT p.proname AS name, pg_get_userbyid(p.proowner) AS owner, has_function_privilege('app_user', p.oid, 'EXECUTE') AS users
           FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace
            AND p.proname IN ('_seed_vat_rates', '_seed_vat_rates_on_company', 'set_vat_rate', 'create_vat_rate', 'save_vat_rate', '_vat_2026_test_company_rates') ORDER BY 1`,
      ),
    );
    expect(rows).toEqual([
      { name: '_seed_vat_rates', owner: 'app_owner', users: false },
      { name: '_seed_vat_rates_on_company', owner: 'app_owner', users: false },
      { name: '_vat_2026_test_company_rates', owner: 'app_owner', users: false },
      { name: 'create_vat_rate', owner: 'app_owner', users: true },
      { name: 'save_vat_rate', owner: 'app_owner', users: true },
      { name: 'set_vat_rate', owner: 'app_owner', users: true },
    ]);
  });
});

describe('ICE shape: one home', () => {
  it('app.is_valid_ice: 15 digits only [Verify]', async () => {
    const r = await one<Record<string, boolean>>(
      as(A, 'worker'),
      `SELECT app.is_valid_ice('001234567000089') AS ok, app.is_valid_ice('12345') AS short,
              app.is_valid_ice('0012345670000890') AS long, app.is_valid_ice('00123456700008A') AS letter,
              coalesce(app.is_valid_ice(NULL), false) AS nul`,
    );
    expect(r).toEqual({ ok: true, short: false, long: false, letter: false, nul: false });
  });
});

describe('audit', () => {
  it('customer create, legal update and the decision are audited', async () => {
    const office = as(A, 'office');
    const c = await createCustomer(office, 'Riad Bleu', 'test/r.jpg', { legal_name: 'Riad Bleu SARL' });
    await updateCustomer(office, c, { legal_name: 'Riad Bleu SA' });
    const [, w] = await checks('customer', c);
    await decide(as(A, 'checker'), w!.id, true);
    const audit = (table: string, row: string) =>
      t.asUser(as(A, 'owner'), (q) =>
        q<{ action: string; user_id: string; new_row: Record<string, unknown> }>(
          'SELECT action, user_id::text, new_row FROM audit_log WHERE table_name = $1 AND row_id = $2 ORDER BY id',
          [table, row],
        ),
      );
    const cr = await audit('customers', c);
    expect(cr.map((r) => r.action)).toEqual(['insert', 'update']);
    expect(cr[1]!.new_row.legal_name).toBe('Riad Bleu SA');
    const dr = await audit('text_checks', w!.id);
    expect(dr.map((r) => [r.action, r.user_id])).toEqual([
      ['insert', A.userIds.office],
      ['update', A.userIds.checker],
    ]);
  });
});

describe('seedPartners', () => {
  it('one approved customer, one supplier, approved company legal details, rate 2000 among the seeded ones', async () => {
    const D = await seedCompany(t, 'Atelier D');
    const p = await seedPartners(t, D);
    const office = as(D, 'office');
    expect(await status(office, 'customer', p.customer)).toBe('approved');
    expect(await status(office, 'company_legal', D.companyId)).toBe('approved');
    expect((await t.asUser(office, (q) => q('SELECT id FROM suppliers'))).length).toBe(1);
    expect((await t.asUser(office, (q) => q<{ rate_bp: number }>('SELECT rate_bp FROM vat_rates ORDER BY rate_bp'))).map((r) => r.rate_bp)).toEqual([0, 700, 1000, 1400, 2000]);
  });
});

describe('supplier tax certificate dates', () => {
  it('expires on the six-month anniversary, clipping to the end of the target month', async () => {
    const values = await t.asAdmin((q) => q(`
      SELECT (SELECT status FROM app.supplier_tax_certificate('2025-08-31', '2026-02-27')) AS before,
             (SELECT status FROM app.supplier_tax_certificate('2025-08-31', '2026-02-28')) AS anniversary,
             (SELECT status FROM app.supplier_tax_certificate('2025-08-31', '2026-03-01')) AS after,
             (SELECT status FROM app.supplier_tax_certificate('2023-08-31', '2024-02-28')) AS leap_before,
             (SELECT status FROM app.supplier_tax_certificate('2023-08-31', '2024-02-29')) AS leap_anniversary,
             (SELECT status FROM app.supplier_tax_certificate(NULL, '2026-02-28')) AS missing
    `));
    expect(values).toEqual([{ before: 'valid', anniversary: 'expired', after: 'expired', leap_before: 'valid', leap_anniversary: 'expired', missing: 'missing' }]);
  });

  it('from an issue on 1 January 2027 a certificate lasts 90 days; an older one keeps six months (1611)', async () => {
    const at = async (issued: string | null, today: string | null) =>
      (await t.asAdmin((q) => q<{ expires_on: string | null; status: string }>(
        'SELECT expires_on::text, status FROM app.supplier_tax_certificate($1::date, $2::date)', [issued, today])))[0];
    for (const [issued, expires, lastValidDay] of [
      ['2026-12-31', '2027-06-30', '2027-06-29'], // the date of issue decides, not the payment in 2027
      ['2027-01-01', '2027-04-01', '2027-03-31'],
      ['2027-12-15', '2028-03-14', '2028-03-13'], // crosses the year and 29 February 2028
    ]) {
      expect(await at(issued!, issued!)).toEqual({ expires_on: expires, status: 'valid' });
      expect(await at(issued!, lastValidDay!)).toEqual({ expires_on: expires, status: 'valid' });
      expect(await at(issued!, expires!)).toEqual({ expires_on: expires, status: 'expired' });
    }
    expect(await at(null, '2027-02-01')).toEqual({ expires_on: null, status: 'missing' });
    expect(await at('2027-02-01', null)).toEqual({ expires_on: '2027-05-02', status: 'missing' });
    expect(await at('2027-02-02', '2027-02-01')).toEqual({ expires_on: '2027-05-03', status: 'missing' });
    expect(await at('2026-12-31', '2026-12-30')).toEqual({ expires_on: '2027-06-30', status: 'missing' });
  });

  it('1611 leaves the function as it was for its callers: owner, grants, volatility, search_path', async () => {
    const rows = await t.asAdmin((q) => q(`
      SELECT p.proowner::regrole::text AS owner, p.provolatile::text AS volatility, p.prosecdef AS definer, p.proconfig AS config,
             has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user,
             EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS everyone
        FROM pg_proc p WHERE p.oid = 'app.supplier_tax_certificate(date,date)'::regprocedure`));
    expect(rows).toEqual([{ owner: 'app_owner', volatility: 'i', definer: false, config: ['search_path=pg_catalog'], app_user: true, everyone: false }]);
  });

  it('allows suppliers only, keeps certificate changes out of the Checker revision, and rejects invalid SQL dates', async () => {
    const c = as(A, 'owner');
    const create = (date: string) => one<{ id: string }>(c,
      "SELECT app.create_supplier('Fournisseur test', 'test/photo', jsonb_build_object('tax_certificate_date', $1::text))::text AS id", [date]);
    const { id } = await create('2025-02-28');
    expect(await checks('supplier', id)).toHaveLength(1);
    const update = (date: string | null) => one(c,
      "SELECT app.update_supplier($1, jsonb_build_object('tax_certificate_date', $2::text, 'tax_certificate_change', 'correction'))", [id, date]);
    await update('2025-03-01');
    expect(await rev('suppliers', id)).toBe(1);
    expect((await checks('supplier', id))[0]!.snapshot).not.toHaveProperty('tax_certificate_date');
    await expect(update('2025-02-29')).rejects.toThrow(/invalid_event/);
    await expect(update('9999-01-01')).rejects.toThrow(/invalid_event/);
    await expect(createCustomer(c, 'Client test', 'test/photo', { tax_certificate_date: '2025-03-01' })).rejects.toThrow(/invalid_event/);
    expect(await one(c, "SELECT to_char(tax_certificate_date, 'YYYY-MM-DD') AS date FROM suppliers WHERE id = $1", [id])).toEqual({ date: '2025-03-01' });
    await update(null);
    expect(await one(c, 'SELECT tax_certificate_date AS date FROM suppliers WHERE id = $1', [id])).toEqual({ date: null });
  });
});
