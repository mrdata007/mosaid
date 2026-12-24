// 1620: payments typed out of order deduct the bill's VAT and base to the centime, notes « à recalculer » only when something
// would change, a customer who withholds more than the invoice still allows, documented cash and the cash limit.
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { createTestDb, expectLedgerClean, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';
import { day, line, sum, world, type Line, type World } from './fixtures/vat-world.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.db.close();
});

const vatOf = (lines: Line[]) => Object.fromEntries(lines.map((l) => [l.rate, [l.gross - l.vat, l.vat]]));
/** What the return deducts for a bill up to a day: { rate: [base, vat] }. */
const deducted = async (w: World, doc: string, on = '2100-01-01') =>
  Object.fromEntries((await w.admin<{ rate: number; base: number; vat: number }>(
    'SELECT r_rate AS rate,sum(r_base)::int AS base,sum(r_vat)::int AS vat FROM app._ledger_vat_ded_state($1,$2::date) WHERE r_doc=$3 GROUP BY 1', [w.company, on, doc])).map((r) => [r.rate, [r.base, r.vat]]));
/** What the declared returns hold for a bill: { rate: [base, vat] }. */
const declared = async (w: World, doc: string) =>
  Object.fromEntries((await w.admin<{ rate: number; base: number; vat: number }>(
    `SELECT x.rate,sum(x.base)::int AS base,sum(x.vat)::int AS vat FROM vat_returns r CROSS JOIN LATERAL jsonb_to_recordset(r.deductions) x(doc uuid,rate int,base bigint,vat bigint)
      WHERE r.company_id=$1 AND x.doc=$2 GROUP BY 1`, [w.company, doc])).map((r) => [r.rate, [r.base, r.vat]]));
const returns = (w: World) => w.admin('SELECT to_jsonb(r) AS r FROM vat_returns r WHERE company_id=$1 ORDER BY period_end', [w.company]);
const BILLS = [
  [line(700_003, 2000), line(300_007, 1000)],
  [line(515_151, 2000), line(484_849, 1000)],
  [line(123_457, 2000), line(876_543, 1000)],
  [line(333_331, 1000), line(777_779, 2000)],
];
/** Three payments, each typed after a later one. */
async function outOfOrder(w: World, lines: Line[]) {
  const id = await w.bill(lines, day(8, 2));
  await w.pay(id, 333_333, day(8, 25));
  await w.pay(id, 100_001, day(8, 15));
  await w.pay(id, sum(lines, 'gross') - 433_334, day(8, 5));
  return id;
}

describe('payments typed out of the order of their dates', () => {
  it('a settled bill deducts exactly its VAT and its base, per rate, in the return and in the books', async () => {
    const w = await world(db);
    const ids: string[] = [];
    for (const lines of BILLS) ids.push(await outOfOrder(w, lines));
    for (const [i, id] of ids.entries()) expect(await deducted(w, id), `bill ${i}`).toEqual(vatOf(BILLS[i]!));
    await w.declare(8);
    for (const [i, id] of ids.entries()) expect(await declared(w, id), `bill ${i} declared`).toEqual(vatOf(BILLS[i]!));
    expect(await w.recoverable()).toBe(0);
    await expectLedgerClean(db, w.c.as('owner'));
  });

  it('a declared month stays as declared: the rest comes with the payment that settles the bill', async () => {
    const w = await world(db);
    const lines = BILLS[0]!;
    const id = await w.bill(lines, day(8, 2));
    await w.pay(id, 333_333, day(8, 25));
    await w.pay(id, 100_001, day(8, 15));
    await w.declare(8);
    const before = await returns(w);
    await w.pay(id, 200_003, day(9, 20));
    await w.pay(id, sum(lines, 'gross') - 633_337, day(9, 5));
    await w.declare(9);
    expect((await returns(w)).slice(0, 1)).toEqual(before);
    expect(await declared(w, id)).toEqual(vatOf(lines));
    expect(await w.recoverable()).toBe(0);
    await expectLedgerClean(db, w.c.as('owner'));
  });
});

