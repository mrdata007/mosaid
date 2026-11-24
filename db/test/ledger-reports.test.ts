// Ledger Task 12 (0240): trial balance, grand livre, journal listing, livre des tiers, bilan and CPC.
// Plan: docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md (Task 12, D5 as-of rules, D7 reports).
// Ledger postings from documents do not exist yet (Tasks 4-7), so every fixture entry is posted by hand through the
// one writer app._ledger_post, as Block A's tests do. The fixture of company A (real chart from 0231):
//   2025: AN opening (go-live, with 8900 not zero), 2 sales, 1 purchase, 2 customer payments (one is an advance:
//         customer 3 ends in credit), 1 charge, a supplier payment, the closing entry (result 40000 -> 1191),
//         the a-nouveaux pair (zeroing 2025-12-31 + AN opening 2026-01-01, origin carry_forward)
//   2026: 1 sale, 1 purchase
// Company E has a 2025 year with no closing entry; company D tests the 8900 line going away.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, expectLedgerClean, expectLedgerCoreClean, ledgerOn, lockPeriodForTest, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine } from './fixtures/invoicing.js';
import { mapFixtureExpenseCategory } from './fixtures/ledger-expense.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let D: SeededCompany;
let E: SeededCompany;
const cust: string[] = [];
let sup = '';
let eCust = '';
const acc: Record<string, string> = {};
let entry1 = ''; // the first AN opening, for ledger_entry

const as = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId });

interface Line {
  account_id: string;
  debit?: number;
  credit?: number;
  label?: string;
  customer_id?: string;
  supplier_id?: string;
}

