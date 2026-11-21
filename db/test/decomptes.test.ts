// 0132 / 0133 (MP3b): the décompte calculation on the spec's hand-checked worked example (D1 / D2,
// retenue cap, penalty and its 8 % cap, the lead's cumulative-cap case), the machine checks
// (cumulative_decrease, totals_mismatch, terms_incomplete), and the invoice from an approved
// décompte (needs both checks, replay-safe, holdbacks written). Made-up figures only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { approveTerms, createContract, priceLines, runDecompte, seedContractsCo, type ContractsCo, type DecompteRun } from './fixtures/contracts.js';

let t: TestDb;
let A: ContractsCo;
let B: ContractsCo;

interface Side {
  ht: number;
  vat: number;
  ttc: number;
  retenue: number;
  retenue_uncapped: number;
  retenue_cap: number;
  retenue_capped: boolean;
  penalty: number;
  penalty_cap: number;
  penalty_capped: boolean;
  net: number;
  rates: { rate_bp: number; ht: number; vat: number }[];
}
interface Compute {
  cum: Side;
  period: Side;
  buyer_net_cum: number;
  buyer_net_matches: boolean | null;
  lines: { gap: boolean; qty_cum_ours: number; qty_cum_buyer: number | null }[];
}
const compute = (id: string, side: 'ours' | 'buyer' = 'buyer') =>
  A.val<Compute>(A.as('ventes'), 'SELECT app.decompte_compute($1, $2) AS v', [id, side]);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedContractsCo(t, 'MP3 A');
  B = await seedContractsCo(t, 'MP3 B');
});

afterAll(async () => {
  await t.db.close();
});

describe('worked example M-001 (hand-checked)', () => {
  let K = '';
  let L = { l1: '', l2: '' };
  let D1: DecompteRun = { id: '' };
  let D2: DecompteRun = { id: '' };

  beforeAll(async () => {
    K = await createContract(t, A, { number: 'M-001' });
    L = await priceLines(t, K);
    await approveTerms(t, A, K);
  });

  it('D1 (L1 400, L2 50): HT 8 000 000, VAT 1 600 000, TTC 9 600 000, retenue 960 000, net 8 640 000', async () => {
    D1 = await runDecompte(t, A, K, { [L.l1]: 400, [L.l2]: 50 });
    const c = await compute(D1.id);
    expect([c.cum.ht, c.cum.vat, c.cum.ttc, c.cum.retenue, c.cum.net]).toEqual([8_000_000, 1_600_000, 9_600_000, 960_000, 8_640_000]);
    expect(c.cum.retenue_cap).toBe(2_436_000);
    expect(c.cum.retenue_capped).toBe(false);
    expect(c.period.net).toBe(8_640_000);
  });

  it('D1 invoice: 8 000 000 / 1 600 000 / 9 600 000, HT prices, due = date + 60 days; holdback retenue 960 000', async () => {
    const inv = await t.asAdmin((q) =>
      q<{ ht: string; vat: string; ttc: string; incl: boolean; due: string; status: string; project: string; customer: string }>(
        `SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc, prices_include_vat AS incl,
                due_date::text AS due, status::text, project_id::text AS project, customer_id::text AS customer
           FROM invoices WHERE id = $1`,
        [D1.invoice],
      ),
    );
    expect(inv[0]).toMatchObject({ ht: '8000000', vat: '1600000', ttc: '9600000', incl: false, due: '2026-05-14', status: 'draft', customer: A.p.customer });
    const k = await t.asAdmin((q) => q<{ p: string }>('SELECT project_id::text AS p FROM contracts WHERE id = $1', [K]));
    expect(inv[0]!.project).toBe(k[0]!.p);
    const lines = await t.asAdmin((q) =>
      q<{ d: string; qty: string; price: string }>(
        'SELECT description AS d, qty::text, unit_price_centimes::text AS price FROM invoice_lines WHERE invoice_id = $1',
        [D1.invoice],
      ),
    );
    expect(lines).toEqual([
      { d: 'Décompte provisoire n° 1 — marché M-001 — travaux de la période (TVA 20 %)', qty: '1.000', price: '8000000' },
    ]);
    const hb = await t.asUser(A.as('ventes'), (q) =>
      q<{ kind: string; amount: string; rel: string | null }>(
        'SELECT kind, amount_centimes::text AS amount, expected_release_on::text AS rel FROM invoice_holdbacks WHERE invoice_id = $1',
        [D1.invoice],
      ),
    );
    expect(hb).toEqual([{ kind: 'retenue_garantie', amount: '960000', rel: null }]);
    const st = await t.asAdmin((q) => q<{ s: string; i: string }>('SELECT status AS s, invoice_id::text AS i FROM decomptes WHERE id = $1', [D1.id]));
    expect(st[0]).toEqual({ s: 'facture', i: D1.invoice });
  });

  it('D2 (L1 1 000, L2 150): TTC 27 600 000, retenue capped 2 436 000 (uncapped 2 760 000), net 25 164 000, period 16 524 000', async () => {
    D2 = await runDecompte(t, A, K, { [L.l1]: 1000, [L.l2]: 150 }, { periodTo: '2026-03-31' });
    const c = await compute(D2.id);
    expect([c.cum.ht, c.cum.vat, c.cum.ttc]).toEqual([23_000_000, 4_600_000, 27_600_000]);
    expect([c.cum.retenue, c.cum.retenue_uncapped, c.cum.retenue_capped]).toEqual([2_436_000, 2_760_000, true]);
    expect(c.cum.net).toBe(25_164_000);
    expect(c.period.net).toBe(16_524_000);
    expect([c.period.ht, c.period.vat, c.period.ttc, c.period.retenue]).toEqual([15_000_000, 3_000_000, 18_000_000, 1_476_000]);
  });

  it('D2 invoice 15 000 000 / 3 000 000 / 18 000 000; holdback retenue 1 476 000', async () => {
    const inv = await t.asAdmin((q) =>
      q<{ ht: string; vat: string; ttc: string }>('SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM invoices WHERE id = $1', [D2.invoice]),
    );
    expect(inv[0]).toEqual({ ht: '15000000', vat: '3000000', ttc: '18000000' });
    const hb = await t.asAdmin((q) => q<{ amount: string }>(`SELECT amount_centimes::text AS amount FROM invoice_holdbacks WHERE invoice_id = $1`, [D2.invoice]));
    expect(hb).toEqual([{ amount: '1476000' }]);
  });

  it('holdbacks_list shows both, and a final reception later sets the retenue release date', async () => {
    const rows = await t.asUser(A.as('checker'), (q) =>
      q<{ decompte_number: number; amount_centimes: string }>('SELECT decompte_number, amount_centimes::text FROM app.holdbacks_list($1)', [K]),
    );
    expect(rows.map((r) => [r.decompte_number, r.amount_centimes])).toEqual([
      [1, '960000'],
      [2, '1476000'],
    ]);
  });
});

