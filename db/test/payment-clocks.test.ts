// 0134 (MP3b): the payment clock of a public décompte and the moratory interest estimate —
// hand-checked 25 304 c over the quarter change, a quarter without a rate -> NULL, service fait
// deemed on the 31st day, suspensions, private contracts (no clock, no interest), rights and the
// company wall. Rates are made-up test values (350 / 360 bp), not published ones.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { approveInvoiceText, postInvoice } from './fixtures/invoicing.js';
import { approveTerms, createContract, priceLines, runDecompte, seedContractsCo, type ContractsCo } from './fixtures/contracts.js';

let t: TestDb;
let A: ContractsCo;
let B: ContractsCo;

interface Delay {
  under_decree: boolean;
  filed_on: string | null;
  service_fait_on: string | null;
  service_fait_deemed: boolean | null;
  due_on: string | null;
  suspended_days: number;
  paid_on: string | null;
  days_late: number | null;
  base: string | null;
  interest: string | null;
  missing_quarters: string[];
}
const delay = async (d: string, who = A.as('checker')): Promise<Delay> =>
  (
    await t.asUser(who, (q) =>
      q<Delay>(
        `SELECT under_decree, filed_on::text, service_fait_on::text, service_fait_deemed, due_on::text, suspended_days, paid_on::text,
                days_late, base_centimes::text AS base, interest_centimes::text AS interest, missing_quarters
           FROM app.payment_delay($1)`,
        [d],
      ),
    )
  )[0]!;
const clock = (d: string, fields: object, who = A.as('ventes')) =>
  A.call(who, 'SELECT app.payment_clock_save($1, $2::jsonb)', [d, JSON.stringify(fields)]);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedContractsCo(t, 'MP3P A');
  B = await seedContractsCo(t, 'MP3P B');
  await t.asAdmin(async (q) => {
    await q(`SELECT app.admin_set_moratory_rate('2026-Q1', 350, 'test value')`);
    await q(`SELECT app.admin_set_moratory_rate('2026-Q2', 360, 'test value')`);
  });
});

afterAll(async () => {
  await t.db.close();
});

describe('interest (hand-checked)', () => {
  it('base 8 640 000, due 2026-03-20, paid 2026-04-19: 11 days at 350 bp = 9 113 + 19 days at 360 bp = 16 191 -> 25 304', async () => {
    const r = await t.asAdmin((q) =>
      q<{ i: string; m: string[] }>(`SELECT interest_centimes::text AS i, missing_quarters AS m FROM app._moratory_interest(8640000, '2026-03-20', '2026-04-19')`),
    );
    expect(r[0]).toEqual({ i: '25304', m: [] });
  });

  it('a quarter without a rate -> interest NULL and the quarter named; nothing late -> 0', async () => {
    const r = await t.asAdmin((q) =>
      q<{ i: string | null; m: string[] }>(`SELECT interest_centimes::text AS i, missing_quarters AS m FROM app._moratory_interest(8640000, '2026-06-20', '2026-07-10')`),
    );
    expect(r[0]).toEqual({ i: null, m: ['2026-Q3'] });
    const z = await t.asAdmin((q) => q<{ i: string }>(`SELECT interest_centimes::text AS i FROM app._moratory_interest(100, '2026-03-20', '2026-03-20')`));
    expect(z[0]!.i).toBe('0');
  });
});