async function accountId(companyId: string, code: string): Promise<string> {
  const rows = await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM ledger_accounts WHERE company_id = $1 AND code = $2`, [companyId, code]));
  if (!rows[0]) throw new Error(`no account ${code}`);
  return rows[0].id;
}

async function post(
  company: SeededCompany,
  journal: string,
  date: string,
  origin: string,
  lines: Line[],
  late = 'refuse',
): Promise<string | null> {
  const rows = await t.asAdmin((q) =>
    q<{ id: string | null }>(
      `SELECT app._ledger_post($1, $2, $3::date, $3::date, $4, 'test', $5::uuid, 'post', 'test entry', $6::jsonb, $7)::text AS id`,
      [company.companyId, journal, date, origin, randomUUID(), JSON.stringify(lines), late],
    ),
  );
  return rows[0]!.id;
}

const dr = (code: string, amount: number, extra: Partial<Line> = {}): Line => ({ account_id: acc[code]!, debit: amount, ...extra });
const cr = (code: string, amount: number, extra: Partial<Line> = {}): Line => ({ account_id: acc[code]!, credit: amount, ...extra });

async function tb(ctx: UserCtx, from: string, to: string, level: number | null = null) {
  return t.asUser(ctx, (q) =>
    q<Record<string, string>>(
      `SELECT account_code, account_name, opening_debit::text, opening_credit::text, period_debit::text, period_credit::text,
              closing_debit::text, closing_credit::text FROM app.ledger_trial_balance($1::date, $2::date, $3::int)`,
      [from, to, level],
    ),
  );
}
const sumCol = (rows: Record<string, string>[], col: string): number => rows.reduce((s, r) => s + Number(r[col]), 0);
const closingNet = (rows: Record<string, string>[], code: string): number => {
  const r = rows.find((x) => x.account_code === code);
  return r ? Number(r.closing_debit) - Number(r.closing_credit) : 0;
};

async function sheet(ctx: UserCtx, asOf: string) {
  return t.asUser(ctx, (q) =>
    q<{ section: string; ord: number; label: string; kind: string; amount: string }>(
      `SELECT section, ord, label, kind, amount::text FROM app.ledger_balance_sheet($1::date)`, [asOf]),
  );
}
const line = (rows: { section: string; label: string; amount: string }[], section: string, label: string): number | undefined => {
  const r = rows.find((x) => x.section === section && x.label === label);
  return r ? Number(r.amount) : undefined;
};

async function cpc(ctx: UserCtx, from: string, to: string) {
  return t.asUser(ctx, (q) =>
    q<{ ord: number; label: string; kind: string; amount: string }>(`SELECT ord, label, kind, amount::text FROM app.ledger_cpc($1::date, $2::date)`, [from, to]),
  );
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  D = await seedCompany(t, 'Atelier D');
  E = await seedCompany(t, 'Atelier E');
  const pA = await seedPartners(t, A);
  cust.push(pA.customer);
  sup = pA.supplier;
  for (const n of ['Client 2', 'Client 3']) {
    const r = await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO customers (company_id, name, photo_path, created_by) VALUES ($1, $2, 'x', $3) RETURNING id::text AS id`, [A.companyId, n, A.userIds.owner]));
    cust.push(r[0]!.id);
  }
  const pE = await seedPartners(t, E);
  eCust = pE.customer;
  for (const c of ['1111', '1191', '3421', '3455', '4411', '4455', '5141', '6111', '6133', '7111', '8900']) acc[c] = await accountId(A.companyId, c);
  for (const c of [A, B, D, E]) await ledgerOn(t, c.companyId);

  const [c1, c2, c3] = cust as [string, string, string];
  // 2025
  entry1 = (await post(A, 'AN', '2025-01-01', 'opening', [
    dr('5141', 500000), dr('3421', 100000, { customer_id: c1 }), cr('1111', 400000), cr('8900', 200000),
  ]))!;
  await post(A, 'VT', '2025-02-10', 'auto', [dr('3421', 120000, { customer_id: c1 }), cr('7111', 100000), cr('4455', 20000)]);
  await post(A, 'VT', '2025-03-15', 'auto', [dr('3421', 60000, { customer_id: c2 }), cr('7111', 50000), cr('4455', 10000)]);
  await post(A, 'AC', '2025-03-20', 'auto', [dr('6111', 80000), dr('3455', 16000), cr('4411', 96000, { supplier_id: sup })]);
  await post(A, 'BQ', '2025-04-02', 'auto', [dr('5141', 120000), cr('3421', 120000, { customer_id: c1 })]);
  await post(A, 'BQ', '2025-04-10', 'auto', [dr('5141', 40000), cr('3421', 40000, { customer_id: c3 })]);
  await post(A, 'OD', '2025-05-05', 'manual', [dr('6133', 30000), cr('5141', 30000)]);
  await post(A, 'BQ', '2025-06-01', 'auto', [dr('4411', 96000, { supplier_id: sup }), cr('5141', 96000)]);
  // closing entry: 150000 of sales against 80000 + 30000 of charges -> 40000 profit to 1191
  await post(A, 'OD', '2025-12-31', 'closing', [dr('7111', 150000), cr('6111', 80000), cr('6133', 30000), cr('1191', 40000)], 'closing');
  // a-nouveaux pair: zeroing on the last day, numbered opening in journal AN on the first day
  await post(A, 'OD', '2025-12-31', 'carry_forward', [
    cr('5141', 534000), cr('3421', 100000, { customer_id: c1 }), cr('3421', 60000, { customer_id: c2 }), dr('3421', 40000, { customer_id: c3 }),
    cr('3455', 16000), dr('1111', 400000), dr('8900', 200000), dr('4455', 30000), dr('1191', 40000),
  ], 'closing');
  await post(A, 'AN', '2026-01-01', 'carry_forward', [
    dr('5141', 534000), dr('3421', 100000, { customer_id: c1 }), dr('3421', 60000, { customer_id: c2 }), cr('3421', 40000, { customer_id: c3 }),
    dr('3455', 16000), cr('1111', 400000), cr('8900', 200000), cr('4455', 30000), cr('1191', 40000),
  ], 'closing');
  // 2026
  await post(A, 'VT', '2026-02-10', 'auto', [dr('3421', 24000, { customer_id: c1 }), cr('7111', 20000), cr('4455', 4000)]);
  await post(A, 'AC', '2026-03-05', 'auto', [dr('6111', 10000), dr('3455', 2000), cr('4411', 12000, { supplier_id: sup })]);

  // Company E: 2025 sale, year never closed
  const eAcc = async (c: string) => accountId(E.companyId, c);
  await post(E, 'VT', '2025-06-10', 'auto', [
    { account_id: await eAcc('3421'), debit: 12000, customer_id: eCust },
    { account_id: await eAcc('7111'), credit: 10000 },
    { account_id: await eAcc('4455'), credit: 2000 },
  ]);
  // Company D: an opening against 8900, then the accountant completes it
  const dAcc = async (c: string) => accountId(D.companyId, c);
  await post(D, 'AN', '2025-01-01', 'opening', [{ account_id: await dAcc('5141'), debit: 5000 }, { account_id: await dAcc('8900'), credit: 5000 }]);
});

afterAll(async () => {
  await t.db.close();
});