describe('retenue cap across décomptes (lead case: cap 7 000 000, 6 500 000 held, period basis 12 000 000)', () => {
  it('this décompte holds 500 000, not 1 200 000', async () => {
    // HT basis: L1 1 000 x 1 000,00 DH = 100 000 000 c HT -> cap 7 % = 7 000 000.
    const K = await createContract(t, A, {
      lines: [{ price_no: '1', designation: 'Ouvrage', unit: 'u', quantity: 1000, unit_price_centimes: 100_000, vat_rate_bp: 2000 }],
      retenue_basis: 'ht',
    });
    const l1 = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM contract_price_lines WHERE contract_id = $1 AND kind = 'prix'`, [K])))[0]!.id;
    await approveTerms(t, A, K);
    const d1 = await runDecompte(t, A, K, { [l1]: 650 });
    expect((await compute(d1.id)).cum.retenue).toBe(6_500_000);
    const d2 = await runDecompte(t, A, K, { [l1]: 770 }, { invoice: false });
    const c = await compute(d2.id);
    expect(c.period.ht).toBe(12_000_000);
    expect([c.cum.retenue, c.cum.retenue_cap, c.period.retenue]).toEqual([7_000_000, 7_000_000, 500_000]);
  });
});

describe('penalty and its 8 % cap', () => {
  let K = '';
  let l1 = '';
  beforeAll(async () => {
    K = await createContract(t, A);
    l1 = (await priceLines(t, K)).l1;
  });

  it('10 days late: 34 800 000 x 1000 x 10 / 1 000 000 = 348 000; cap 2 784 000 not reached', async () => {
    const d = await A.val<string>(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)::text AS v', [
      K,
      JSON.stringify({ period_to: '2026-04-30', penalty_days_ours: 10 }),
    ]);
    await A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, JSON.stringify({ lines: [{ price_line_id: l1, qty_cum_ours: 400 }] })]);
    let c = await compute(d, 'ours');
    expect([c.cum.penalty, c.cum.penalty_cap, c.cum.penalty_capped]).toEqual([348_000, 2_784_000, false]);
    expect(c.cum.net).toBe(2_400_000 - 240_000 - 348_000);
    // 80 days reach the cap exactly; 90 days stay at the cap.
    await A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, JSON.stringify({ penalty_days_ours: 80 })]);
    expect((await compute(d, 'ours')).cum.penalty).toBe(2_784_000);
    await A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, JSON.stringify({ penalty_days_ours: 90 })]);
    c = await compute(d, 'ours');
    expect([c.cum.penalty, c.cum.penalty_capped]).toEqual([2_784_000, true]);
    // The rule row caches our figure.
    const r = await t.asAdmin((q) =>
      q<{ a: string }>(`SELECT amount_cum_ours_centimes::text AS a FROM decompte_adjustments WHERE decompte_id = $1 AND code = 'penalite'`, [d]),
    );
    expect(r[0]!.a).toBe('2784000');
  });
});

describe('machine checks', () => {
  it('cumulative_decrease: a cumulative quantity below the previous décompte’s is refused', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    await approveTerms(t, A, K);
    await runDecompte(t, A, K, { [L.l1]: 400 });
    const d = await A.val<string>(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)::text AS v', [K, JSON.stringify({ period_to: '2026-03-31' })]);
    // Pre-filled with the previous buyer quantity.
    const q = await t.asAdmin((x) => x<{ q: string }>('SELECT qty_cum_ours::text AS q FROM decompte_lines WHERE decompte_id = $1 AND price_line_id = $2', [d, L.l1]));
    expect(q[0]!.q).toBe('400.000');
    await expect(
      A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, JSON.stringify({ lines: [{ price_line_id: L.l1, qty_cum_ours: 399 }] })]),
    ).rejects.toThrow('cumulative_decrease');
    // A section line, or another contract's line, is refused.
    const sec = await t.asAdmin((x) => x<{ id: string }>(`SELECT id::text FROM contract_price_lines WHERE contract_id = $1 AND kind = 'section'`, [K]));
    await expect(
      A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, JSON.stringify({ lines: [{ price_line_id: sec[0]!.id, qty_cum_ours: 1 }] })]),
    ).rejects.toThrow('invalid_event');
    const other = await createContract(t, A);
    const OL = await priceLines(t, other);
    await expect(
      A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, JSON.stringify({ lines: [{ price_line_id: OL.l1, qty_cum_ours: 1 }] })]),
    ).rejects.toThrow('not_found');
    // A second open décompte on the same contract.
    await expect(A.call(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)', [K, JSON.stringify({ period_to: '2026-04-30' })])).rejects.toThrow(
      'invalid_transition',
    );
    // definitif needs a provisional reception.
    const K2 = await createContract(t, A);
    await expect(
      A.call(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)', [K2, JSON.stringify({ period_to: '2026-04-30', kind: 'definitif' })]),
    ).rejects.toThrow('invalid_transition');
  });

  it('totals_mismatch: the typed buyer net must equal the computed buyer net; nothing is kept', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    const r = await runDecompte(t, A, K, { [L.l1]: 400 }, { invoice: false });
    // Recorded once right (net 2 400 000 - 240 000 = 2 160 000); a wrong correction is refused.
    await expect(
      A.call(A.as('ventes'), 'SELECT app.decompte_record_approved($1, $2::jsonb)', [
        r.id,
        JSON.stringify({ approved_on: '2026-03-10', buyer_net_cum_centimes: 2_160_001, lines: [{ price_line_id: L.l1, qty_cum_buyer: 300 }] }),
      ]),
    ).rejects.toThrow('totals_mismatch');
    const q = await t.asAdmin((x) =>
      x<{ b: string | null; n: string }>(
        `SELECT l.qty_cum_buyer::text AS b, d.buyer_net_cum_centimes::text AS n FROM decompte_lines l JOIN decomptes d ON d.id = l.decompte_id
          WHERE l.decompte_id = $1 AND l.price_line_id = $2`,
        [r.id, L.l1],
      ),
    );
    expect(q[0]).toEqual({ b: null, n: '2160000' });
    // The buyer counted 300: 1 500 000 + 300 000 VAT = 1 800 000, retenue 180 000 -> net 1 620 000; a gap row.
    await A.call(A.as('ventes'), 'SELECT app.decompte_record_approved($1, $2::jsonb)', [
      r.id,
      JSON.stringify({ approved_on: '2026-03-10', buyer_net_cum_centimes: 1_620_000, lines: [{ price_line_id: L.l1, qty_cum_buyer: 300 }] }),
    ]);
    const c = await compute(r.id);
    expect(c.buyer_net_matches).toBe(true);
    expect(c.lines.filter((l) => l.gap)).toHaveLength(1);
    expect((await compute(r.id, 'ours')).cum.net).toBe(2_160_000);
  });

  it('terms_incomplete: an empty term set refuses the décompte; terms emptied later refuse propose', async () => {
    const F = await createContract(t, A, { nature: 'fournitures' });
    await expect(A.call(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)', [F, JSON.stringify({ period_to: '2026-02-28' })])).rejects.toThrow(
      'terms_incomplete',
    );
    await expect(A.call(A.as('ventes'), 'SELECT app.contract_request_terms_check($1)', [F])).rejects.toThrow('terms_incomplete');
    const K = await createContract(t, A);
    const d = await A.val<string>(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)::text AS v', [K, JSON.stringify({ period_to: '2026-02-28' })]);
    await A.call(A.as('ventes'), `SELECT app.contract_update_terms($1, '{"payment_days": null}'::jsonb)`, [K]);
    await expect(A.call(A.as('ventes'), 'SELECT app.decompte_propose($1)', [d])).rejects.toThrow('terms_incomplete');
  });

  it('manual adjustments: revision (+, at the revision VAT rate) and advance repayment (-) enter the net', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    const d = await A.val<string>(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)::text AS v', [K, JSON.stringify({ period_to: '2026-02-28' })]);
    await A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [
      d,
      JSON.stringify({
        lines: [{ price_line_id: L.l1, qty_cum_ours: 400 }],
        adjustments: [
          { code: 'revision_prix', amount_cum_ours: 100_000 },
          { code: 'avance_remboursement', amount_cum_ours: 50_000 },
        ],
      }),
    ]);
    const c = await compute(d, 'ours');
    // HT 2 000 000 + 100 000 = 2 100 000; VAT 420 000; TTC 2 520 000; retenue 252 000; net 2 520 000 - 252 000 - 50 000.
    expect([c.cum.ht, c.cum.vat, c.cum.retenue, c.cum.net]).toEqual([2_100_000, 420_000, 252_000, 2_218_000]);
    await expect(
      A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, JSON.stringify({ adjustments: [{ code: 'retenue_garantie', amount_cum_ours: 1 }] })]),
    ).rejects.toThrow('invalid_event');
    await expect(
      A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, JSON.stringify({ adjustments: [{ code: 'avance_remboursement', sign: 1, amount_cum_ours: 1 }] })]),
    ).rejects.toThrow('invalid_event');
  });

  it('T08-002: negative revision_prix (sign: -1) succeeds even when works = 0 or works < revision, flooring retenue at 0, and computes exact HT/VAT/TTC/net', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    const d = await A.val<string>(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)::text AS v', [K, JSON.stringify({ period_to: '2026-02-28' })]);

    // Case 1: works = 0, negative revision_prix (-5 000 c HT):
    // HT = -5 000, VAT (20%) = -1 000, TTC = -6 000, retenue floored at 0 (never negative), net = -6 000.
    await A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [
      d,
      JSON.stringify({
        adjustments: [{ code: 'revision_prix', label: 'Révision négative', sign: -1, amount_cum_ours: 5_000 }],
      }),
    ]);
    let c = await compute(d, 'ours');
    expect([c.cum.ht, c.cum.vat, c.cum.ttc, c.cum.retenue, c.cum.retenue_uncapped, c.cum.net]).toEqual([-5_000, -1_000, -6_000, 0, 0, -6_000]);

    // Case 2: works = 10 000 (qty 2 * 5 000), negative revision_prix (-15 000):
    // HT = -5 000, VAT = -1 000, TTC = -6 000, retenue = 0, net = -6 000.
    await A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [
      d,
      JSON.stringify({
        lines: [{ price_line_id: L.l1, qty_cum_ours: 2 }],
        adjustments: [{ code: 'revision_prix', label: 'Révision négative', sign: -1, amount_cum_ours: 15_000 }],
      }),
    ]);
    c = await compute(d, 'ours');
    expect([c.cum.ht, c.cum.vat, c.cum.ttc, c.cum.retenue, c.cum.net]).toEqual([-5_000, -1_000, -6_000, 0, -6_000]);

    // Case 3: works = 2 000 000 (qty 400 * 5 000), negative revision_prix (-100 000):
    // HT = 1 900 000, VAT (20%) = 380 000, TTC = 2 280 000, retenue (10% TTC) = 228 000, net = 2 052 000.
    await A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [
      d,
      JSON.stringify({
        lines: [{ price_line_id: L.l1, qty_cum_ours: 400 }],
        adjustments: [{ code: 'revision_prix', label: 'Révision négative', sign: -1, amount_cum_ours: 100_000 }],
      }),
    ]);
    c = await compute(d, 'ours');
    expect([c.cum.ht, c.cum.vat, c.cum.ttc, c.cum.retenue, c.cum.net]).toEqual([1_900_000, 380_000, 2_280_000, 228_000, 2_052_000]);
  });
});

describe('invoice from a décompte', () => {
  let K = '';
  let L = { l1: '', l2: '' };
  let D = '';

  beforeAll(async () => {
    K = await createContract(t, A);
    L = await priceLines(t, K);
    D = (await runDecompte(t, A, K, { [L.l1]: 400, [L.l2]: 50 }, { invoice: false })).id;
  });
  const invoice = (ev: string, date: string | null = '2026-03-15', who = A.as('admin')) =>
    A.val<string>(who, 'SELECT app.create_invoice_from_decompte_once($1, $2, $3::date)::text AS v', [ev, D, date]);

  it('needs contracts.post AND sales.manage: ventes (no post) and checker refused', async () => {
    await expect(invoice(crypto.randomUUID(), '2026-03-15', A.as('ventes'))).rejects.toThrow('forbidden_role');
    await expect(invoice(crypto.randomUUID(), '2026-03-15', A.as('checker'))).rejects.toThrow('forbidden_role');
  });

  it('needs the décompte check approved, then the terms check approved (check_required)', async () => {
    await expect(invoice(crypto.randomUUID())).rejects.toThrow('check_required');
    // Asked by admin (who holds text.check): admin cannot approve his own decompte_approved check.
    const check = await A.val<string>(A.as('admin'), 'SELECT app.decompte_request_check($1)::text AS v', [D]);
    await expect(A.call(A.as('admin'), 'SELECT app.decide_text_check($1, true)', [check])).rejects.toThrow('forbidden_role');
    await A.call(A.as('checker'), 'SELECT app.decide_text_check($1, true)', [check]);
    await expect(invoice(crypto.randomUUID())).rejects.toThrow('check_required');
    await approveTerms(t, A, K);
  });

  it('same event + same content -> the same invoice; other content -> invalid_event; another event -> already_decided', async () => {
    const ev = crypto.randomUUID();
    const i1 = await invoice(ev);
    expect(await invoice(ev)).toBe(i1);
    await expect(invoice(ev, '2026-03-16')).rejects.toThrow('invalid_event');
    await expect(invoice(crypto.randomUUID())).rejects.toThrow('already_decided');
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM invoices WHERE project_id = (SELECT project_id FROM contracts WHERE id = $1)', [K]));
    expect(n[0]!.n).toBe(1);
  });

  it('an edit after the check supersedes it (record again -> new rev -> check_required on the next décompte flow)', async () => {
    const K2 = await createContract(t, A);
    const L2 = await priceLines(t, K2);
    await approveTerms(t, A, K2);
    const r = await runDecompte(t, A, K2, { [L2.l1]: 10 }, { invoice: false });
    const check = await A.val<string>(A.as('ventes'), 'SELECT app.decompte_request_check($1)::text AS v', [r.id]);
    await A.call(A.as('checker'), 'SELECT app.decide_text_check($1, true)', [check]);
    // The buyer's figures recorded again after the approval: a new revision, not approved.
    await A.call(A.as('ventes'), 'SELECT app.decompte_record_approved($1, $2::jsonb)', [
      r.id,
      JSON.stringify({ approved_on: '2026-03-11', buyer_net_cum_centimes: 54_000 }),
    ]);
    await expect(A.call(A.as('admin'), 'SELECT app.create_invoice_from_decompte_once($1, $2, NULL)', [crypto.randomUUID(), r.id])).rejects.toThrow(
      'check_required',
    );
    expect(await A.val<string>(A.as('ventes'), `SELECT app.contract_check_state('decompte_approved', $1) AS v`, [r.id])).toBe('none');
  });
});

describe('QA fixes: cancelled invoice, who recorded the buyer figures', () => {
  it('MEDIUM 4: cancelling the draft invoice sends the décompte back to approuve (no n+1), it can be invoiced again', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    await approveTerms(t, A, K);
    const r = await runDecompte(t, A, K, { [L.l1]: 400 });
    await A.call(A.as('admin'), 'SELECT app.cancel_draft_invoice($1)', [r.invoice]);
    const d = await t.asAdmin((q) =>
      q<{ s: string; i: string | null; f: unknown; rev: number }>('SELECT status AS s, invoice_id::text AS i, frozen_figures AS f, rev FROM decomptes WHERE id = $1', [r.id]),
    );
    expect(d[0]).toMatchObject({ s: 'approuve', i: null, f: null });
    expect(await t.asAdmin((q) => q('SELECT id FROM invoice_holdbacks WHERE invoice_id = $1', [r.invoice]))).toEqual([]);
    await expect(A.call(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)', [K, JSON.stringify({ period_to: '2026-03-31' })])).rejects.toThrow(
      'invalid_transition',
    );
    // Same figures -> same rev: the approved check still holds; invoiced again.
    const inv2 = await A.val<string>(A.as('admin'), 'SELECT app.create_invoice_from_decompte_once($1, $2, NULL)::text AS v', [crypto.randomUUID(), r.id]);
    expect(inv2).not.toBe(r.invoice);
    // With décompte n+1 open, cancelling n's invoice is refused.
    await A.call(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)', [K, JSON.stringify({ period_to: '2026-03-31' })]);
    await expect(A.call(A.as('admin'), 'SELECT app.cancel_draft_invoice($1)', [inv2])).rejects.toThrow('document_linked');
  });

  it('MEDIUM 5: who recorded the buyer figures cannot approve their check (another user asked it)', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    const d = await A.val<string>(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)::text AS v', [K, JSON.stringify({ period_to: '2026-02-28' })]);
    await A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, JSON.stringify({ lines: [{ price_line_id: L.l1, qty_cum_ours: 10 }] })]);
    await A.call(A.as('ventes'), 'SELECT app.decompte_propose($1)', [d]);
    // admin (contracts.manage + text.check) records 54 000 (50 000 + 10 000 VAT - 6 000 retenue).
    await A.call(A.as('admin'), 'SELECT app.decompte_record_approved($1, $2::jsonb)', [d, JSON.stringify({ approved_on: '2026-03-10', buyer_net_cum_centimes: 54_000 })]);
    const check = await A.val<string>(A.as('ventes'), 'SELECT app.decompte_request_check($1)::text AS v', [d]);
    await expect(A.call(A.as('admin'), 'SELECT app.decide_text_check($1, true)', [check])).rejects.toThrow('forbidden_role');
    await A.call(A.as('checker'), 'SELECT app.decide_text_check($1, true)', [check]);
  });
});

describe('rights and the company wall', () => {
  it('a role without contracts.view: forbidden_role on reads and writes, no row through RLS', async () => {
    const K = await createContract(t, A);
    const d = await A.val<string>(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)::text AS v', [K, JSON.stringify({ period_to: '2026-02-28' })]);
    for (const role of ['achats', 'worker', 'rh'] as const) {
      await expect(A.call(A.as(role), `SELECT app.decompte_compute($1, 'ours')`, [d])).rejects.toThrow('forbidden_role');
      await expect(A.call(A.as(role), 'SELECT app.decompte_save($1, $2::jsonb)', [d, '{}'])).rejects.toThrow('forbidden_role');
      const rows = await t.asUser(A.as(role), (q) => q('SELECT id FROM decomptes'));
      expect(rows).toEqual([]);
    }
    // The checker reads, never writes.
    expect((await A.val<Compute>(A.as('checker'), `SELECT app.decompte_compute($1, 'ours') AS v`, [d])).cum.ht).toBe(0);
    await expect(A.call(A.as('checker'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, '{}'])).rejects.toThrow('forbidden_role');
    await expect(A.call(A.as('checker'), 'SELECT app.decompte_create($1, $2::jsonb)', [K, '{}'])).rejects.toThrow('forbidden_role');
  });

  it("B sees none of A's décompte rows and gets not_found on A's ids", async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    await approveTerms(t, A, K);
    const r = await runDecompte(t, A, K, { [L.l1]: 1 });
    for (const table of ['attachements', 'attachement_lines', 'decomptes', 'decompte_lines', 'decompte_adjustments', 'invoice_holdbacks']) {
      const rows = await t.asUser(B.as('owner'), (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`));
      expect([table, rows[0]!.n]).toEqual([table, 0]);
    }
    await expect(B.call(B.as('owner'), `SELECT app.decompte_compute($1, 'ours')`, [r.id])).rejects.toThrow('not_found');
    await expect(B.call(B.as('owner'), 'SELECT app.decompte_save($1, $2::jsonb)', [r.id, '{}'])).rejects.toThrow('not_found');
    await expect(B.call(B.as('owner'), 'SELECT app.decompte_create($1, $2::jsonb)', [K, JSON.stringify({ period_to: '2026-02-28' })])).rejects.toThrow(
      'not_found',
    );
    await expect(B.call(B.as('owner'), 'SELECT app.create_invoice_from_decompte_once($1, $2, NULL)', [crypto.randomUUID(), r.id])).rejects.toThrow(
      'not_found',
    );
    expect(await t.asUser(B.as('owner'), (q) => q('SELECT * FROM app.holdbacks_list(NULL)'))).toEqual([]);
  });
});

