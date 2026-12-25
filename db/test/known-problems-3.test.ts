// 1622: a paper undone before 1621 cleared on an earlier day, a deduction already declared, the store of a material usage, and
// readers that go through the history and the allocations once.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { day, line, world, type World } from './fixtures/vat-world.js';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.db.close(); });
const sql = <T extends object = { v: string }>(c: InvoicingCo, text: string, args: unknown[] = []) => t.asUser(c.as('owner'), (q) => q<T>(text, args));
const val = async (c: InvoicingCo, text: string, args: unknown[] = []) => (await sql(c, text, args))[0]!.v;

describe('a cheque undone while its later date stayed (before 1621)', () => {
  /** A cheque of 2 September cleared on 10 September, undone, with the date of the clearing left on the payment. */
  async function undone(to: 'recorded' | 'deposited' = 'recorded') {
    const w = await world(t, { regime: 'encaissement' });
    const [account, key] = [randomUUID(), randomUUID()];
    await t.asAdmin(async (q) => {
      await q('INSERT INTO company_file_keys(id,company_id,wrapped_key) VALUES ($1,$2,$3)', [key, w.company, 'test:' + Buffer.alloc(60).toString('base64')]);
      await q(`INSERT INTO bank_accounts(company_id,id,label,bank_name,rib_key_id,rib_enc,rib_last4) VALUES ($1,$2,'Compte fictif','Banque fictive',$3,$4,'0000')`,
        [w.company, account, key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56)])]);
    });
    const doc = await w.invoice([line(120_000, 2000)], day(8, 2));
    const id = await val(w.c, "SELECT app.record_customer_payment_once($1,$2,'cheque',120000,$3,$4,NULL,$5::jsonb)::text AS v", [randomUUID(), w.c.p.customer, day(9, 2),
      JSON.stringify({ number: '8001', bank_name: 'Banque fictive', drawer_name: 'Client fictif' }), JSON.stringify([{ document_id: doc, amount_centimes: 120_000 }])]);
    if (to === 'deposited') await sql(w.c, "SELECT app.set_payment_status($1,'deposited',$2)", [id, day(9, 3)]);
    const rows: [string, string, number][] = [[day(9, 10), 'CHQ 8001 A', 120_000], [day(9, 4), 'CHQ 8001', 120_000], [day(9, 5), 'CHQ 8001 REJET', -120_000]];
    const statement = await val(w.c, 'SELECT app.bank_statement_grid_once($1,$2,$3,$4,0,$5,$6)::text AS v', [randomUUID(), account, day(9, 1), day(9, 30), 120_000,
      JSON.stringify(rows.map(([on, label, amount]) => [on, label, String(amount), null]))]);
    const [wrong, right, back] = (await sql<{ id: string }>(w.c, 'SELECT id::text FROM app.bank_lines($1)', [statement])).map((l) => l.id);
    const clear = (l: string) => sql(w.c, 'SELECT app.bank_confirm_once($1,$2,$3)', [randomUUID(), l, JSON.stringify([{ kind: 'payment', id, amount: '120000', action: 'clear' }])]);
    await clear(wrong!);
    await sql(w.c, 'SELECT app.bank_undo_once($1,(SELECT id FROM app.bank_line_matches($2) LIMIT 1))', [randomUUID(), wrong]);
    await w.admin('UPDATE payments SET status_changed_on=$2 WHERE id=$1', [id, day(9, 10)]);
    const choices = async (l: string) => (await sql<{ target_id: string; action: string }>(w.c, 'SELECT target_id::text,action FROM app.bank_line_choices($1)', [l])).filter((x) => x.target_id === id).map((x) => x.action);
    const history = async () => (await w.admin<{ n: number }>('SELECT count(*)::int AS n FROM payment_status_history WHERE payment_id=$1', [id]))[0]!.n;
    const now = async () => (await w.admin<{ v: string }>("SELECT status::text||' '||status_changed_on AS v FROM payments WHERE id=$1", [id]))[0]!.v;
    const step = (status: string, on: string) => sql(w.c, 'SELECT app.set_payment_status($1,$2::app.payment_status,$3)', [id, status, on]);
    return { w, id, right: right!, back: back!, clear, choices, history, now, step };
  }

  it('is offered on the bank line of the true day and cleared from it, the rows of its history kept', async () => {
    const x = await undone();
    const before = await x.history();
    expect(await x.now()).toBe(`recorded ${day(9, 10)}`);
    expect(await x.choices(x.right)).toEqual(['clear']);
    await x.clear(x.right);
    expect(await x.now()).toBe(`cleared ${day(9, 4)}`);
    expect(await x.history()).toBe(before + 1);
    await expectLedgerClean(t, x.w.c.as('owner'));
  });

  it('is cleared or bounced by hand on an earlier day, never before the day it was really recorded or deposited', async () => {
    const [a, b] = [await undone(), await undone('deposited')];
    await expect(a.step('cleared', day(9, 1))).rejects.toThrow('invalid_date');
    await a.step('cleared', day(9, 3));
    await expect(b.step('bounced', day(9, 2))).rejects.toThrow('invalid_date');
    expect(await b.choices(b.back)).toContain('bounce');
    await b.step('bounced', day(9, 4));
    for (const x of [a, b]) await expectLedgerClean(t, x.w.c.as('owner'));
  });
});