describe('trial balance', () => {
  it('2025: total debits = total credits in every column; 7 and 6 close at zero (closing entry), the pair is not shown', async () => {
    const rows = await tb(as(A, 'owner'), '2025-01-01', '2025-12-31');
    for (const [d, c] of [['opening_debit', 'opening_credit'], ['period_debit', 'period_credit'], ['closing_debit', 'closing_credit']] as const) {
      expect(sumCol(rows, d)).toBe(sumCol(rows, c));
    }
    // the zeroing entry is left out: the cash at the bank closes on its real balance
    expect(closingNet(rows, '5141')).toBe(534000);
    expect(closingNet(rows, '7111')).toBe(0);
    expect(closingNet(rows, '1191')).toBe(-40000);
    expect(rows.find((r) => r.account_code === 'RNC')).toBeUndefined();
  });

  it('2026: the opening of every account is the balance carried over; class 7 and 6 open at 0; 3421 closes on the receivables', async () => {
    const rows = await tb(as(A, 'owner'), '2026-01-01', '2026-12-31');
    expect(sumCol(rows, 'opening_debit')).toBe(sumCol(rows, 'opening_credit'));
    expect(sumCol(rows, 'closing_debit')).toBe(sumCol(rows, 'closing_credit'));
    const o = (code: string) => {
      const r = rows.find((x) => x.account_code === code)!;
      return Number(r.opening_debit) - Number(r.opening_credit);
    };
    expect(o('5141')).toBe(534000);
    expect(o('8900')).toBe(-200000);
    // class 7 opening is 0 at the start of the fiscal year (the 2026 sale shows only in the period)
    const r7 = rows.find((x) => x.account_code === '7111')!;
    expect(Number(r7.opening_debit) + Number(r7.opening_credit)).toBe(0);
    expect(Number(r7.period_credit)).toBe(20000);
    // 3421: 100000 + 60000 - 40000 carried, + 24000 sold = 144000 (the sum of the customers' balances)
    expect(closingNet(rows, '3421')).toBe(144000);
  });

  it('p_level groups by the first digits; the totals still balance', async () => {
    const rows = await tb(as(A, 'owner'), '2026-01-01', '2026-12-31', 3);
    expect(rows.every((r) => (r.account_code ?? '').length <= 3)).toBe(true);
    expect(closingNet(rows, '342')).toBe(144000);
    expect(sumCol(rows, 'closing_debit')).toBe(sumCol(rows, 'closing_credit'));
    const level1 = await tb(as(A, 'owner'), '2026-01-01', '2026-12-31', 1);
    expect(level1.map((r) => r.account_code)).toEqual(['1', '3', '4', '5', '6', '7', '8']);
  });

  it('a past year with no closing entry shows as the row RNC, and the columns still balance', async () => {
    const rows = await tb(as(E, 'owner'), '2026-01-01', '2026-12-31');
    const rnc = rows.find((r) => r.account_code === 'RNC')!;
    expect(rnc).toBeDefined();
    expect(Number(rnc.opening_credit)).toBe(10000);
    expect(sumCol(rows, 'opening_debit')).toBe(sumCol(rows, 'opening_credit'));
    expect(sumCol(rows, 'closing_debit')).toBe(sumCol(rows, 'closing_credit'));
  });

  it('refuses bad arguments', async () => {
    await expect(tb(as(A, 'owner'), '2026-02-01', '2026-01-01')).rejects.toThrow('invalid_event');
    await expect(tb(as(A, 'owner'), '2026-01-01', '2026-12-31', 11)).rejects.toThrow('invalid_event');
  });
});

describe('grand livre', () => {
  const page = (ctx: UserCtx, account: string, from: string, to: string, after: string | null, limit: number) =>
    t.asUser(ctx, (q) =>
      q<{ row_cursor: string; line_id: string; entry_date: string; debit: string; credit: string; running: string }>(
        `SELECT row_cursor, line_id::text, entry_date::text, debit_centimes::text AS debit, credit_centimes::text AS credit, running_centimes::text AS running
           FROM app.ledger_account_lines($1::uuid, $2::date, $3::date, $4, $5)`,
        [account, from, to, after, limit],
      ),
    );

  it('5141 in 2025: the last running balance = its trial-balance closing; the zeroing and the AN pair are not lines', async () => {
    const rows = await page(as(A, 'owner'), acc['5141']!, '2025-01-01', '2025-12-31', null, 100);
    expect(rows.map((r) => r.entry_date)).toEqual(['2025-01-01', '2025-04-02', '2025-04-10', '2025-05-05', '2025-06-01']);
    const trial = await tb(as(A, 'owner'), '2025-01-01', '2025-12-31');
    expect(Number(rows[rows.length - 1]!.running)).toBe(closingNet(trial, '5141'));
    expect(rows.map((r) => r.running)).toEqual(['500000', '620000', '660000', '630000', '534000']);
  });

  it('paging 2 by 2 returns each line once, in order', async () => {
    const all = await page(as(A, 'owner'), acc['5141']!, '2025-01-01', '2025-12-31', null, 100);
    const seen: string[] = [];
    let after: string | null = null;
    for (let i = 0; i < 10; i++) {
      const p = await page(as(A, 'owner'), acc['5141']!, '2025-01-01', '2025-12-31', after, 2);
      if (p.length === 0) break;
      seen.push(...p.map((r) => r.line_id));
      after = p[p.length - 1]!.row_cursor;
    }
    expect(seen).toEqual(all.map((r) => r.line_id));
    expect(new Set(seen).size).toBe(5);
    // the running balance does not depend on the page
    const second = await page(as(A, 'owner'), acc['5141']!, '2025-01-01', '2025-12-31', all[1]!.row_cursor, 2);
    expect(second.map((r) => r.running)).toEqual(['660000', '630000']);
  });

  it('2026: the opening is the carried balance (pair left out), so 3421 runs from 120000 to 144000', async () => {
    const rows = await page(as(A, 'owner'), acc['3421']!, '2026-01-01', '2026-12-31', null, 100);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.running).toBe('144000');
    expect(await page(as(A, 'owner'), acc['5141']!, '2026-01-01', '2026-12-31', null, 100)).toHaveLength(0);
  });

  it('refuses a bad cursor, a bad limit, and another company\'s account', async () => {
    await expect(page(as(A, 'owner'), acc['5141']!, '2025-01-01', '2025-12-31', 'nope', 10)).rejects.toThrow('invalid_event');
    await expect(page(as(A, 'owner'), acc['5141']!, '2025-01-01', '2025-12-31', null, 0)).rejects.toThrow('invalid_event');
    await expect(page(as(B, 'owner'), acc['5141']!, '2025-01-01', '2025-12-31', null, 10)).rejects.toThrow('not_found');
  });
});