describe('the clock of D1 on M-001 (end to end)', () => {
  let D = '';
  let inv = '';

  beforeAll(async () => {
    const K = await createContract(t, A, { number: 'M-001' });
    const L = await priceLines(t, K);
    await approveTerms(t, A, K);
    const r = await runDecompte(t, A, K, { [L.l1]: 400, [L.l2]: 50 });
    D = r.id;
    inv = r.invoice!;
  });

  it('no clock yet: due unknown, no interest; base = period TTC - period retenue = 8 640 000', async () => {
    expect(await delay(D)).toMatchObject({ under_decree: true, due_on: null, interest: null, base: '8640000' });
  });

  it('filed 2025-12-19, service fait not typed -> deemed 2026-01-19 (31st day), due 2026-03-20', async () => {
    await clock(D, { filed_on: '2025-12-19' });
    expect(await delay(D)).toMatchObject({ service_fait_on: '2026-01-19', service_fait_deemed: true, due_on: '2026-03-20', paid_on: null });
  });

  it('invoice posted and paid net (TTC - retenue) on 2026-04-19 -> 30 days late, interest 25 304', async () => {
    await approveInvoiceText(t, A, inv);
    await postInvoice(t, A.as('office'), inv);
    // 8 000 000 alone does not cover the net 8 640 000: not paid yet.
    const pay = (amount: number, on: string) =>
      A.call(
        A.as('admin'),
        `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, $2, $3::date, '{}'::jsonb, NULL, $4::jsonb, NULL, NULL)`,
        [A.p.customer, amount, on, JSON.stringify([{ document_id: inv, amount_centimes: amount }])],
      );
    await pay(8_000_000, '2026-04-10');
    expect((await delay(D)).paid_on).toBeNull();
    await pay(640_000, '2026-04-19');
    expect(await delay(D)).toMatchObject({ paid_on: '2026-04-19', days_late: 30, base: '8640000', interest: '25304', missing_quarters: [] });
    const list = await t.asUser(A.as('checker'), (q) =>
      q<{ contract_number: string; interest: string }>(
        'SELECT contract_number, interest_centimes::text AS interest FROM app.public_payments() WHERE decompte_id = $1',
        [D],
      ),
    );
    expect(list).toEqual([{ contract_number: 'M-001', interest: '25304' }]);
  });

  it('a suspension starting before the due date moves it (03-01 -> 03-11: +10 -> 03-30); one after it does not', async () => {
    await clock(D, {
      suspensions: [
        { from_on: '2026-03-01', to_on: '2026-03-11', reason: 'Pièce manquante (lettre recommandée)' },
        { from_on: '2026-04-05', to_on: '2026-04-08', reason: 'Après l’échéance' },
      ],
    });
    // Late 2026-03-31 (1 day, 350 bp: 828) + 19 days in Q2 (16 191) = 17 019.
    expect(await delay(D)).toMatchObject({ due_on: '2026-03-30', suspended_days: 10, days_late: 20, interest: '17019' });
    // A typed service fait wins over the deemed one.
    await clock(D, { service_fait_on: '2026-01-09', suspensions: [] });
    expect(await delay(D)).toMatchObject({ service_fait_on: '2026-01-09', service_fait_deemed: false, due_on: '2026-03-10', days_late: 40 });
  });

  it('machine checks: service fait before filing / future dates -> invalid_date; a reason is required', async () => {
    await expect(clock(D, { filed_on: '2026-02-01', service_fait_on: '2026-01-01' })).rejects.toThrow('invalid_date');
    await expect(clock(D, { filed_on: '2099-01-01' })).rejects.toThrow('invalid_date');
    await expect(clock(D, { suspensions: [{ from_on: '2026-03-01' }] })).rejects.toThrow('invalid_event');
  });

  it('LOW 8: overlapping suspensions -> invalid_date (touching ones pass)', async () => {
    await expect(
      clock(D, {
        suspensions: [
          { from_on: '2026-03-01', to_on: '2026-03-11', reason: 'A' },
          { from_on: '2026-03-10', to_on: '2026-03-12', reason: 'B' },
        ],
      }),
    ).rejects.toThrow('invalid_date');
    await expect(clock(D, { suspensions: [{ from_on: '2026-03-01', reason: 'A' }, { from_on: '2026-03-05', to_on: '2026-03-06', reason: 'B' }] })).rejects.toThrow(
      'invalid_date',
    );
    await clock(D, { suspensions: [{ from_on: '2026-03-01', to_on: '2026-03-11', reason: 'A' }, { from_on: '2026-03-11', to_on: '2026-03-12', reason: 'B' }] });
    expect((await delay(D)).suspended_days).toBe(11);
    await clock(D, { suspensions: [] });
  });

  it('rights: checker reads but cannot set the clock; no contracts.view -> forbidden_role; B -> not_found', async () => {
    await expect(clock(D, { filed_on: '2025-12-19' }, A.as('checker'))).rejects.toThrow('forbidden_role');
    await expect(delay(D, A.as('achats'))).rejects.toThrow('forbidden_role');
    await expect(A.call(A.as('achats'), 'SELECT * FROM app.public_payments()')).rejects.toThrow('forbidden_role');
    await expect(delay(D, B.as('owner'))).rejects.toThrow('not_found');
    await expect(clock(D, { filed_on: '2025-12-19' }, B.as('owner'))).rejects.toThrow('not_found');
    expect(await t.asUser(B.as('owner'), (q) => q('SELECT * FROM app.public_payments()'))).toEqual([]);
    expect(await t.asUser(B.as('owner'), (q) => q('SELECT id FROM payment_clocks'))).toEqual([]);
  });
});