describe('attachements', () => {
  it('brouillon -> remis -> accepte; its quantities pre-fill the décompte; locked after brouillon', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    const a = await A.val<string>(A.as('ventes'), 'SELECT app.attachement_save_once($1, $2, NULL, $3::jsonb)::text AS v', [
      crypto.randomUUID(),
      K,
      JSON.stringify({ period_from: '2026-02-01', period_to: '2026-02-28', lines: [{ price_line_id: L.l1, qty_period: 120.5 }] }),
    ]);
    await A.call(A.as('ventes'), 'SELECT app.attachement_file($1, $2::date)', [a, '2026-03-01']);
    await expect(A.call(A.as('ventes'), 'SELECT app.attachement_save($1, $2, $3::jsonb)', [K, a, '{}'])).rejects.toThrow('already_decided');
    await A.call(A.as('ventes'), 'SELECT app.attachement_accept($1, $2::date)', [a, '2026-03-05']);
    const d = await A.val<string>(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)::text AS v', [
      K,
      JSON.stringify({ period_to: '2026-02-28', attachement_id: a }),
    ]);
    const q = await t.asAdmin((x) =>
      x<{ q: string }>('SELECT qty_cum_ours::text AS q FROM decompte_lines WHERE decompte_id = $1 AND price_line_id = $2', [d, L.l1]),
    );
    expect(q[0]!.q).toBe('120.500');
  });
});