describe('a deduction already declared', () => {
  /** September when the rows of August of this bill are found today with another base, VAT or part lost. */
  const found = async (w: World, bill: string, off: { base?: number; vat?: number; lost?: number }) => (await w.admin<{ base: number; vat: number }>(
    `WITH cur AS (SELECT jsonb_agg(CASE WHEN (d->>'r_eff')::date<'2026-09-01' AND d->>'r_doc'=$5 THEN d||jsonb_build_object('r_base',(d->>'r_base')::int+$2::int,'r_vat',(d->>'r_vat')::int+$3::int,'r_lost',(d->>'r_lost')::int+$4::int) ELSE d END) AS j
                    FROM jsonb_array_elements(app._ledger_vat_ded_json($1,'2026-09-30')) d)
     SELECT (x->>'base')::int AS base,(x->>'vat')::int AS vat
       FROM cur,jsonb_array_elements(app._ledger_vat_ded_period($1,'2026-09-01','2026-09-30',app._ledger_vat_ded_declared($1,'2026-09-01',cur.j))) x ORDER BY 2,1`,
    [w.company, off.base ?? 0, off.vat ?? 0, off.lost ?? 0, bill])).map((r) => [r.base, r.vat]);

  it('does not come back for the rounding of its base; anything else still does', async () => {
    const w = await world(t);
    const id = await w.bill([line(58_460, 1000)], day(8, 1));
    await w.pay(id, 20_000, day(8, 5));
    const other = await w.bill([line(120_000, 2000)], day(8, 1));
    await w.pay(other, 50_000, day(8, 5));
    await w.declare(8);
    await w.pay(other, await w.openOf(other), day(9, 9));
    const own = await found(w, id, {});
    expect(own).toHaveLength(1);
    for (const base of [5, -5, 99, -99]) expect(await found(w, id, { base }), String(base)).toEqual(own);
    expect(await found(w, id, { base: 100 })).toEqual([[100, 0], ...own]);
    expect(await found(w, id, { base: 5, vat: 1 })).toEqual([[5, 1], ...own]);
    expect(await found(w, id, { base: 5, lost: 1 })).toEqual([[5, 0], ...own]);
    // a bill with a payment since then keeps every difference, so its rows still add up to it
    expect(await found(w, other, { base: 5 })).toEqual([[5, 0], ...own]);
    // The list and the figures of a return both go through it.
    const calls = await w.admin<{ f: string }>("SELECT proname AS f FROM pg_proc WHERE prosrc LIKE '%app._ledger_vat_ded_declared(%' ORDER BY 1");
    expect(calls.map((r) => r.f)).toEqual(['_ledger_vat_compute_filing', '_ledger_vat_ded_period']);
    await w.declare(9);
    await expectLedgerClean(t, w.c.as('owner'));
  });

  it('a few centimes really paid or credited since then are in the list, even with no VAT', async () => {
    const w = await world(t);
    const [paid, credited] = [await w.bill([line(120_000, 2000)], day(8, 1)), await w.bill([line(120_000, 2000)], day(8, 1))];
    const [pay] = await w.owner<{ id: string }>("SELECT app.record_supplier_payment_once($1,$2,'transfer',50000,$3,'{}',NULL,$4::jsonb) AS id",
      [randomUUID(), w.c.p.supplier, day(8, 5), JSON.stringify([{ document_id: paid, amount_centimes: 49_999 }])]);
    await w.pay(credited, 120_000, day(8, 5));
    await w.declare(8);
    expect(await found(w, paid, {})).toEqual([]);
    await w.owner("SELECT app.allocate_payment_once($1,'out',$2,$3,1)", [randomUUID(), pay!.id, paid]);
    expect(await found(w, paid, {})).toEqual([[1, 0]]);
    await w.bill([line(2, 2000)], day(9, 3), credited);
    expect(await found(w, paid, {})).toEqual([[-2, 0], [1, 0]]);
    await w.declare(9);
    await expectLedgerClean(t, w.c.as('owner'));
  });

  it('is still lowered by a credit note of a few centimes, base and VAT', async () => {
    const w = await world(t);
    const id = await w.bill([line(120_000, 2000)], day(8, 1));
    await w.pay(id, 120_000, day(8, 5));
    await w.declare(8);
    await w.bill([line(60, 2000)], day(9, 3), id); // 50 centimes and 10 of VAT
    const [r] = await sql<{ v: { deductions: { ht_centimes: number; vat_centimes: number }[] } }>(w.c, "SELECT app.ledger_vat_review(2026,9,'monthly') AS v");
    expect(r!.v.deductions.map((x) => [x.ht_centimes, x.vat_centimes])).toEqual([[-50, -10]]);
    await w.declare(9);
    await expectLedgerClean(t, w.c.as('owner'));
  });
});