describe('journal listing and one entry', () => {
  const list = (ctx: UserCtx, journal: string | null, from: string, to: string, after: string | null, limit: number) =>
    t.asUser(ctx, (q) =>
      q<{ row_cursor: string; entry_id: string; journal: string; origin: string; entry_date: string }>(
        `SELECT row_cursor, entry_id::text, journal, origin, entry_date::text FROM app.ledger_entries_list($1, $2::date, $3::date, $4, $5)`,
        [journal, from, to, after, limit],
      ),
    );

  it('one journal lists only its entries; all journals come in the fixed journal order; the pair is listed (legal record)', async () => {
    const vt = await list(as(A, 'owner'), 'VT', '2025-01-01', '2026-12-31', null, 100);
    expect(vt.map((r) => r.entry_date)).toEqual(['2025-02-10', '2025-03-15', '2026-02-10']);
    const all = await list(as(A, 'owner'), null, '2025-01-01', '2026-12-31', null, 100);
    expect(all).toHaveLength(13);
    const order = ['VT', 'AC', 'BQ', 'OD', 'AN'];
    const idx = all.map((r) => order.indexOf(r.journal));
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    expect(all.filter((r) => r.origin === 'carry_forward')).toHaveLength(2);
  });

  it('paging by 3 returns each entry once', async () => {
    const all = await list(as(A, 'owner'), null, '2025-01-01', '2026-12-31', null, 100);
    const seen: string[] = [];
    let after: string | null = null;
    for (let i = 0; i < 10; i++) {
      const p = await list(as(A, 'owner'), null, '2025-01-01', '2026-12-31', after, 3);
      if (p.length === 0) break;
      seen.push(...p.map((r) => r.entry_id));
      after = p[p.length - 1]!.row_cursor;
    }
    expect(seen).toEqual(all.map((r) => r.entry_id));
  });

  it('numbered entries come before unnumbered ones inside a journal (legal-number order)', async () => {
    // the closing entry and the carry-forward pair are numbered at once; the sales are not
    const od = await list(as(A, 'owner'), 'OD', '2025-01-01', '2025-12-31', null, 100);
    expect(od.map((r) => r.origin)).toEqual(['closing', 'carry_forward', 'manual']);
  });

  it('ledger_entry returns the header and the lines in order', async () => {
    const e = await t.asUser(as(A, 'owner'), (q) => q<{ e: { journal: string; origin: string; total_centimes: number; lines: { account_code: string; debit_centimes: number }[] } }>(
      `SELECT app.ledger_entry($1::uuid) AS e`, [entry1]));
    expect(e[0]!.e.journal).toBe('AN');
    expect(e[0]!.e.origin).toBe('opening');
    expect(e[0]!.e.total_centimes).toBe(600000);
    expect(e[0]!.e.lines.map((l) => l.account_code)).toEqual(['5141', '3421', '1111', '8900']);
  });

  it('refuses a bad journal / cursor; another company\'s entry is not_found', async () => {
    await expect(list(as(A, 'owner'), 'XX', '2025-01-01', '2025-12-31', null, 10)).rejects.toThrow('invalid_event');
    await expect(list(as(A, 'owner'), null, '2025-01-01', '2025-12-31', 'bad', 10)).rejects.toThrow('invalid_event');
    await expect(t.asUser(as(B, 'owner'), (q) => q(`SELECT app.ledger_entry($1::uuid)`, [entry1]))).rejects.toThrow('not_found');
    expect(await list(as(B, 'owner'), null, '2025-01-01', '2026-12-31', null, 100)).toHaveLength(0);
  });
});