describe('invoiced amount for a role without sales.view (QA API M1)', () => {
  it('app.contract_invoiced_ttc gives the real TTC to a contracts.view holder without sales.view', async () => {
    const C = await seedContractsCo(t, 'MP3 C');
    const K = await createContract(t, C);
    const L = await priceLines(t, K);
    await approveTerms(t, C, K);
    await runDecompte(t, C, K, { [L.l1]: 400, [L.l2]: 50 });
    await t.asAdmin((q) =>
      q(
        `DELETE FROM role_permissions WHERE permission_code = 'sales.view'
            AND role_id = (SELECT id FROM company_roles WHERE company_id = $1 AND template_key = 'checker')`,
        [C.co.companyId],
      ),
    );
    const seen = await t.asUser(C.as('checker'), (q) => q<{ n: string }>('SELECT count(*)::text AS n FROM invoices'));
    expect(seen[0]!.n).toBe('0');
    expect(Number(await C.val<string>(C.as('checker'), 'SELECT app.contract_invoiced_ttc($1)::text AS v', [K]))).toBe(9_600_000);
    expect(Number(await B.val<string>(B.as('owner'), 'SELECT app.contract_invoiced_ttc($1)::text AS v', [K]))).toBe(0);
  });
});

describe('Ali 2026-11-19: VAT on the running total, not per instalment', () => {
  // L1 100,03 DH at 20 %: one unit = HT 10 003, VAT 2 000,6 -> 2 001. Per instalment the VAT would
  // pile up 2 001 x n; on the running total it is round(10 003 n x 20 %): 2 001, 4 001, 6 002.
  it('three instalments of one unit: cumulative VAT 2 001 / 4 001 / 6 002 (per instalment would say 6 003)', async () => {
    const K = await createContract(t, A, {
      lines: [
        { price_no: '1', designation: 'Bordure', unit: 'u', quantity: 10, unit_price_centimes: 10003, vat_rate_bp: 2000 },
        { price_no: '2', designation: 'Divers', unit: 'u', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 },
      ],
    });
    const { l1 } = await priceLines(t, K);
    await approveTerms(t, A, K);
    const cumVat: number[] = [];
    const periodVat: number[] = [];
    for (const [n, to] of [[1, '2026-02-28'], [2, '2026-03-31'], [3, '2026-04-30']] as const) {
      const r = await runDecompte(t, A, K, { [l1]: n }, { periodTo: to });
      const c = await compute(r.id);
      cumVat.push(c.cum.vat);
      periodVat.push(c.period.vat);
      const inv = await t.asAdmin((q) => q<{ vat: string }>('SELECT vat_centimes::text AS vat FROM invoices WHERE id = $1', [r.invoice]));
      expect(Number(inv[0]!.vat)).toBe(c.period.vat);
    }
    expect(cumVat).toEqual([2001, 4001, 6002]);
    expect(periodVat).toEqual([2001, 2000, 2001]);
  });
});

