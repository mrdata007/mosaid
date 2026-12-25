// 1621: a cheque cleared on the wrong bank line, undone, then followed by any other step, on an earlier day too. Two companies do
// the same things; only one makes the wrong match and undoes it. Everything that says where a payment was on a day must answer
// the same for both, day by day, and the history keeps the rows.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb } from '../src/testing.js';
import { day, line, world, type World } from './fixtures/vat-world.js';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.db.close(); });

type Way = 'in' | 'out';
type Next = 'line' | 'hand' | 'bounced' | 'cancelled' | 'none';
type Case = { way: Way; next: Next; on: number; undone: number; amount: number; doc: string; paper: string; wrong: string[]; right: string };
const WRONG = 10; // the day of the wrong lines (September)
const DAYS = [day(8, 25), day(9, 3), day(9, 4), day(9, 7), day(9, 10), day(9, 12), day(9, 15), day(9, 30), day(12, 31)];

async function bank(o: { live?: boolean } = {}) {
  const w = await world(t, { regime: 'encaissement', ...o });
  const [account, key] = [randomUUID(), randomUUID()];
  await t.asAdmin(async (q) => {
    await q('INSERT INTO company_file_keys(id,company_id,wrapped_key) VALUES ($1,$2,$3)', [key, w.company, 'test:' + Buffer.alloc(60).toString('base64')]);
    await q(`INSERT INTO bank_accounts(company_id,id,label,bank_name,rib_key_id,rib_enc,rib_last4) VALUES ($1,$2,'Compte fictif','Banque fictive',$3,$4,'0000')`,
      [w.company, account, key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56)])]);
  });
  return { w, account };
}
type Bank = Awaited<ReturnType<typeof bank>>;
const val = async (b: Bank, sql: string, args: unknown[] = []) => (await b.w.owner<{ v: string }>(sql, args))[0]!.v;
const lines = async (b: Bank, rows: [string, string, number][]) => {
  const id = await val(b, 'SELECT app.bank_statement_grid_once($1,$2,$3,$4,0,$5,$6)::text AS v', [randomUUID(), b.account, day(9, 1), day(9, 30),
    rows.reduce((s, r) => s + r[2], 0), JSON.stringify(rows.map(([on, label, amount]) => [on, label, String(amount), null]))]);
  return (await b.w.owner<{ id: string }>('SELECT id::text FROM app.bank_lines($1)', [id])).map((l) => l.id);
};
const confirm = (b: Bank, l: string, id: string, amount: number, kind = 'payment') =>
  b.w.owner('SELECT app.bank_confirm_once($1,$2,$3)', [randomUUID(), l, JSON.stringify([{ kind, id, amount: String(amount), action: 'clear' }])]);
const undo = async (b: Bank, l: string) =>
  b.w.owner('SELECT app.bank_undo_once($1,(SELECT id FROM app.bank_line_matches($2) LIMIT 1))', [randomUUID(), l]);
const paper = (b: Bank, way: Way, number: string, amount: number, doc: string) =>
  val(b, `SELECT app.record_${way === 'in' ? 'customer' : 'supplier'}_payment_once($1,$2,'cheque',$3,$4,$5,NULL,$6::jsonb)::text AS v`, [randomUUID(),
    way === 'in' ? b.w.c.p.customer : b.w.c.p.supplier, amount, day(8, 20),
    JSON.stringify(way === 'in' ? { number, bank_name: 'Banque fictive', drawer_name: 'Client fictif' } : { number }), JSON.stringify([{ document_id: doc, amount_centimes: amount }])]);
const step = (b: Bank, id: string, status: string, on: string) => b.w.owner('SELECT app.set_payment_status($1,$2::app.payment_status,$3)', [id, status, on]);