describe('livre des tiers', () => {
  const partner = (ctx: UserCtx, kind: string, id: string, from: string, to: string) =>
    t.asUser(ctx, (q) =>
      q<{ account_code: string; running: string; origin: string }>(
        `SELECT account_code, running_centimes::text AS running, origin FROM app.ledger_partner_lines($1, $2::uuid, $3::date, $4::date)`, [kind, id, from, to]),
    );

  it('customer 1 in 2025 ends at the customer\'s balance (100000), the opening line included, the pair left out', async () => {
    const rows = await partner(as(A, 'owner'), 'customer', cust[0]!, '2025-01-01', '2025-12-31');
    expect(rows.map((r) => r.running)).toEqual(['100000', '220000', '100000']);
    expect(rows.every((r) => r.account_code === '3421' && r.origin !== 'carry_forward')).toBe(true);
  });

  it('in 2026 the running balance starts from the carried balance: 100000 + 24000', async () => {
    const rows = await partner(as(A, 'owner'), 'customer', cust[0]!, '2026-01-01', '2026-12-31');
    expect(rows.map((r) => r.running)).toEqual(['124000']);
  });

  it('a customer in credit ends negative; the supplier ends at what is owed', async () => {
    const c3 = await partner(as(A, 'owner'), 'customer', cust[2]!, '2025-01-01', '2026-12-31');
    expect(c3.map((r) => r.running)).toEqual(['-40000']);
    const s = await partner(as(A, 'owner'), 'supplier', sup, '2025-01-01', '2026-12-31');
    expect(s[s.length - 1]!.running).toBe('-12000');
  });

  it('refuses a bad kind; another company\'s partner is not_found', async () => {
    await expect(partner(as(A, 'owner'), 'other', cust[0]!, '2025-01-01', '2025-12-31')).rejects.toThrow('invalid_event');
    await expect(partner(as(B, 'owner'), 'customer', cust[0]!, '2025-01-01', '2025-12-31')).rejects.toThrow('not_found');
  });
});

describe('CPC', () => {
  it('2025: produits - charges d\'exploitation = the hand result = the amount of the closing entry (40000); closing left out', async () => {
    const rows = await cpc(as(A, 'owner'), '2025-01-01', '2025-12-31');
    const by = (ord: number) => Number(rows.find((r) => r.ord === ord)!.amount);
    expect(by(10)).toBe(150000); // ventes de marchandises
    expect(by(19)).toBe(150000); // I. produits d'exploitation
    expect(by(20)).toBe(80000);
    expect(by(22)).toBe(30000);
    expect(by(29)).toBe(110000); // II. charges d'exploitation
    expect(by(30)).toBe(40000); // III. résultat d'exploitation
    expect(by(47)).toBe(40000); // résultat net
    expect(rows.find((r) => r.kind === 'unmapped')).toBeUndefined();
  });

  it('2026: result 10000', async () => {
    const rows = await cpc(as(A, 'owner'), '2026-01-01', '2026-12-31');
    expect(Number(rows.find((r) => r.ord === 47)!.amount)).toBe(10000);
  });
});