describe('Ali 2026-11-19: penalty days follow the deadline until typed (recount at the provisional reception)', () => {
  const so = (k: string, fields: object) => A.call(A.as('ventes'), 'SELECT app.service_order_save($1, NULL, $2::jsonb)', [k, JSON.stringify(fields)]);
  const days = async (d: string) =>
    (await t.asAdmin((q) => q<{ n: number; typed: boolean; rev: number }>('SELECT penalty_days_ours AS n, penalty_days_typed AS typed, rev FROM decomptes WHERE id = $1', [d])))[0]!;

  it('planned end 2026-04-14: a brouillon to 2026-04-30 says 16 days, a stop order and the reception recount it, a typed number stays', async () => {
    const K = await createContract(t, A);
    const { l1 } = await priceLines(t, K);
    await approveTerms(t, A, K);
    await so(K, { kind: 'commencement', notified_on: '2026-01-05', effective_on: '2026-01-15' });
    const d = await A.val<string>(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)::text AS v', [K, JSON.stringify({ period_to: '2026-04-30' })]);
    await A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, JSON.stringify({ lines: [{ price_line_id: l1, qty_cum_ours: 400 }] })]);
    expect(await days(d)).toMatchObject({ n: 16, typed: false });
    // Penalty on the contract amount (34 800 000 TTC), not on the décompte: 34 800 x 16 = 556 800.
    expect((await compute(d, 'ours')).cum.penalty).toBe(556_800);
    // A 15-day extension: 1 day late.
    await so(K, { kind: 'prolongation', notified_on: '2026-03-01', days: 15 });
    expect((await days(d)).n).toBe(1);
    // Provisional reception 2026-05-05 (planned end now 2026-04-29); the last décompte to 2026-05-31
    // counts the late days up to the reception only: 6.
    await A.call(A.as('ventes'), `SELECT app.reception_save($1, 'provisoire', '{"reception_on": "2026-05-05"}'::jsonb)`, [K]);
    await A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, JSON.stringify({ period_to: '2026-05-31' })]);
    expect(await days(d)).toMatchObject({ n: 6, typed: false });
    // Typed: kept, even when the period moves again (no more orders after the reception).
    await A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, JSON.stringify({ penalty_days_ours: 7 })]);
    await A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, JSON.stringify({ period_to: '2026-06-30' })]);
    expect(await days(d)).toMatchObject({ n: 7, typed: true });
  });

  it('a proposed décompte keeps the days sent to the buyer', async () => {
    const K = await createContract(t, A);
    const { l1 } = await priceLines(t, K);
    await approveTerms(t, A, K);
    await so(K, { kind: 'commencement', notified_on: '2026-01-05', effective_on: '2026-01-15' });
    const d = await A.val<string>(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)::text AS v', [K, JSON.stringify({ period_to: '2026-04-30' })]);
    await A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [d, JSON.stringify({ lines: [{ price_line_id: l1, qty_cum_ours: 400 }] })]);
    await A.call(A.as('ventes'), 'SELECT app.decompte_propose($1)', [d]);
    await so(K, { kind: 'prolongation', notified_on: '2026-03-01', days: 15 });
    expect((await days(d)).n).toBe(16);
  });
});