/** The same documents, papers and bank lines in every company. */
async function prepare(b: Bank): Promise<Case[]> {
  const list: Omit<Case, 'doc' | 'paper' | 'wrong' | 'right'>[] = [];
  let n = 0;
  for (const way of ['in', 'out'] as const) {
    for (const next of ['line', 'hand', 'bounced', 'cancelled'] as const) for (const on of [4, WRONG, 15]) list.push({ way, next, on, undone: on === 4 ? 2 : 1, amount: 100_000 + 1_000 * ++n });
    list.push({ way, next: 'none', on: 0, undone: 2, amount: 100_000 + 1_000 * ++n });
  }
  const cases: Case[] = [];
  for (const [i, c] of list.entries()) {
    const doc = await (c.way === 'in' ? b.w.invoice([line(c.amount, 2000)], day(8, 2)) : b.w.bill([line(c.amount, 2000)], day(8, 2)));
    cases.push({ ...c, doc, paper: await paper(b, c.way, String(7001 + i), c.amount, doc), wrong: [], right: '' });
  }
  const sign = (c: Case) => (c.way === 'in' ? c.amount : -c.amount);
  const rows = cases.flatMap((c, i): [string, string, number][] => [
    [day(9, WRONG), `CHQ ${7001 + i} A`, sign(c)], [day(9, WRONG), `CHQ ${7001 + i} B`, sign(c)], [day(9, c.on || 28), `CHQ ${7001 + i}`, sign(c)]]);
  const ids = await lines(b, rows);
  cases.forEach((c, i) => { c.wrong = ids.slice(3 * i, 3 * i + 2); c.right = ids[3 * i + 2]!; });
  return cases;
}
async function wrongThenUndone(b: Bank, cases: Case[], between?: () => Promise<void>) {
  for (const c of cases) for (const l of c.wrong.slice(0, c.undone - 1)) { await confirm(b, l, c.paper, c.amount); await undo(b, l); }
  for (const c of cases) await confirm(b, c.wrong[1]!, c.paper, c.amount);
  await between?.();
  for (const c of cases) await undo(b, c.wrong[1]!);
}
async function follow(b: Bank, cases: Case[]) {
  for (const c of cases) {
    if (c.next === 'line') await confirm(b, c.right, c.paper, c.amount);
    else if (c.next !== 'none') await step(b, c.paper, c.next === 'hand' ? 'cleared' : c.next, day(9, c.on));
  }
}