it('material taken at the station: never the damaged store; without a store, the default one', async () => {
  const c = await seedInvoicing(t, 'Atelier fictif');
  const run = await val(c, 'SELECT app.create_production_run($1,1::numeric)::text AS v', [c.prod.product]);
  const second = randomUUID();
  await t.asAdmin((q) => q("INSERT INTO locations(id,company_id,name,kind) VALUES ($1,$2,'Dépôt 2','warehouse')", [second, c.co.companyId]));
  const damaged = (await t.asAdmin((q) => q<{ id: string }>("SELECT id::text FROM locations WHERE company_id=$1 AND kind='damaged'", [c.co.companyId])))[0]!.id;
  const use = (store: string | null, event = randomUUID()) => val(c,
    "SELECT app.propose_material_usage($1,$2,$3,$4,1::numeric,'used','tap_count',$5,NULL,NULL,$6)::text AS v", [event, run, c.cat.screw, c.cat.piece, c.prod.e1, store]);
  const storeOf = async (id: string) => (await t.asAdmin((q) => q<{ v: string }>('SELECT location_id::text AS v FROM material_usages WHERE id=$1', [id])))[0]!.v;
  await expect(use(damaged)).rejects.toThrow('invalid_movement');
  await expect(use(randomUUID())).rejects.toThrow('not_found');
  const event = randomUUID();
  const first = await use(second, event);
  expect(await storeOf(first)).toBe(second);
  expect(await use(damaged, event)).toBe(first); // an answer already given is replayed
  expect(await storeOf(await use(null))).toBe(c.cat.warehouse);
});