describe('bilan', () => {
  it('2025-12-31: total actif = total passif; the customer in credit is on the passif, not netted; 8900 has its own line', async () => {
    const rows = await sheet(as(A, 'owner'), '2025-12-31');
    expect(line(rows, 'bilan_actif', 'TOTAL ACTIF')).toBe(710000);
    expect(line(rows, 'bilan_passif', 'TOTAL PASSIF')).toBe(710000);
    expect(line(rows, 'bilan_actif', 'Banques, trésorerie générale et chèques postaux')).toBe(534000);
    // 3421: customers 1 and 2 in debit (160000); customer 3's 40000 credit shows on the passif line
    expect(line(rows, 'bilan_actif', 'Créances de l\'actif circulant')).toBe(160000 + 16000);
    expect(line(rows, 'bilan_passif', 'Clients créditeurs, avances et acomptes')).toBe(40000);
    expect(line(rows, 'bilan_passif', 'Écart d\'ouverture')).toBe(200000);
    // the closing entry carries the result: no running result, 1191 line instead
    expect(line(rows, 'bilan_passif', 'Résultat net des exercices clôturés')).toBe(40000);
    expect(line(rows, 'bilan_passif', 'Résultat de l\'exercice en cours')).toBe(0);
    expect(rows.find((r) => r.label === 'Résultat des exercices non clôturés')).toBeUndefined();
  });

  it('mid-year (2025-03-31, before the closing): the running result line balances the sheet', async () => {
    const rows = await sheet(as(A, 'owner'), '2025-03-31');
    expect(line(rows, 'bilan_passif', 'Résultat de l\'exercice en cours')).toBe(70000);
    expect(line(rows, 'bilan_actif', 'TOTAL ACTIF')).toBe(796000);
    expect(line(rows, 'bilan_passif', 'TOTAL PASSIF')).toBe(796000);
    expect(line(rows, 'bilan_passif', 'Clients créditeurs, avances et acomptes')).toBe(0);
  });

  it('2026-06-30: balances carried over; the running result is the 2026 result; sheet balances', async () => {
    const rows = await sheet(as(A, 'owner'), '2026-06-30');
    expect(line(rows, 'bilan_passif', 'Résultat de l\'exercice en cours')).toBe(10000);
    const a = line(rows, 'bilan_actif', 'TOTAL ACTIF')!;
    expect(a).toBe(line(rows, 'bilan_passif', 'TOTAL PASSIF'));
    // supplier owes 12000 -> 4411 on the passif; customer 3 still in credit
    expect(line(rows, 'bilan_passif', 'Fournisseurs et comptes rattachés')).toBe(12000);
    expect(line(rows, 'bilan_passif', 'Clients créditeurs, avances et acomptes')).toBe(40000);
  });

  it('a past year not closed appears as one line "résultat des exercices non clôturés"; the sheet balances', async () => {
    const rows = await sheet(as(E, 'owner'), '2026-06-30');
    expect(line(rows, 'bilan_passif', 'Résultat des exercices non clôturés')).toBe(10000);
    expect(line(rows, 'bilan_passif', 'Résultat de l\'exercice en cours')).toBe(0);
    expect(line(rows, 'bilan_actif', 'TOTAL ACTIF')).toBe(12000);
    expect(line(rows, 'bilan_passif', 'TOTAL PASSIF')).toBe(12000);
  });

  it('the opening account line disappears once 8900 is at zero', async () => {
    let rows = await sheet(as(D, 'owner'), '2025-06-30');
    expect(line(rows, 'bilan_passif', 'Écart d\'ouverture')).toBe(5000);
    const dAcc = async (c: string) => accountId(D.companyId, c);
    await post(D, 'AN', '2025-01-02', 'manual', [
      { account_id: await dAcc('8900'), debit: 5000 },
      { account_id: await dAcc('1111'), credit: 5000 },
    ]);
    rows = await sheet(as(D, 'owner'), '2025-06-30');
    expect(rows.find((r) => r.label === 'Écart d\'ouverture')).toBeUndefined();
    expect(line(rows, 'bilan_passif', 'Capital social ou personnel')).toBe(5000);
    expect(line(rows, 'bilan_actif', 'TOTAL ACTIF')).toBe(line(rows, 'bilan_passif', 'TOTAL PASSIF'));
  });
});