/** Everything read about these payments, with what differs from one company to the other (ids, dates of typing) left out. */
async function readers(w: World, cases: { doc: string; paper: string; amount: number; way: Way }[]) {
  const [docs, papers] = [cases.map((c) => c.doc), cases.map((c) => c.paper)];
  const out: Record<string, unknown> = {};
  const own = (name: string, sql: string, args: unknown[] = []) => w.owner<Record<string, unknown>>(sql, args).then((r) => { out[name] = r; });
  const adm = (name: string, sql: string, args: unknown[] = []) => w.admin<Record<string, unknown>>(sql, args).then((r) => { out[name] = r; });
  for (const d of DAYS) {
    for (const way of ['in', 'out']) {
      await own(`documents ${way} ${d}`, `SELECT x.n,to_jsonb(o)-'document_id'-'partner_id' AS o FROM app.document_open($1,$2::uuid[],$3) o JOIN unnest($2::uuid[]) WITH ORDINALITY x(id,n) ON x.id=o.document_id ORDER BY 1`,
        [way, cases.flatMap((c) => (c.way === way ? [c.doc] : [])), d]);
      await own(`books by partner ${way} ${d}`, `SELECT expected_centimes,actual_centimes FROM app.ledger_checks_by_partner($1,$2) ORDER BY 1,2`, [way === 'in' ? 'customer' : 'supplier', d]);
    }
    await own(`customers ${d}`, `SELECT to_jsonb(a)-'customer_id' AS a FROM app.receivables_aging($1) a`, [d]);
    await own(`suppliers ${d}`, `SELECT to_jsonb(a)-'supplier_id' AS a FROM app.payables_aging($1) a`, [d]);
    await own(`late ${d}`, `SELECT x.n,l.open_centimes,l.settled_on::text,l.days_to_pay,l.band FROM app.late_supplier_bills($2) l JOIN unnest($1::uuid[]) WITH ORDINALITY x(id,n) ON x.id=l.bill_id ORDER BY 1`, [docs, d]);
    await own(`checks ${d}`, // 'balanced' adds every debit, an entry and its reversal included: only its difference is compared
      "SELECT split_part(code,':',1) AS code,diff_centimes,CASE WHEN code<>'balanced' THEN actual_centimes END AS v FROM app.ledger_checks($1) ORDER BY 1,2,3", [d]);
    await own(`vat ${d}`, 'SELECT * FROM app.vat_settled_summary_range($1,$2) ORDER BY 1', [day(8, 1), d]);
    await adm(`payment day ${d}`, 'SELECT x.n,app._payment_loi_69_21_date($1,x.id,$3)::text AS v FROM unnest($2::uuid[]) WITH ORDINALITY x(id,n) ORDER BY 1', [w.company, papers, d]);
    await adm(`on account ${d}`, `SELECT to_jsonb(a)-'customer_id' AS a FROM app._collection_on_account($1,NULL,$2) a`, [w.company, d]);
    await adm(`deducted ${d}`, 'SELECT x.n,r_eff::text,r_rate,r_base,r_vat,r_lost FROM app._ledger_vat_ded_state($1,$3) s JOIN unnest($2::uuid[]) WITH ORDINALITY x(id,n) ON x.id=s.r_doc ORDER BY 1,2,3', [w.company, docs, d]);
    await adm(`accounts ${d}`, `SELECT a.code,sum(l.debit_centimes-l.credit_centimes)::bigint AS v FROM ledger_lines l JOIN ledger_accounts a ON (a.company_id,a.id)=(l.company_id,l.account_id)
      WHERE l.company_id=$1 AND l.entry_date<=$2 GROUP BY 1 HAVING sum(l.debit_centimes-l.credit_centimes)<>0 ORDER BY 1`, [w.company, d]);
  }
  await adm('payments', 'SELECT x.n,p.status::text,p.status_changed_on::text FROM payments p JOIN unnest($1::uuid[]) WITH ORDINALITY x(id,n) ON x.id=p.id ORDER BY 1', [papers]);
  await own('reminders', 'SELECT total_open_centimes,unpaused_open_centimes,on_account_centimes,invoice_count FROM app.collection_queue()');
  await own('exposure', `SELECT to_jsonb(e)-'customer_id' AS e FROM app.customer_exposure($1) e`, [w.c.p.customer]);
  await own('statement', `SELECT regexp_replace(app.customer_statement($1,$2,$3)::text,'[0-9a-f]{8}-[0-9a-f-]{27}|\\d{4}-\\d\\d-\\d\\dT[^"]*','','g') AS v`, [w.c.p.customer, day(8, 1), day(12, 31)]);
  for (const status of ['pending','bounced']) {
    await own(`papers ${status}`, `SELECT v FROM (SELECT regexp_replace(i::text,'[0-9a-f]{8}-[0-9a-f-]{27}','','g') AS v FROM jsonb_array_elements(app.money_instrument_exposure($1,1)->'items') i) x ORDER BY 1`, [status]);
  }
  return out;
}
const same = (got: Record<string, unknown>, want: Record<string, unknown>) => { for (const k of Object.keys(want)) expect(got[k], k).toEqual(want[k]); };