describe('one customer with many cheques: every source is read once, not once per invoice or payment', () => {
  const N = 90;
  let c: InvoicingCo;
  let expected: { open: number; free: number; bounced: number };
  beforeAll(async () => {
    const w = await world(t, { regime: 'encaissement' });
    c = w.c;
    expected = { open: 0, free: 0, bounced: 0 };
    for (let i = 0; i < N; i++) {
      const doc = await w.invoice([line(120_000 + 6 * i, 2000)], day(8, 1 + Math.floor(i / 4)));
      // 50 000 on the invoice and 1 000 kept on the account; one in ten comes back unpaid, one in nine is cleared
      const id = await val(c, "SELECT app.record_customer_payment_once($1,$2,'cheque',51000,$3,$4,NULL,$5::jsonb)::text AS v", [randomUUID(), c.p.customer, day(9, 1),
        JSON.stringify({ number: String(5000 + i), bank_name: 'Banque fictive', drawer_name: 'Client fictif' }), JSON.stringify([{ document_id: doc, amount_centimes: 50_000 }])]);
      const back = i % 10 === 0;
      if (back || i % 9 === 0) await sql(c, 'SELECT app.set_payment_status($1,$2::app.payment_status,$3)', [id, back ? 'bounced' : 'cleared', day(9, 5)]);
      expected.open += 120_000 + 6 * i - (back ? 0 : 50_000);
      expected.free += back ? 0 : 1000;
      expected.bounced += back ? 1 : 0;
    }
    await t.db.exec('ANALYZE');
  });

  /** The most times a call goes through one of the lists it has built (documents, allocations, refunds). */
  type Plan = { 'CTE Name'?: string; 'Actual Loops': number; Plans?: Plan[] };
  async function plan(fn: string, lists: string[], params: Record<string, string>) {
    return t.asAdmin(async (q) => {
      await q("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true),set_config('search_path','app, public',true)", [c.co.companyId, c.co.userIds.owner]);
      let body = (await q<{ s: string }>('SELECT prosrc AS s FROM pg_proc WHERE oid=$1::regprocedure', [fn]))[0]!.s;
      for (const [name, value] of Object.entries(params)) body = body.replace(new RegExp(`\\b${name}\\b`, 'g'), value);
      const [r] = await q<{ 'QUERY PLAN': { Plan: Plan }[] }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${body}`);
      const loops = (p: Plan): number => Math.max(lists.includes(p['CTE Name'] ?? '') ? p['Actual Loops'] : 0, ...(p.Plans ?? []).map(loops));
      return loops(r!['QUERY PLAN'][0]!.Plan);
    });
  }
  /** How many times a call goes to a table or one of its indexes. */
  const reads = (table: string, text: string, args: unknown[]) => t.asAdmin(async (q) => {
    const count = async () => (await q<{ n: number }>('SELECT (coalesce(seq_scan,0)+coalesce(idx_scan,0))::int AS n FROM pg_stat_xact_user_tables WHERE relid=$1::regclass', [`public.${table}`]))[0]!.n;
    await q("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)", [c.co.companyId, c.co.userIds.owner]);
    const before = await count();
    await q(text, args);
    return (await count()) - before;
  });

  it('the history of the payments, for the open documents and the entries to post', async () => {
    expect(await reads('payment_status_history', "SELECT count(*) FROM app._document_open_rows_for($1,'in',NULL,NULL,$2)", [c.co.companyId, day(12, 1)])).toBeLessThan(N / 10); // 1621: 171
    expect(await reads('payment_status_history', 'SELECT count(*) FROM app._ledger_pending_events($1)', [c.co.companyId])).toBeLessThan(1.5 * N); // 1621: 191
  });

  it('the invoices, the allocations and the refunds, for the reminders, the ageing and the credit in use', async () => {
    const LISTS = ['credits', 'allocs', 'refunds'];
    const [company, on] = [`'${c.co.companyId}'::uuid`, `'${day(12, 1)}'::date`];
    expect(await plan('app._collection_on_account(uuid,uuid[],date)', LISTS, { p_company: company, p_customers: 'NULL::uuid[]', p_as_of: on })).toBe(1); // 1621: N
    expect(await plan('app._aging(text,date)', LISTS, { p_direction: "'in'::text", p_as_of: on })).toBe(1); // 1621: N
    expect(await plan('app._credit_rows(uuid[],uuid)', ['docs'], { p_customers: `ARRAY['${c.p.customer}'::uuid]`, p_exclude_order: 'NULL::uuid' })).toBe(1); // 1621: once per cheque that came back
  });

  it('the amounts, to the centime', async () => {
    const [aged] = await sql<{ o: number; f: number }>(c, 'SELECT total_open_centimes::float8 AS o,unallocated_centimes::float8 AS f FROM app.receivables_aging(app.today())');
    expect(aged).toEqual({ o: expected.open, f: expected.free });
    const [queue] = await sql<{ o: number; f: number }>(c, 'SELECT total_open_centimes::float8 AS o,on_account_centimes::float8 AS f FROM app.collection_queue()');
    expect(queue).toEqual({ o: expected.open, f: expected.free });
    const [credit] = await t.asUser(c.as('owner'), (q) => q<{ n: number; o: boolean }>('SELECT bounced_count AS n,bounced_unsettled AS o FROM app.customer_exposure($1)', [c.p.customer]));
    expect(credit).toEqual({ n: expected.bounced, o: true });
    await expectLedgerClean(t, c.as('owner'));
  });
});