describe('missing rate, private contracts, the rate table', () => {
  it('a clock running into a quarter without a rate -> interest NULL + missing quarters', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    await approveTerms(t, A, K);
    const r = await runDecompte(t, A, K, { [L.l1]: 10 });
    await clock(r.id, { filed_on: '2026-03-01', service_fait_on: '2026-03-02' });
    // Due 2026-05-01, not paid: late until today (after 2026-11-19 -> Q3 has no rate).
    const d = await delay(r.id);
    expect(d.due_on).toBe('2026-05-01');
    expect(d.interest).toBeNull();
    expect(d.missing_quarters).toContain('2026-Q3');
  });

  it('LOW 9: only an invoiced décompte has a clock (invalid_transition)', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    const r = await runDecompte(t, A, K, { [L.l1]: 10 }, { invoice: false });
    await expect(clock(r.id, { filed_on: '2026-03-01' })).rejects.toThrow('invalid_transition');
  });

  it('private contract: no clock (invalid_event), due = the invoice due date, no interest', async () => {
    const K = await createContract(t, A, { client_kind: 'private', term_set: 'travaux_ccag_t_2016' });
    const L = await priceLines(t, K);
    await approveTerms(t, A, K);
    const r = await runDecompte(t, A, K, { [L.l1]: 10 });
    await expect(clock(r.id, { filed_on: '2026-03-01' })).rejects.toThrow('invalid_event');
    expect(await delay(r.id)).toMatchObject({ under_decree: false, due_on: '2026-05-14', interest: null });
    const n = await t.asAdmin((q) => q<{ d: string }>(`SELECT description AS d FROM invoice_lines WHERE invoice_id = $1`, [r.invoice]));
    expect(n[0]!.d.startsWith('Situation n° 1 — marché ')).toBe(true);
  });

  it('moratory_rates: readable by any member, never written by app_user; the admin function is not granted', async () => {
    const rows = await t.asUser(A.as('worker'), (q) => q<{ quarter: string }>('SELECT quarter FROM moratory_rates ORDER BY quarter'));
    expect(rows.map((r) => r.quarter)).toEqual(['2026-Q1', '2026-Q2']);
    await expect(t.asUser(A.as('owner'), (q) => q(`INSERT INTO moratory_rates (quarter, rate_bp) VALUES ('2026-Q3', 1)`))).rejects.toThrow(
      /permission denied/,
    );
    await expect(t.asUser(A.as('owner'), (q) => q(`SELECT app.admin_set_moratory_rate('2026-Q3', 1, NULL)`))).rejects.toThrow(/permission denied/);
    await expect(t.asAdmin((q) => q(`SELECT app.admin_set_moratory_rate('2026-Q5', 1, NULL)`))).rejects.toThrow('invalid_input');
  });
});