describe('after an undo, every reader answers as if the wrong match had never been made', () => {
  it('cleared from another line or by hand, bounced or cancelled, before, on and after the wrong day, customer and supplier, undone once or twice', async () => {
    const [control, tried] = [await bank(), await bank()];
    const [straight, cases] = [await prepare(control), await prepare(tried)];
    await wrongThenUndone(tried, cases);
    same(await readers(tried.w, cases), await readers(control.w, straight)); // nothing else done yet
    await follow(control, straight);
    await follow(tried, cases);
    same(await readers(tried.w, cases), await readers(control.w, straight));
    // the record is kept: recorded, each wrong clearing and its way back, then the real step
    const history = await tried.w.admin<{ n: number; c: number }>('SELECT x.n::int,count(*)::int AS c FROM payment_status_history h JOIN unnest($1::uuid[]) WITH ORDINALITY x(id,n) ON x.id=h.payment_id GROUP BY 1 ORDER BY 1', [cases.map((c) => c.paper)]);
    expect(history.map((h) => h.c)).toEqual(cases.map((c) => 1 + 2 * c.undone + (c.next === 'none' ? 0 : 1)));
    await tried.w.declare(8);
    await tried.w.declare(9);
    await control.w.declare(8);
    await control.w.declare(9);
    expect(await tried.w.filed()).toEqual(await control.w.filed());
    await expectLedgerClean(t, tried.w.c.as('owner'));
  }, 600_000);

  it('a whole deposit slip, then its cheques on another line or one by one', async () => {
    const run = async (undone: number) => {
      const b = await bank();
      const cases: Case[] = [];
      const slips: string[] = [];
      for (const s of [0, 1]) {
        const group: Case[] = [];
        for (const k of [0, 1, 2]) {
          const amount = 50_000 + 1_000 * (3 * s + k);
          const doc = await b.w.invoice([line(amount, 2000)], day(8, 2));
          group.push({ way: 'in', next: 'none', on: 4, undone, amount, doc, paper: await paper(b, 'in', `R-${s}${k}`, amount, doc), wrong: [], right: '' });
        }
        const slip = await val(b, 'SELECT app.save_bank_deposit($1)::text AS v', [JSON.stringify({ payment_ids: group.map((c) => c.paper) })]);
        await b.w.owner('SELECT app.bank_deposit_done_once($1,$2,$3)', [randomUUID(), slip, day(8, 25)]);
        slips.push(slip);
        cases.push(...group);
      }
      const total = (s: number) => cases.slice(3 * s, 3 * s + 3).reduce((x, c) => x + c.amount, 0);
      const ids = await lines(b, [0, 1].flatMap((s): [string, string, number][] => [[day(9, WRONG), `REMISE ${s} A`, total(s)], [day(9, WRONG), `REMISE ${s} B`, total(s)], [day(9, 4), `REMISE ${s}`, total(s)]]));
      for (const s of [0, 1]) for (let i = 0; i < undone; i++) { await confirm(b, ids[3 * s + i]!, slips[s]!, total(s), 'deposit'); await undo(b, ids[3 * s + i]!); }
      await confirm(b, ids[2]!, slips[0]!, total(0), 'deposit');
      await step(b, cases[3]!.paper, 'cleared', day(9, 4));
      await step(b, cases[4]!.paper, 'bounced', day(9, 5));
      await expectLedgerClean(t, b.w.c.as('owner'));
      return readers(b.w, cases);
    };
    const control = await run(0);
    same(await run(1), control);
    same(await run(2), control);
  }, 600_000);

  it('books switched on after, or paused in between: the same accounts at the end', async () => {
    const settled = async (o: { live: boolean; wrong: boolean; paused?: 'before' | 'between' }) => {
      const b = await bank({ live: o.live });
      const cases = await prepare(b);
      const pause = () => b.w.owner('SELECT app.ledger_pause()').then(() => undefined);
      if (o.paused === 'before') await pause();
      if (o.wrong) await wrongThenUndone(b, cases, o.paused === 'between' ? pause : undefined);
      else if (o.paused === 'between') await pause();
      await follow(b, cases);
      if (!o.live || o.paused) { // what the switch-on and the end of a pause both do
        await ledgerOn(t, b.w.company, '2026-08-01');
        await b.w.admin('SELECT app._ledger_replay($1,$2)', [b.w.company, '2026-08-01']);
      }
      await expectLedgerClean(t, b.w.c.as('owner'));
      return readers(b.w, cases);
    };
    const control = await settled({ live: true, wrong: false });
    same(await settled({ live: true, wrong: true, paused: 'between' }), control);
    same(await settled({ live: true, wrong: true, paused: 'before' }), control);
    same(await settled({ live: false, wrong: true }), await settled({ live: false, wrong: false }));
  }, 900_000);
});