it('many bills: no list of the calculation is read again for each payment', async () => {
  const w = await world(db);
  for (let i = 0; i < 12; i++) await outOfOrder(w, BILLS[i % BILLS.length]!);
  const [f] = await w.admin<{ body: string }>("SELECT prosrc AS body FROM pg_proc WHERE oid='app._ledger_vat_ded_state(uuid,date,timestamptz,uuid[])'::regprocedure");
  const query = f!.body.slice(f!.body.lastIndexOf('RETURN QUERY') + 'RETURN QUERY'.length, f!.body.lastIndexOf('END')).trim().replace(/;$/, '');
  const args = { p_company: `'${w.company}'::uuid`, p_as_of: "'2026-10-31'::date", p_known_at: 'NULL::timestamptz', p_omit: "'{}'::uuid[]" };
  const sql = query.replace(/\b(p_company|p_as_of|p_known_at|p_omit)\b/g, (x) => args[x as keyof typeof args]);
  const [plan] = await w.admin<{ 'QUERY PLAN': { Plan: Node }[] }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`);
  type Node = { 'Node Type': string; 'CTE Name'?: string; 'Actual Loops': number; 'Actual Rows': number; Plans?: Node[] };
  const nodes: Node[] = [];
  const walk = (n: Node) => { nodes.push(n); n.Plans?.forEach(walk); };
  walk(plan!['QUERY PLAN'][0]!.Plan);
  expect(nodes[0]!['Actual Rows']).toBe(12 * 3 * 2);
  const lists = nodes.filter((n) => n['Node Type'] === 'CTE Scan');
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.filter((n) => n['Actual Loops'] > 2).map((n) => [n['CTE Name'], n['Actual Loops']])).toEqual([]);
});

describe('notes « à recalculer »', () => {
  it('a customer payment typed after a later one leaves none: nothing would change', async () => {
    const w = await world(db);
    const id = await w.invoice(BILLS[0]!, day(8, 2));
    for (const [amount, on] of [[333_333, 20], [100_001, 10], [50_007, 5]] as const) await w.pay(id, amount, day(9, on), { direction: 'in' });
    expect(await w.recheckNotes()).toBe(0);
  });

  it('a note of a supplier payment goes once the calculation gives the stored result again', async () => {
    const w = await world(db);
    const id = await w.bill([line(240_000, 2000)], day(8, 2));
    await w.pay(id, 10_004, day(9, 20));
    const later = await w.pay(id, 10_004, day(9, 10));
    expect(await w.recheckNotes()).toBe(1); // one centime of VAT on the first one
    await w.cancel(later, day(9, 25));
    expect(await w.recheckNotes()).toBe(0);
  });

  // 6 000 DH in cash the same day: the second payment is over the limit of 5 000 DH.
  const overLimit = async () => {
    const w = await world(db);
    await w.owner('SELECT app.save_ledger_settings($1::jsonb)', [JSON.stringify({ cash_deduction_mode: 'excess', cash_deduction_day_limit_centimes: 500_000, cash_deduction_month_limit_centimes: 5_000_000 })]);
    const id = await w.bill([line(1_200_000, 2000)], day(8, 2));
    const other = await w.bill([line(600_000, 2000)], day(8, 2));
    const first = await w.pay(id, 300_000, day(8, 10), { cash: true });
    const second = await w.pay(other, 300_000, day(8, 10), { cash: true });
    return { w, first, second };
  };

  it('a real change still leaves its note; it goes when the payment it speaks of is undone', async () => {
    const { w, first, second } = await overLimit();
    expect(await w.recheckNotes()).toBe(0);
    await w.cancel(first, day(8, 20)); // the second one is within the limit now
    expect(await w.recheckNotes()).toBe(1);
    await w.cancel(second, day(8, 20));
    expect(await w.recheckNotes()).toBe(0);
  });

  it('a real change made by a released settlement: same, by the release', async () => {
    const { w, first, second } = await overLimit();
    await w.cancel(first, day(8, 20));
    await w.release(second);
    expect(await w.recheckNotes()).toBe(0);
  });
});

describe('a customer who withholds more than the invoice still allows', () => {
  // 12 000 DH with 2 000 of VAT, withheld at 75 %; 1 500 already withheld on the whole; 10 800 credited: 200 of VAT left.
  const invoice = async (w: World) => {
    await w.owner("SELECT app.set_cgi_party('customer',$1,'PUBLIC_ENTITY',true,NULL,NULL)", [w.c.p.customer]);
    const id = await w.invoice([line(1_200_000, 2000)], day(8, 2), 'LISTED_SERVICE');
    await w.pay(id, 525_000, day(8, 10), { direction: 'in', fiscal: { gross_centimes: 600_000, certificate_ref: 'A1' } });
    await w.invoiceCredit(id, 2000, 0.45, day(9, 1)); // 5 400 DH: 1 100 of VAT left, 825 to withhold, 750 done
    return id;
  };
  const excess = async (w: World, id: string) =>
    (await w.owner<{ v: number }>('SELECT excess_centimes::int AS v FROM app.invoice_withheld_excess($1)', [id]))[0]!.v;
  const withheld = (net: number, gross: number, certificate_ref: string | null = 'A2') => ({ net, o: { direction: 'in' as const, fiscal: { gross_centimes: gross, ...(certificate_ref ? { certificate_ref } : {}) } } });

  it('is recorded as he paid, the excess is said and the books stay right', async () => {
    const w = await world(db);
    const id = await invoice(w);
    expect(await excess(w, id)).toBe(0);
    const p = withheld(50_000, 60_000); // 100 DH withheld where 75 were due
    const payment = await w.pay(id, p.net, day(9, 10), p.o);
    expect(await w.openOf(id, 'in')).toBe(0);
    expect(await excess(w, id)).toBe(2_500);
    const [f] = await w.admin<{ ras: number; net: number }>("SELECT (fiscal_evidence->>'ras')::int AS ras,(fiscal_evidence->>'net')::int AS net FROM payment_allocations WHERE payment_id=$1", [payment]);
    expect(f).toEqual({ ras: 10_000, net: 50_000 });
    expect(await w.recheckNotes()).toBe(0);
    // Over the two months: the 1 100 DH of VAT left are collected, 850 of them withheld.
    const total = async (side: string) => (await Promise.all([8, 9].map((m) => w.owner<{ v: number }>("SELECT vat_centimes::int AS v FROM app.ledger_vat_return(2026,$1) WHERE side='total' AND line=$2", [m, side])))).reduce((s, r) => s + r[0]!.v, 0);
    expect([await total('collected'), await total('withheld')]).toEqual([110_000, 85_000]);
    await expectLedgerClean(db, w.c.as('owner'));
    await w.owner("SELECT app.set_payment_status_once($1,$2,'in','cancelled',$3::date)", [randomUUID(), payment, day(9, 20)]);
    expect(await excess(w, id)).toBe(0);
    await expectLedgerClean(db, w.c.as('owner'));
  });

  it('needs its certificate; an amount that does not fit is still refused', async () => {
    const w = await world(db);
    const id = await invoice(w);
    const bare = withheld(50_000, 60_000, null);
    await expect(w.pay(id, bare.net, day(9, 10), bare.o)).rejects.toThrow('ras_certificate_required');
    const slip = withheld(24_000, 30_000); // 60 DH on half of what is left: 37.50 due, 75 on the whole
    await expect(w.pay(id, slip.net, day(9, 10), slip.o)).rejects.toThrow('net_settlement_mismatch');
    const plain = await w.invoice([line(1_200_000, 2000)], day(8, 3), 'LISTED_SERVICE'); // no credit note
    const over = withheld(1_000_000, 1_200_000);
    await expect(w.pay(plain, over.net, day(9, 10), over.o)).rejects.toThrow('net_settlement_mismatch');
  });

  it('a slip is refused: never more in all than the rate on the VAT of the invoice before its credit notes', async () => {
    const w = await world(db);
    await w.owner("SELECT app.set_cgi_party('customer',$1,'PUBLIC_ENTITY',true,NULL,NULL)", [w.c.p.customer]);
    const id = await w.invoice([line(1_200_000, 2000)], day(8, 2), 'LISTED_SERVICE');
    await w.pay(id, 525_000, day(8, 10), { direction: 'in', fiscal: { gross_centimes: 600_000, certificate_ref: 'A1' } });
    await w.invoiceCredit(id, 2000, 0.01, day(9, 1)); // 5 880 DH left, 735 of them to withhold
    for (const net of [464_500, 512_998, 100_000]) {
      const p = withheld(net, 588_000);
      await expect(w.pay(id, p.net, day(9, 10), p.o), String(net)).rejects.toThrow('net_settlement_mismatch');
    }
    const p = withheld(513_000, 588_000); // as if nothing had been credited: 1 500 in all
    await w.pay(id, p.net, day(9, 10), p.o);
    expect(await excess(w, id)).toBe(1_500);
  });

  // What the declared returns say of the invoice and what the books keep: 2 000 of VAT (1 600 with two rates), 75 % withheld.
  const collected = async (two: boolean, q: number, order: 'credit first' | 'payment first' | 'declared between', undo: boolean) => {
    const w = await world(db);
    await w.owner("SELECT app.set_cgi_party('customer',$1,'PUBLIC_ENTITY',true,NULL,NULL)", [w.c.p.customer]);
    const lines = two ? [line(600_000, 2000), line(660_000, 1000)] : [line(1_200_000, 2000)];
    const id = await w.invoice(lines, day(8, 2), 'LISTED_SERVICE');
    const [vat, ras] = [sum(lines, 'vat'), sum(lines, 'vat') * 0.75];
    const credit = (on: string) => w.invoiceCredit(id, 2000, q, on);
    if (order === 'credit first') await credit(day(8, 5));
    const gross = await w.openOf(id, 'in');
    const payment = await w.pay(id, gross - ras, day(8, 10), { direction: 'in', fiscal: { gross_centimes: gross, certificate_ref: 'A' } });
    if (order === 'payment first') await credit(day(8, 25));
    await w.declare(8);
    const august = await returns(w);
    if (order === 'declared between') await credit(day(9, 5));
    if (undo) await w.owner("SELECT app.set_payment_status_once($1,$2,'in','cancelled',$3::date)", [randomUUID(), payment, day(9, 20)]);
    await w.declare(9);
    expect((await returns(w)).slice(0, 1)).toEqual(august);
    const rows = await w.admin<{ side: string; line: string; rate: number; base: number; vat: number }>(
      `SELECT x.side,x.line,x.vat_rate_bp AS rate,sum(x.base_centimes)::int AS base,sum(x.vat_centimes)::int AS vat FROM vat_returns r
        CROSS JOIN LATERAL jsonb_to_recordset(r.lines) x(side text,line text,vat_rate_bp int,base_centimes bigint,vat_centimes bigint) WHERE r.company_id=$1 GROUP BY 1,2,3`, [w.company]);
    const of = (side: string) => rows.filter((r) => r.side === side).reduce((s, r) => s + r.vat, 0);
    const [t] = await w.admin<{ due: number; credit: number; used: number }>('SELECT sum(due_centimes)::int AS due,sum(credit_centimes)::int AS credit,sum(credit_used_centimes)::int AS used FROM vat_returns WHERE company_id=$1', [w.company]);
    const account = async (code: string) =>
      (await w.admin<{ v: number }>('SELECT coalesce(sum(l.debit_centimes-l.credit_centimes),0)::int AS v FROM ledger_lines l JOIN ledger_accounts a ON (a.company_id,a.id)=(l.company_id,l.account_id) WHERE l.company_id=$1 AND a.code LIKE $2', [w.company, `${code}%`]))[0]!.v;
    // Where the withholding waits until the return takes it: read from the entry of the payment.
    const [held] = await w.admin<{ code: string }>("SELECT a.code FROM ledger_lines l JOIN ledger_entries e ON e.id=l.entry_id JOIN ledger_accounts a ON a.id=l.account_id WHERE e.company_id=$1 AND l.debit_centimes=$2 AND a.code LIKE '34%' AND a.code NOT LIKE '342%' LIMIT 1", [w.company, ras]);
    const left = vat - Math.round(lines[0]!.vat * q);
    for (const l of lines) {
      const sales = rows.find((r) => r.line === 'sales' && r.rate === l.rate) ?? { base: 0, vat: 0 };
      const share = l.rate === 2000 ? 1 - q : 1;
      expect(sales.base, `base ${l.rate}`).toBe(undo ? 0 : Math.round((l.gross - l.vat) * share));
      expect(sales.vat, `VAT ${l.rate}`).toBeLessThanOrEqual(Math.round(l.vat * share));
      expect(sales.vat).toBeGreaterThanOrEqual(0);
    }
    expect({ collected: of('collected'), withheld: of('withheld'), net: t!.due + t!.used - t!.credit }).toEqual(undo ? { collected: 0, withheld: 0, net: 0 } : { collected: left, withheld: ras, net: left - ras });
    expect(await account('4455')).toBe(undo ? 0 - left : 0); // undone: the VAT of what is owed again
    expect(held).toBeDefined();
    expect(await account(held!.code)).toBe(0);
    await expectLedgerClean(db, w.c.as('owner'));
  };
  for (const order of ['credit first', 'payment first', 'declared between'] as const)
    for (const undo of [false, true])
      it(`the return never collects more than the VAT left: ${order}${undo ? ', then undone' : ''}`, async () => {
        for (const [two, q] of [[false, 0.2], [false, 0.3], [false, 0.6], [true, 0.3], [true, 0.6]] as const) await collected(two, q, order, undo);
        if (order !== 'credit first') for (const q of [0.9, 1]) await collected(false, q, order, undo);
      }, 120_000);

  it('says nothing to a member who does not see the payments, or for another company', async () => {
    const [w, other] = [await world(db), await world(db)];
    const id = await invoice(w);
    const p = withheld(50_000, 60_000);
    await w.pay(id, p.net, day(9, 10), p.o);
    expect(await excess(other, id)).toBe(0);
    const [v] = await db.asUser(w.c.as('worker'), (q) => q<{ v: number }>('SELECT excess_centimes::int AS v FROM app.invoice_withheld_excess($1)', [id]));
    expect(v!.v).toBe(0);
  });
});

it('upgrade: declared months and settlements untouched, the needless notes go, the others stay', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'settlement-follow-up-'));
  let t: TestDb | undefined;
  try {
    const file = readdirSync(MIGRATIONS_DIR).find((f) => f.startsWith('1620_'))!;
    for (const f of readdirSync(MIGRATIONS_DIR)) if (/^\d{4}_.*\.sql$/.test(f) && f < file) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    t = await createTestDb(dir);
    const [w, seller, real, odd] = [await world(t), await world(t), await world(t), await world(t)];
    const id = await outOfOrder(w, BILLS[1]!);
    await w.declare(8);
    const sale = await seller.invoice(BILLS[0]!, day(8, 2));
    await seller.pay(sale, 333_333, day(9, 20), { direction: 'in' });
    await seller.pay(sale, 100_001, day(9, 10), { direction: 'in' });
    expect(await seller.recheckNotes()).toBeGreaterThan(0);
    await real.owner('SELECT app.save_ledger_settings($1::jsonb)', [JSON.stringify({ cash_deduction_mode: 'excess', cash_deduction_day_limit_centimes: 500_000, cash_deduction_month_limit_centimes: 5_000_000 })]);
    const [b1, b2] = [await real.bill([line(1_200_000, 2000)], day(8, 2)), await real.bill([line(600_000, 2000)], day(8, 2))];
    const first = await real.pay(b1, 300_000, day(8, 10), { cash: true });
    await real.pay(b2, 300_000, day(8, 10), { cash: true });
    await real.cancel(first, day(8, 20));
    expect(await real.recheckNotes()).toBe(1);
    // A row nobody can read: its evidence lost its terms and lines.
    const torn = await odd.bill(BILLS[0]!, day(8, 2));
    await odd.pay(torn, 333_333, day(9, 20));
    await odd.pay(torn, 100_001, day(9, 10));
    await odd.admin('ALTER TABLE payment_allocations DISABLE TRIGGER USER');
    await odd.admin(`UPDATE payment_allocations SET fiscal_evidence='{"gross":"x","lines":7}' WHERE company_id=$1`, [odd.company]);
    await odd.admin('ALTER TABLE payment_allocations ENABLE TRIGGER USER');
    const oddNotes = await odd.recheckNotes();
    const before = { returns: await returns(w), stored: await w.admin('SELECT id,fiscal_evidence FROM payment_allocations WHERE company_id=$1 ORDER BY id', [w.company]),
      entries: await w.admin('SELECT to_jsonb(e) AS e FROM ledger_entries e WHERE company_id=$1 ORDER BY seq', [w.company]) };

    copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
    expect(await migrate(t.db, dir)).toEqual(['1620']);

    expect(await returns(w)).toEqual(before.returns);
    expect(await w.admin('SELECT id,fiscal_evidence FROM payment_allocations WHERE company_id=$1 ORDER BY id', [w.company])).toEqual(before.stored);
    expect(await w.admin('SELECT to_jsonb(e) AS e FROM ledger_entries e WHERE company_id=$1 ORDER BY seq', [w.company])).toEqual(before.entries);
    expect(await seller.recheckNotes()).toBe(0);
    expect(await real.recheckNotes()).toBe(1);
    expect(await odd.recheckNotes()).toBe(oddNotes);
    // The centime missing from August comes in September.
    await w.declare(9);
    expect((await returns(w)).slice(0, 1)).toEqual(before.returns);
    expect(await declared(w, id)).toEqual(vatOf(BILLS[1]!));
    await expectLedgerClean(t, w.c.as('owner'));
    expect(await migrate(t.db, dir)).toEqual([]);
  } finally {
    await t?.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