// #103 / 1141 (Fable money review): paying a released retenue de garantie never moves "paid on" of the
// décompte net. Was: max(paid_on) of all allocations -> 06-10 / 82 days / 69 617, then 06-20 / 92 / 78 138.
describe('#103: a released retenue paid later keeps the clock on the day the net was paid', () => {
  const pay = (inv: string, amount: number, on: string) =>
    A.call(
      A.as('admin'),
      `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, $2, $3::date, '{}'::jsonb, NULL, $4::jsonb, NULL, NULL)`,
      [A.p.customer, amount, on, JSON.stringify([{ document_id: inv, amount_centimes: amount }])],
    );
  const release = async (inv: string, on: string) => {
    const hb = (
      await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM invoice_holdbacks WHERE invoice_id = $1 AND kind = 'retenue_garantie'`, [inv]))
    )[0]!.id;
    await A.call(A.as('owner'), 'SELECT app.release_holdback_once($1, $2, $3::date)', [crypto.randomUUID(), hb, on]);
  };
  const listed = async (d: string) =>
    (
      await t.asUser(A.as('checker'), (q) =>
        q<{ paid_on: string; days_late: number; interest: string }>(
          'SELECT paid_on::text, days_late, interest_centimes::text AS interest FROM app.public_payments() WHERE decompte_id = $1',
          [d],
        ),
      )
    )[0];
  const settled = { paid_on: '2026-04-19', days_late: 30, base: '8640000', interest: '25304' };

  it('one décompte: net 8 640 000 paid 04-19 (30 days, 25 304); retenue released 05-01, 500 000 paid 06-10, 460 000 paid 06-20 -> still 04-19 / 30 / 25 304', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    await approveTerms(t, A, K);
    const r = await runDecompte(t, A, K, { [L.l1]: 400, [L.l2]: 50 });
    await clock(r.id, { filed_on: '2025-12-19' });
    await approveInvoiceText(t, A, r.invoice!);
    await postInvoice(t, A.as('office'), r.invoice!);
    await pay(r.invoice!, 8_640_000, '2026-04-19');
    expect(await delay(r.id)).toMatchObject({ due_on: '2026-03-20', ...settled });
    await release(r.invoice!, '2026-05-01');
    expect(await delay(r.id)).toMatchObject(settled);
    await pay(r.invoice!, 500_000, '2026-06-10');
    expect(await delay(r.id)).toMatchObject(settled);
    await pay(r.invoice!, 460_000, '2026-06-20');
    expect(await delay(r.id)).toMatchObject(settled);
    expect(await listed(r.id)).toEqual({ paid_on: '2026-04-19', days_late: 30, interest: '25304' });
  });

  it('two décomptes: D1 as above, D2 net 16 524 000 (18 000 000 - 1 476 000) paid 05-10; D1 retenue paid later moves neither', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    await approveTerms(t, A, K);
    const d1 = await runDecompte(t, A, K, { [L.l1]: 400, [L.l2]: 50 });
    await clock(d1.id, { filed_on: '2025-12-19' });
    await approveInvoiceText(t, A, d1.invoice!);
    await postInvoice(t, A.as('office'), d1.invoice!);
    // D2 cumulative L1 400 + L2 175 = 23 000 000 HT -> period 15 000 000 HT / 18 000 000 TTC, retenue capped
    // at 7 % of 34 800 000 = 2 436 000 cumulative -> 1 476 000 this period
    const d2 = await runDecompte(t, A, K, { [L.l1]: 400, [L.l2]: 175 }, { periodTo: '2026-03-31' });
    const hb2 = await t.asAdmin((q) =>
      q<{ a: string }>(`SELECT amount_centimes::text AS a FROM invoice_holdbacks WHERE invoice_id = $1 AND kind = 'retenue_garantie'`, [d2.invoice]),
    );
    expect(hb2).toEqual([{ a: '1476000' }]);
    await approveInvoiceText(t, A, d2.invoice!);
    await postInvoice(t, A.as('office'), d2.invoice!);
    await pay(d1.invoice!, 8_640_000, '2026-04-19');
    await pay(d2.invoice!, 16_524_000, '2026-05-10');
    expect(await delay(d1.id)).toMatchObject(settled);
    expect((await delay(d2.id)).paid_on).toBe('2026-05-10');
    await release(d1.invoice!, '2026-05-01');
    await pay(d1.invoice!, 500_000, '2026-06-10');
    await pay(d1.invoice!, 460_000, '2026-06-20');
    expect(await delay(d1.id)).toMatchObject(settled);
    expect((await delay(d2.id)).paid_on).toBe('2026-05-10');
    expect(await listed(d1.id)).toEqual({ paid_on: '2026-04-19', days_late: 30, interest: '25304' });
  });
});

describe('Ali 2026-11-19: paid = the real net (TTC - retenue - penalty - advance)', () => {
  it('D1 with a 10-day penalty: net 9 600 000 - 960 000 - 348 000 = 8 292 000 received -> paid', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    await approveTerms(t, A, K);
    const r = await runDecompte(t, A, K, { [L.l1]: 400, [L.l2]: 50 }, { fields: { penalty_days_ours: 10 } });
    const hb = await t.asAdmin((q) =>
      q<{ kind: string; a: string }>('SELECT kind, amount_centimes::text AS a FROM invoice_holdbacks WHERE invoice_id = $1 ORDER BY kind', [r.invoice]),
    );
    expect(hb).toEqual([
      { kind: 'penalite', a: '348000' },
      { kind: 'retenue_garantie', a: '960000' },
    ]);
    await clock(r.id, { filed_on: '2026-03-01' });
    await approveInvoiceText(t, A, r.invoice!);
    await postInvoice(t, A.as('office'), r.invoice!);
    await A.call(
      A.as('admin'),
      `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, $2, $3::date, '{}'::jsonb, NULL, $4::jsonb, NULL, NULL)`,
      [A.p.customer, 8_292_000, '2026-04-02', JSON.stringify([{ document_id: r.invoice, amount_centimes: 8_292_000 }])],
    );
    expect((await delay(r.id)).paid_on).toBe('2026-04-02');
  });
});

describe('issue #104: app.public_payments exposes invoice_number and invoice_date without sales.view', () => {
  it('returns posted display_number and invoice_date for both public and private contracts to a contracts.view-only user', async () => {
    const contractsOnly = await t.asAdmin(async (q) => {
      const roleId = (
        await q<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, 'Contracts Only') RETURNING id::text AS id`, [
          A.co.companyId,
        ])
      )[0]!.id;
      await q(
        `INSERT INTO role_permissions (company_id, role_id, permission_code)
         VALUES ($1, $2, 'contracts.view'), ($1, $2, 'contracts.manage')`,
        [A.co.companyId, roleId],
      );
      const userId = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Contracts Only DB') RETURNING id::text AS id`))[0]!.id;
      await q(`INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [A.co.companyId, userId, roleId]);
      return { userId, companyId: A.co.companyId };
    });

    const Kpriv = await createContract(t, A, { number: 'P-104', client_kind: 'private', term_set: 'travaux_ccag_t_2016' });
    const Lpriv = await priceLines(t, Kpriv);
    await approveTerms(t, A, Kpriv);
    const rPriv = await runDecompte(t, A, Kpriv, { [Lpriv.l1]: 20 });
    await approveInvoiceText(t, A, rPriv.invoice!);
    await postInvoice(t, A.as('office'), rPriv.invoice!);

    const Kpub = await createContract(t, A, { number: 'M-104' });
    const Lpub = await priceLines(t, Kpub);
    await approveTerms(t, A, Kpub);
    const rPub = await runDecompte(t, A, Kpub, { [Lpub.l1]: 30 });
    await clock(rPub.id, { filed_on: '2026-03-16' });
    await approveInvoiceText(t, A, rPub.invoice!);
    await postInvoice(t, A.as('office'), rPub.invoice!);

    const sql = `SELECT decompte_id::text, invoice_number, invoice_date::text
                   FROM app.public_payments()
                  WHERE decompte_id = ANY ($1::uuid[])
                  ORDER BY contract_number`;
    const ids = [rPriv.id, rPub.id];
    const ownerRows = await t.asUser(A.as('owner'), (q) =>
      q<{ decompte_id: string; invoice_number: string | null; invoice_date: string | null }>(sql, [ids]),
    );
    const customRows = await t.asUser(contractsOnly, (q) =>
      q<{ decompte_id: string; invoice_number: string | null; invoice_date: string | null }>(sql, [ids]),
    );

    expect(ownerRows).toHaveLength(2);
    expect(ownerRows.every((r) => r.invoice_number !== null && r.invoice_date === '2026-03-15')).toBe(true);
    expect(customRows).toEqual(ownerRows);

    // Company isolation: company B sees neither row.
    expect(await t.asUser(B.as('owner'), (q) => q(sql, [ids]))).toEqual([]);
  });
});