describe('rights, read only, isolation', () => {
  it('every report runs inside a READ ONLY transaction', async () => {
    const ctx = as(A, 'owner');
    await t.db.exec('BEGIN READ ONLY');
    try {
      await t.db.query('SET LOCAL ROLE app_user');
      await t.db.query(`SELECT set_config('app.user_id', $1, true)`, [ctx.userId]);
      await t.db.query(`SELECT set_config('app.company_id', $1, true)`, [ctx.companyId]);
      const n = async (sql: string, params: unknown[] = []) => (await t.db.query<{ n: string }>(sql, params)).length;
      expect(await n(`SELECT 1 AS n FROM app.ledger_trial_balance('2025-01-01', '2025-12-31')`)).toBeGreaterThan(0);
      expect(await n(`SELECT 1 AS n FROM app.ledger_account_lines($1::uuid, '2025-01-01', '2025-12-31', NULL, 10)`, [acc['5141']])).toBeGreaterThan(0);
      expect(await n(`SELECT 1 AS n FROM app.ledger_entries_list(NULL, '2025-01-01', '2025-12-31', NULL, 10)`)).toBeGreaterThan(0);
      expect(await n(`SELECT 1 AS n FROM app.ledger_partner_lines('customer', $1::uuid, '2025-01-01', '2025-12-31')`, [cust[0]])).toBeGreaterThan(0);
      expect(await n(`SELECT 1 AS n FROM app.ledger_balance_sheet('2025-12-31')`)).toBeGreaterThan(0);
      expect(await n(`SELECT 1 AS n FROM app.ledger_cpc('2025-01-01', '2025-12-31')`)).toBeGreaterThan(0);
      expect(await n(`SELECT app.ledger_entry($1::uuid) AS n`, [entry1])).toBe(1);
    } finally {
      await t.db.exec('ROLLBACK');
    }
  });

  it('office has no ledger.view: every report -> forbidden_role', async () => {
    const o = as(A, 'office');
    const run = (sql: string, params: unknown[] = []) => t.asUser(o, (q) => q(sql, params));
    await expect(run(`SELECT * FROM app.ledger_trial_balance('2025-01-01', '2025-12-31')`)).rejects.toThrow('forbidden_role');
    await expect(run(`SELECT * FROM app.ledger_account_lines($1::uuid, '2025-01-01', '2025-12-31', NULL, 10)`, [acc['5141']])).rejects.toThrow('forbidden_role');
    await expect(run(`SELECT * FROM app.ledger_entries_list(NULL, '2025-01-01', '2025-12-31', NULL, 10)`)).rejects.toThrow('forbidden_role');
    await expect(run(`SELECT app.ledger_entry($1::uuid)`, [entry1])).rejects.toThrow('forbidden_role');
    await expect(run(`SELECT * FROM app.ledger_partner_lines('customer', $1::uuid, '2025-01-01', '2025-12-31')`, [cust[0]])).rejects.toThrow('forbidden_role');
    await expect(run(`SELECT * FROM app.ledger_balance_sheet('2025-12-31')`)).rejects.toThrow('forbidden_role');
    await expect(run(`SELECT * FROM app.ledger_cpc('2025-01-01', '2025-12-31')`)).rejects.toThrow('forbidden_role');
  });

  it('company B\'s owner sees 0 rows of A\'s books in every report', async () => {
    const b = as(B, 'owner');
    expect(await tb(b, '2025-01-01', '2026-12-31')).toHaveLength(0);
    const bs = await sheet(b, '2025-12-31');
    expect(line(bs, 'bilan_actif', 'TOTAL ACTIF')).toBe(0);
    const cp = await cpc(b, '2025-01-01', '2025-12-31');
    expect(Number(cp.find((r) => r.ord === 47)!.amount)).toBe(0);
  });

  it('the report layout table is not readable by app_user (global reference data)', async () => {
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT * FROM cgnc_report_lines`))).rejects.toThrow();
    await expect(t.asAdmin((q) => q(`UPDATE cgnc_report_lines SET label = 'x'`))).rejects.toThrow('immutable_row');
  });

  it('the books stay clean', async () => {
    await expectLedgerCoreClean(t, as(A, 'owner'));
  });
});

// Integrated report reconciliations on a real replayed dossier (Finding 6: replaces the 3 TODOs).
describe('integrated report reconciliations on replayed dossier', () => {
  it('reconciles 3421 closing to ledger_checks receivables, full activation replay reports, and CPC result to 1191/1199 year-close + opening pair', async () => {
    const c = await seedInvoicing(t, 'Reconcile Co');
    const own = c.as('owner');
    await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [c.co.companyId]));
    await t.asUser(own, (q) => q(`SELECT app.set_company_cost_basis('ht')`));
    await t.asAdmin((q) => q(`UPDATE suppliers SET tax_id = '12345678' WHERE id = $1`, [c.p.supplier]));

    const register = (
      await t.asUser(c.as('admin'), (q) => q<{ v: string }>(`SELECT app.create_cash_register('Caisse')::text AS v`))
    )[0]!.v;
    const category = (
      await t.asAdmin((q) =>
        q<{ id: string }>(
          `INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Loyer', 'icons/home.svg') RETURNING id::text AS id`,
          [c.co.companyId],
        ),
      )
    )[0]!.id;

    await mapFixtureExpenseCategory(t, own, category);

    // Seed real business documents in 2025 BEFORE activating the ledger (so activation replays them!)
    await t.asUser(c.as('admin'), (q) => q(`SELECT app.post_cash_movement($1, 'opening', 500000, '2025-01-02'::date)`, [register]));

    // 1. Sales invoice: 100,000 HT + 20,000 VAT = 120,000 TTC
    const inv1 = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100000, 'Prestation annuelle', { vat_rate_bp: 2000 })], '2025-03-10');
    await approveInvoiceText(t, c, inv1);
    await postInvoice(t, c.as('office'), inv1, c.cat.warehouse);

    // Partial customer payment: 70,000 transfer -> 50,000 remains open on 3421
    await t.asUser(c.as('office'), (q) =>
      q(
        `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, 70000, '2025-03-20'::date, '{}'::jsonb, NULL, $2::jsonb, NULL, NULL)`,
        [c.p.customer, JSON.stringify([{ document_id: inv1, amount_centimes: 70000 }])],
      ),
    );

    // 2. Supplier bill: 48,000 TTC (40,000 HT + 8,000 VAT)
    const billId = (
      await t.asUser(c.as('achats'), (q) =>
        q<{ v: string }>(
          `SELECT app.propose_supplier_invoice($1, 'test/b.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice'::app.payable_kind)::text AS v`,
          [
            randomUUID(),
            JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: 'F-REC-1', invoice_date: '2025-04-05', total_centimes: 48000, vat_centimes: 8000 }),
            JSON.stringify([{ description: 'Sous-traitance', line_total_centimes: 48000, vat_centimes: 8000, vat_rate_bp: 2000 }]),
          ],
        ),
      )
    )[0]!.v;
    await t.asUser(c.as('achats'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [billId]));

    // 3. Cash expense: 12,000 TTC (10,000 HT + 2,000 VAT)
    const expId = (
      await t.asUser(c.as('driver'), (q) =>
        q<{ v: string }>(`SELECT app.propose_expense($1, 'test/e.jpg', NULL, '{}'::jsonb)::text AS v`, [randomUUID()]),
      )
    )[0]!.v;
    await t.asUser(c.as('admin'), (q) =>
      q(`SELECT app.confirm_expense($1, $2::jsonb)`, [
        expId,
        JSON.stringify({
          total_centimes: 12000,
          vat_centimes: 2000,
          vat_rate_bp: 2000,
          expense_date: '2025-05-10',
          paid_from: 'cash',
          cash_register_id: register,
          category_id: category,
          supplier_id: c.p.supplier,
        }),
      ]),
    );

    // Activate ledger from 2025-01-01 (replays all documents above!)
    await t.asUser(own, (q) => q(`SELECT app.ledger_activate_once($1, '2025-01-01'::date, true)`, [randomUUID()]));
    await expectLedgerClean(t, own);

    // Check 1: Trial balance closing of 3421 equals receivables check of ledger_checks
    const tb2025 = await tb(own, '2025-01-01', '2025-12-31');
    const row3421 = tb2025.find((r) => r.account_code === '3421')!;
    const closing3421 = Number(row3421.closing_debit) - Number(row3421.closing_credit);
    const checks = await t.asUser(own, (q) =>
      q<{ code: string; expected_centimes: string; actual_centimes: string; diff_centimes: string }>(
        `SELECT code, expected_centimes::text, actual_centimes::text, diff_centimes::text FROM app.ledger_checks('2025-12-31'::date)`,
      ),
    );
    const recCheck = checks.find((r) => r.code === 'receivables')!;
    expect(closing3421).toBe(50000);
    expect(Number(recCheck.expected_centimes)).toBe(closing3421);
    expect(Number(recCheck.actual_centimes)).toBe(closing3421);
    expect(Number(recCheck.diff_centimes)).toBe(0);

    // Check 2: Every report on the replayed dossier balances (bilan Actif == Passif, CPC net result = 100,000 - 40,000 - 10,000 = 50,000)
    const bs2025 = await sheet(own, '2025-12-31');
    expect(line(bs2025, 'bilan_actif', 'TOTAL ACTIF')).toBe(line(bs2025, 'bilan_passif', 'TOTAL PASSIF'));
    const cpc2025 = await cpc(own, '2025-01-01', '2025-12-31');
    const cpcNet = Number(cpc2025.find((r) => r.ord === 47)!.amount);
    expect(cpcNet).toBe(50000);

    // Clear technical opening account 8900 into capital 1111 before year close (Decision 1 / year-close check)
    const acc8900 = await accountId(c.co.companyId, '8900');
    const acc1111 = await accountId(c.co.companyId, '1111');
    await post(c.co, 'OD', '2025-01-02', 'manual', [
      { account_id: acc8900, debit: 500000, label: 'Solde 8900' },
      { account_id: acc1111, credit: 500000, label: 'Capital' },
    ]);

    // Check 3: Close fiscal year 2025 -> 1191 credit equals CPC result (50,000), and AN pair is read as 2026 opening!
    for (let m = 1; m <= 12; m++) {
      await lockPeriodForTest(t, c.co.companyId, 2025, m);
    }
    const fy2025 = (
      await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM fiscal_years WHERE company_id = $1 AND start_date = '2025-01-01'`, [c.co.companyId]))
    )[0]!.id;
    await t.asUser(own, (q) => q(`SELECT app.close_fiscal_year_once($1, $2::uuid)`, [randomUUID(), fy2025]));

    const close1191 = (
      await t.asAdmin((q) =>
        q<{ amt: string }>(
          `SELECT coalesce(sum(l.credit_centimes - l.debit_centimes), 0)::text AS amt
             FROM ledger_entries e
             JOIN ledger_lines l ON l.entry_id = e.id
             JOIN ledger_accounts a ON a.id = l.account_id
            WHERE e.company_id = $1 AND e.origin = 'closing' AND a.code = '1191'`,
          [c.co.companyId],
        ),
      )
    )[0]!.amt;
    expect(Number(close1191)).toBe(cpcNet);

    // Next year's trial balance reads the AN carry-forward pair as opening balances (3421 = 50,000 DR, 1191 = 50,000 CR)
    const tb2026 = await tb(own, '2026-01-01', '2026-12-31');
    const open3421 = tb2026.find((r) => r.account_code === '3421')!;
    const open1191 = tb2026.find((r) => r.account_code === '1191')!;
    expect(Number(open3421.opening_debit)).toBe(50000);
    expect(Number(open1191.opening_credit)).toBe(cpcNet);
  });
});
