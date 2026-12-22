// 1596: Chèques et effets émis says one thing. The header (app.issued_followup), the box (app.cheques_alerts) and the
// list (app.issued_list) read the same rows: a supplier payment by cheque / LCN without a paper here is one of them,
// and a cheque both written in Mosaid and recorded as a payment is one cheque.
// Every case ends with agree(): the header and the box are recomputed from the list the owner sees.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { instrumentAccount } from './fixtures/issued-instruments.js';
import { mapFixtureExpenseCategory } from './fixtures/ledger-expense.js';

type Kind = 'cheque' | 'lcn';
interface Row {
  source?: 'payment'; id: string; bookId?: string; kind: Kind; leafNumber: string | null; payeeName: string; amountCentimes: number;
  issueDate: string; dueDate: string | null; state: string; outcome: string | null; outcomeOn: string | null;
}
interface Group { count: number; totalCentimes: number }
interface Header { inCirculation: Group; dueSoon: Group & { items: { id: string; payeeName: string }[] }; cashedThisMonth: Group }
interface Box {
  lcnDueThisWeek: { outgoing: (Group & { items: { id: string; source: string; instrumentNumber: string; partnerName: string }[] }) | null };
  circulationVsBalance: {
    inCirculationCount: number; inCirculationCentimes: number;
    accounts: { bankAccountId: string; inCirculationCount: number; inCirculationCentimes: number }[];
  };
}

let t: TestDb;
let c: InvoicingCo;
let account: string;
let otherAccount: string;
let thirdAccount: string;
let cheques: string;
let lcns: string;
let day = '';
const pinHash = 'd'.repeat(64);
const plus = (n: number) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> =>
  (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const asPin = <T>(sql: string, params: unknown[] = []) =>
  t.asUser({ ...c.as('owner'), deviceId: c.co.deviceId }, async (q) => {
    await q("SELECT set_config('app.cheque_session_hash',$1,true)", [pinHash]);
    return q<T>(sql, params);
  });

/** A supplier payment typed on screen (the number is free text), as Paiements fournisseurs > Nouveau records it. */
const pay = (amount: number, number: string, o: { kind?: Kind; due?: string; account?: string; co?: InvoicingCo } = {}) =>
  val<string>(
    (o.co ?? c).as('owner'),
    "SELECT app.record_supplier_payment_once(gen_random_uuid(),$1,$2::app.payment_method,$3,$4::date,$5::jsonb,NULL,'[]'::jsonb,$6)::text AS v",
    [(o.co ?? c).p.supplier, o.kind ?? 'cheque', amount, day, JSON.stringify({ number, ...(o.due ? { due_date: o.due } : {}) }), o.account ?? null],
  );
const setPayment = (id: string, status: 'cleared' | 'bounced' | 'cancelled') =>
  t.asUser(c.as('owner'), (q) => q('SELECT app.set_payment_status($1,$2::app.payment_status,$3::date,$4,$5)',
    [id, status, day, status === 'bounced' ? 'autre' : null, status === 'bounced' ? 'Rejet essai' : null]));

/** A paper written in Mosaid (« Préparer un chèque »: a free payee), not handed over yet. */
const write = (amount: number, o: { kind?: Kind; due?: string; supplier?: boolean; category?: string; expense?: string; book?: string } = {}) =>
  val<string>(c.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
    JSON.stringify({
      client_event_id: randomUUID(), book_id: o.book ?? (o.kind === 'lcn' ? lcns : cheques), amount_centimes: amount, words_lang: 'fr', place: 'Rabat',
      issue_date: day, ...(o.due ? { due_date: o.due } : {}),
      ...(o.supplier ? { supplier_id: c.p.supplier } : { payee_name: 'Vernis Rif' }), ...(o.category ? { non_supplier_category: o.category } : {}),
      ...(o.expense ? { expense_id: o.expense } : {}),
    }),
  ]);
const give = async (paper: string): Promise<string> => {
  const [leaf] = await t.asAdmin((q) => q<{ number: string }>('SELECT l.number FROM instrument_leaves l JOIN issued_instruments i ON i.leaf_id = l.id WHERE i.id = $1', [paper]));
  await asPin('SELECT app.instrument_give($1,$2,$3,true,NULL,NULL)', [randomUUID(), paper, leaf!.number]);
  return leaf!.number;
};
/** A one-leaf book on a number already used: the second bank's, or another series of the same bank. */
const bookOn = (number: string, o: { kind?: Kind; account?: string; series?: string } = {}) =>
  val<string>(c.as('owner'), 'SELECT app.instrument_book_create($1::jsonb) AS v', [
    JSON.stringify({ client_event_id: randomUUID(), bank_account_id: o.account ?? otherAccount, kind: o.kind ?? 'cheque', series: o.series ?? 'cheque', first_number: number, last_number: number }),
  ]);
/** Written and handed over: its id and its number. */
const issue = async (amount: number, o: Parameters<typeof write>[1] = {}) => {
  const id = await write(amount, o);
  return { id, number: await give(id) };
};
/** Two cheques on one number and one amount (the first bank's, then the other book's), and their payments. */
const twins = async (amount: number, accounts: string[], other: Parameters<typeof bookOn>[1] = {}) => {
  const first = await issue(amount);
  const second = await issue(amount, { book: await bookOn(first.number, other) });
  const payments: string[] = [];
  for (const a of accounts) payments.push(await pay(amount, first.number, { account: a }));
  return { papers: [first.id, second.id], payments };
};
const outcomes = (rows: Row[], ids: string[]) => ids.map((id) => rows.find((r) => r.id === id)!.outcome);
const setPaper = (id: string, outcome: 'cashed' | 'rejected' | 'cancelled') =>
  asPin('SELECT app.instrument_outcome($1,$2,$3,$4::date,$5,NULL)', [randomUUID(), id, outcome, day, outcome === 'rejected' ? 'Rejet essai' : null]);

const list = (who: UserCtx = c.as('owner')) => val<Row[]>(who, 'SELECT app.issued_list() AS v');
const header = (who: UserCtx = c.as('owner')) => val<Header>(who, 'SELECT app.issued_followup($1) AS v', [day]);
const box = (who: UserCtx = c.as('owner')) => val<Box>(who, 'SELECT app.cheques_alerts($1) AS v', [day]);
const group = (rows: Row[]): Group => ({ count: rows.length, totalCentimes: rows.reduce((s, r) => s + r.amountCentimes, 0) });

/** The header and the box, recomputed from the list: the three figures of the screen can never contradict each other. */
async function agree(who: UserCtx = c.as('owner')) {
  const rows = await list(who);
  const [h, b] = [await header(who), await box(who)];
  const out = rows.filter((r) => r.state === 'given' && r.outcome === null);
  const lcnWeek = out.filter((r) => r.kind === 'lcn' && r.dueDate! >= day && r.dueDate! <= plus(6));
  const outCheques = group(out.filter((r) => r.kind === 'cheque'));
  expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  expect(h.inCirculation).toEqual(group(out));
  expect({ count: h.dueSoon.count, totalCentimes: h.dueSoon.totalCentimes }).toEqual(group(out.filter((r) => r.dueDate !== null && r.dueDate >= day && r.dueDate <= plus(3))));
  expect(h.cashedThisMonth).toEqual(group(rows.filter((r) => r.outcome === 'cashed' && r.outcomeOn!.slice(0, 7) === day.slice(0, 7))));
  expect({ count: b.circulationVsBalance.inCirculationCount, totalCentimes: b.circulationVsBalance.inCirculationCentimes }).toEqual(outCheques);
  const week = b.lcnDueThisWeek.outgoing!;
  expect({ count: week.count, totalCentimes: week.totalCentimes }).toEqual(group(lcnWeek));
  expect(week.items).toHaveLength(lcnWeek.length);
  return { rows, header: h, box: b, out: group(out), cheques: outCheques, cashed: h.cashedThisMonth };
}
const added = (before: Group, after: Group) => ({ count: after.count - before.count, totalCentimes: after.totalCentimes - before.totalCentimes });

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Chèques émis SARL');
  await ledgerOn(t, c.co.companyId);
  account = await instrumentAccount(t, c);
  otherAccount = randomUUID();
  thirdAccount = randomUUID();
  const [key] = await t.asAdmin((q) => q<{ id: string }>('SELECT rib_key_id AS id FROM bank_accounts WHERE id = $1', [account]));
  for (const [id, label, byte, hash] of [[otherAccount, 'Deuxième compte', 71, 'e'], [thirdAccount, 'Troisième compte', 72, 'f']] as const) {
    await t.asUser(c.as('owner'), (q) => q("SELECT app.bank_account_add_once($1,$2,$6,'Autre banque',$3,$4,'4321',$5)",
      [randomUUID(), id, key!.id, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56, byte)]), hash.repeat(64), label]));
  }
  day = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  await t.asAdmin((q) => q(
    `INSERT INTO auth.sessions(token_hash,company_id,user_id,device_id,expires_at,pin_verified_at) VALUES ($1,$2,$3,$4,now()+interval '1 hour',now())`,
    [pinHash, c.co.companyId, c.co.userIds.owner, c.co.deviceId]));
  const book = (kind: Kind, first: string, last: string) =>
    val<string>(c.as('owner'), 'SELECT app.instrument_book_create($1::jsonb) AS v', [
      JSON.stringify({ client_event_id: randomUUID(), bank_account_id: account, kind, series: kind, first_number: first, last_number: last }),
    ]);
  cheques = await book('cheque', '0004501', '0004600');
  lcns = await book('lcn', '0000000001', '0000000020');
}, 240_000);
afterAll(async () => {
  await t?.db.close();
});

describe('a supplier payment by cheque with no paper in Mosaid', () => {
  it('is in the header, in the box and in the list (reported: box 4 cheques 9 199,95 DH, header 0, none listed)', async () => {
    expect((await agree()).rows).toEqual([]);
    const ids = [await pay(350_000, 'CIH 900001'), await pay(249_995, '900002', { due: plus(2) }), await pay(200_000, '900003'), await pay(120_000, '900004')];
    const papers = [await write(420_050), await write(185_000)]; // written, still with us: « Non remis »
    const s = await agree();
    expect(s.cheques).toEqual({ count: 4, totalCentimes: 919_995 });
    expect(s.header.inCirculation).toEqual({ count: 4, totalCentimes: 919_995 });
    expect(s.rows.map((r) => r.id).sort()).toEqual([...ids, ...papers].sort());
    expect(s.rows.find((r) => r.id === ids[1])).toEqual({
      source: 'payment', id: ids[1], kind: 'cheque', leafNumber: '900002', payeeName: 'Fournisseur 1', amountCentimes: 249_995,
      issueDate: day, dueDate: plus(2), state: 'given', outcome: null, outcomeOn: null,
    });
    // a paper keeps its own shape: only the rows without a paper carry "source"
    expect(s.rows.filter((r) => r.source === undefined).map((r) => r.bookId)).toEqual([cheques, cheques]);
    expect(s.header.dueSoon.items).toEqual([expect.objectContaining({ id: ids[1], payeeName: 'Fournisseur 1' })]);
  });

  it('follows its payment: cashed, rejected, cancelled', async () => {
    const before = await agree();
    const [cashed, rejected, cancelled] = [await pay(11_000, '900011'), await pay(12_000, '900012'), await pay(13_000, '900013')];
    expect(added(before.cheques, (await agree()).cheques)).toEqual({ count: 3, totalCentimes: 36_000 });
    await setPayment(cashed, 'cleared');
    await setPayment(rejected, 'bounced');
    await setPayment(cancelled, 'cancelled');
    const s = await agree();
    expect(s.cheques).toEqual(before.cheques);
    expect(added(before.cashed, s.cashed)).toEqual({ count: 1, totalCentimes: 11_000 });
    expect([cashed, rejected, cancelled].map((id) => s.rows.find((r) => r.id === id)).map((r) => [r!.outcome, r!.outcomeOn])).toEqual([['cashed', day], ['rejected', day], ['cancelled', day]]);
  });

  it('LCN: in the header and the list, once in « à échéance cette semaine », never among the cheques', async () => {
    const before = await agree();
    const lcn = await pay(21_000, 'LCN 77', { kind: 'lcn', due: plus(1) });
    await pay(22_000, 'LCN 78', { kind: 'lcn', due: plus(40) });
    const s = await agree();
    expect(added(before.out, s.out)).toEqual({ count: 2, totalCentimes: 43_000 });
    expect(s.cheques).toEqual(before.cheques);
    expect(s.box.lcnDueThisWeek.outgoing!.items).toEqual([expect.objectContaining({ id: lcn, source: 'payment', instrumentNumber: 'LCN 77', partnerName: 'Fournisseur 1' })]);
  });

  it('a received cheque handed on to the supplier is not a cheque we issued, before or after its return', async () => {
    const before = await agree();
    const received = await val<string>(
      c.as('owner'), "SELECT app.record_customer_payment_once(gen_random_uuid(),$1,'cheque',31000,$2::date,$3::jsonb,NULL,'[]'::jsonb) AS v",
      [c.p.customer, day, JSON.stringify({ number: 'CLIENT-1', bank_name: 'CIH', drawer_name: 'Client' })],
    );
    await val(c.as('owner'), "SELECT app.instrument_endorse_once(gen_random_uuid(),$1,$2,$3::date,'[]'::jsonb,NULL) AS v", [received, c.p.supplier, day]);
    expect((await agree()).rows).toHaveLength(before.rows.length);
    await val(c.as('owner'), 'SELECT app.instrument_endorsement_return_once(gen_random_uuid(),$1,$2::date,NULL) AS v', [received, day]);
    const s = await agree();
    expect(s.rows).toHaveLength(before.rows.length);
    expect(s.out).toEqual(before.out);
  });
});

describe('one cheque, written in Mosaid and recorded as a payment, counts once', () => {
  it('a paper made for a supplier: its own payment is not a second cheque', async () => {
    const before = await agree();
    const { id } = await issue(41_000, { supplier: true });
    const s = await agree();
    expect(added(before.cheques, s.cheques)).toEqual({ count: 1, totalCentimes: 41_000 });
    expect(s.rows).toHaveLength(before.rows.length + 1);
    expect(s.rows.find((r) => r.id === id)).toMatchObject({ state: 'given', outcome: null });
  });

  it('a paper with a free payee and the supplier payment typed apart: same number however typed, same amount', async () => {
    const before = await agree();
    const typed = [(n: string) => n, (n: string) => String(Number(n)), (n: string) => 'CHQ ' + n, (n: string) => `n° ${n.slice(0, 4)} ${n.slice(4)}`];
    for (const [k, as] of typed.entries()) {
      const { id, number } = await issue(51_000 + k);
      await pay(51_000 + k, as(number));
      const s = await agree();
      expect(s.cheques.count, as(number)).toBe(before.cheques.count + k + 1);
      // the paper is the line: the payment does not come as a second one
      expect(s.rows.filter((r) => r.amountCentimes === 51_000 + k).map((r) => r.id)).toEqual([id]);
    }
  });

  it('the payment first, the paper handed over later: one in circulation before, one after', async () => {
    const before = await agree();
    const paper = await write(52_000);
    const [leaf] = await t.asAdmin((q) => q<{ number: string }>('SELECT l.number FROM instrument_leaves l JOIN issued_instruments i ON i.leaf_id = l.id WHERE i.id = $1', [paper]));
    const payment = await pay(52_000, leaf!.number);
    const waiting = await agree();
    expect(added(before.cheques, waiting.cheques)).toEqual({ count: 1, totalCentimes: 52_000 });
    expect(waiting.rows.filter((r) => r.amountCentimes === 52_000).map((r) => [r.id, r.state]).sort()).toEqual([[paper, 'prepared'], [payment, 'given']].sort());
    await give(paper);
    const s = await agree();
    expect(s.cheques).toEqual(waiting.cheques);
    expect(s.rows.filter((r) => r.amountCentimes === 52_000).map((r) => r.id)).toEqual([paper]);
  });

  it('another number, another amount, or a number without digits: two cheques, both shown', async () => {
    const before = await agree();
    const a = await issue(53_000);
    const b = await issue(54_000);
    await pay(53_000, '900099');
    await pay(54_001, b.number);
    await pay(53_000, 'sans numéro');
    expect(a.number).not.toBe(b.number);
    const s = await agree();
    expect(added(before.cheques, s.cheques)).toEqual({ count: 5, totalCentimes: 53_000 * 3 + 54_000 + 54_001 });
  });

  it('LCN: same number, amount and due date; another due date is another LCN', async () => {
    const before = await agree();
    const { id, number } = await issue(55_000, { kind: 'lcn', due: plus(4) });
    const later = await issue(56_000, { kind: 'lcn', due: plus(5) });
    const recorded = await pay(55_000, number, { kind: 'lcn', due: plus(4) });
    await pay(56_000, later.number, { kind: 'lcn', due: plus(6) });
    await pay(55_000, number); // a cheque with the number of the LCN
    const cheque = await issue(55_500);
    await pay(55_500, cheque.number, { kind: 'lcn', due: plus(4) }); // and an LCN with the number of a cheque
    const s = await agree();
    expect(added(before.out, s.out)).toEqual({ count: 6, totalCentimes: (55_000 + 56_000 + 55_500) * 2 });
    expect(s.rows.filter((r) => r.kind === 'lcn' && r.amountCentimes === 55_000).map((r) => r.id)).toEqual([id]);
    // the box names it by its payment, as it did for a paper linked to one (1187)
    expect(s.box.lcnDueThisWeek.outgoing!.items.filter((i) => i.instrumentNumber === number)).toEqual([expect.objectContaining({ id: recorded, source: 'payment' })]);
  });

  it('a paper stands for one payment only: a payment recorded twice stays visible', async () => {
    const before = await agree();
    const { id, number } = await issue(57_000);
    await pay(57_000, number);
    const twice = await pay(57_000, number);
    const linked = await issue(57_500, { supplier: true }); // handed over: its payment is recorded with it
    const again = await pay(57_500, linked.number);
    const s = await agree();
    expect(added(before.cheques, s.cheques)).toEqual({ count: 4, totalCentimes: (57_000 + 57_500) * 2 });
    expect(s.rows.filter((r) => r.amountCentimes === 57_000).map((r) => r.id).sort()).toEqual([id, twice].sort());
    expect(s.rows.filter((r) => r.amountCentimes === 57_500).map((r) => r.id).sort()).toEqual([linked.id, again].sort());
  });

  it('the bank account only chooses between two payments (the form fills in the default account)', async () => {
    const before = await agree();
    const alone = await issue(58_000);
    await pay(58_000, alone.number, { account: otherAccount });
    const two = await issue(59_000);
    const elsewhere = await pay(59_000, two.number, { account: otherAccount });
    await pay(59_000, two.number, { account });
    const s = await agree();
    expect(added(before.cheques, s.cheques)).toEqual({ count: 3, totalCentimes: 58_000 + 59_000 * 2 });
    expect(s.rows.filter((r) => r.amountCentimes === 59_000).map((r) => r.id).sort()).toEqual([two.id, elsewhere].sort());
    // per account: the papers only, as before 1596
    const papersOut = s.rows.filter((r) => r.source === undefined && r.kind === 'cheque' && r.state === 'given' && r.outcome === null);
    expect(s.box.circulationVsBalance.accounts.map((x) => [x.bankAccountId, x.inCirculationCount, x.inCirculationCentimes]).sort()).toEqual(
      [[account, papersOut.length, group(papersOut).totalCentimes], [otherAccount, 0, 0], [thirdAccount, 0, 0]].sort());
  });

  it('the books of two banks reach the same number: a payment is one of the two cheques, the other one stays out', async () => {
    const before = await agree();
    const first = await issue(73_000);
    const second = await issue(73_000, { book: await bookOn(first.number) });
    expect(second.number).toBe(first.number);
    const payment = await pay(73_000, second.number, { account: otherAccount });
    const both = await agree();
    expect(added(before.cheques, both.cheques)).toEqual({ count: 2, totalCentimes: 146_000 });
    expect(both.rows.filter((r) => r.amountCentimes === 73_000).map((r) => r.id).sort()).toEqual([first.id, second.id].sort());
    await setPayment(payment, 'cleared'); // debited from the second bank: only its cheque is cashed
    const s = await agree();
    expect(added(before.cheques, s.cheques)).toEqual({ count: 1, totalCentimes: 73_000 });
    expect(outcomes(s.rows, [first.id, second.id])).toEqual([null, 'cashed']);
  });

  it('two cheques on one number and one amount, and their two payments: two cheques, never three', async () => {
    const before = await agree();
    const both = [
      { amount: 74_000, ...(await twins(74_000, [account, account])) }, // two banks, both payments on the default account
      { amount: 74_100, ...(await twins(74_100, [thirdAccount, thirdAccount])) }, // or that account is a third bank's
      { amount: 74_200, ...(await twins(74_200, [account, account], { account, series: 'B' })) }, // two series of one bank
    ];
    const s = await agree();
    expect(added(before.cheques, s.cheques)).toEqual({ count: 6, totalCentimes: (74_000 + 74_100 + 74_200) * 2 });
    for (const x of both) expect(s.rows.filter((r) => r.amountCentimes === x.amount).map((r) => r.id).sort()).toEqual([...x.papers].sort());
  });

  it('two such cheques, one debit typed on both sides: one is cashed, the other one is still out', async () => {
    const before = await agree();
    const cases: [paper: number, payment: number, accounts: string[], other?: Parameters<typeof bookOn>[1]][] = [
      [0, 0, [account, account]], [0, 1, [account, account]], [1, 0, [account, account]], [1, 1, [account, account]],
      [0, 1, [thirdAccount, thirdAccount]], [1, 0, [thirdAccount, thirdAccount]],
      // two series of one bank and one payment: it is the payment of the cheque marked cashed, the first or the second
      [0, 0, [account], { account, series: 'C' }], [1, 0, [account], { account, series: 'C' }],
    ];
    for (const [i, [paper, payment, on, other]] of cases.entries()) {
      const x = await twins(75_000 + i, on, other);
      await setPaper(x.papers[paper]!, 'cashed');
      await setPayment(x.payments[payment]!, 'cleared');
      const s = await agree();
      expect([i, ...outcomes(s.rows, x.papers)]).toEqual([i, ...[0, 1].map((n) => (n === paper ? 'cashed' : null))]);
      expect(added(before.cheques, s.cheques).count).toBe(i + 1);
    }
  });

  it('two such cheques, the debit typed on a payment only: the cheque of that bank account is the one cashed', async () => {
    const before = await agree();
    for (const payment of [0, 1]) {
      const x = await twins(76_000 + payment, [account, account]);
      await setPayment(x.payments[payment]!, 'cleared');
      const s = await agree();
      expect([payment, ...outcomes(s.rows, x.papers)]).toEqual([payment, 'cashed', null]);
      expect(added(before.cheques, s.cheques).count).toBe(payment + 1);
    }
    // each payment on its own bank: the first one debited, the second cheque marked cashed, two debits
    const each = await twins(76_500, [account, otherAccount]);
    await setPayment(each.payments[0]!, 'cleared');
    await setPaper(each.papers[1]!, 'cashed');
    const s = await agree();
    expect(outcomes(s.rows, each.papers)).toEqual(['cashed', 'cashed']);
    expect(added(before.cheques, s.cheques).count).toBe(2);
  });

  it('two LCN of two banks on one number and one amount: the due date tells them apart, not the account', async () => {
    const before = await agree();
    const first = await issue(77_000, { kind: 'lcn', due: plus(20) });
    const second = await issue(77_000, { kind: 'lcn', due: plus(40), book: await bookOn(first.number, { kind: 'lcn', series: 'lcn' }) });
    await pay(77_000, first.number, { kind: 'lcn', due: plus(20), account });
    const later = await pay(77_000, first.number, { kind: 'lcn', due: plus(40), account });
    expect(added(before.out, (await agree()).out)).toEqual({ count: 2, totalCentimes: 154_000 });
    await setPayment(later, 'cleared');
    const s = await agree();
    expect(added(before.out, s.out)).toEqual({ count: 1, totalCentimes: 77_000 });
    expect(outcomes(s.rows, [first.id, second.id])).toEqual([null, 'cashed']);
  });

  it('debited: whichever side says so, the cheque leaves the circulation and is cashed once', async () => {
    const before = await agree();
    const byPayment = await issue(61_000);
    await setPayment(await pay(61_000, byPayment.number), 'cleared');
    const byPaper = await issue(62_000);
    await pay(62_000, byPaper.number);
    await setPaper(byPaper.id, 'cashed');
    const byBoth = await issue(63_000);
    await setPayment(await pay(63_000, byBoth.number), 'cleared');
    await setPaper(byBoth.id, 'cashed');
    const s = await agree();
    expect(s.cheques).toEqual(before.cheques);
    expect(added(before.cashed, s.cashed)).toEqual({ count: 3, totalCentimes: 186_000 });
    expect(s.rows).toHaveLength(before.rows.length + 3);
    expect([byPayment, byPaper, byBoth].map((p) => s.rows.find((r) => r.id === p.id)).map((r) => [r!.outcome, r!.outcomeOn])).toEqual([['cashed', day], ['cashed', day], ['cashed', day]]);
  });

  it('a rejected or cancelled record never hides the other one while it is still out', async () => {
    const before = await agree();
    const deadPapers = [await issue(64_000), await issue(65_000)] as const;
    const live = [await pay(64_000, deadPapers[0].number), await pay(65_000, deadPapers[1].number)];
    await setPaper(deadPapers[0].id, 'rejected');
    await setPaper(deadPapers[1].id, 'cancelled');
    const openPapers = [await issue(66_000), await issue(67_000)] as const;
    await setPayment(await pay(66_000, openPapers[0].number), 'bounced');
    await setPayment(await pay(67_000, openPapers[1].number), 'cancelled');
    const s = await agree();
    expect(added(before.cheques, s.cheques)).toEqual({ count: 4, totalCentimes: 64_000 + 65_000 + 66_000 + 67_000 });
    const out = s.rows.filter((r) => r.state === 'given' && r.outcome === null).map((r) => r.id);
    expect(out).toEqual(expect.arrayContaining([...live, openPapers[0].id, openPapers[1].id]));
  });

  it('a paper with a category has its own accounting entry: never merged, and payroll stays behind its wall', async () => {
    const before = await agree();
    const buyer = await agree(c.as('achats'));
    const rent = await issue(68_000, { category: 'loyer' });
    const cnss = await issue(69_000, { category: 'cnss' });
    await pay(68_000, rent.number);
    const typed = await pay(69_000, cnss.number);
    expect(added(before.cheques, (await agree()).cheques)).toEqual({ count: 4, totalCentimes: (68_000 + 69_000) * 2 });
    const s = await agree(c.as('achats'));
    expect(added(buyer.cheques, s.cheques)).toEqual({ count: 3, totalCentimes: 68_000 * 2 + 69_000 });
    expect(s.rows.filter((r) => r.amountCentimes === 69_000).map((r) => r.id)).toEqual([typed]);
  });

  it('a paper that pays an expense: the expense has its own accounting entry, never merged', async () => {
    const before = await agree();
    const [category] = await t.asAdmin((q) => q<{ id: string }>(
      "INSERT INTO expense_categories(company_id,name,icon) VALUES ($1,'Téléphone','icons/phone.svg') RETURNING id::text AS id", [c.co.companyId]));
    await mapFixtureExpenseCategory(t, c.as('owner'), category!.id);
    const expense = await val<string>(c.as('owner'), "SELECT app.propose_expense($1,'essai/ticket.jpg',NULL,$2::jsonb) AS v",
      [randomUUID(), JSON.stringify({ total_centimes: 72_000, vat_centimes: 0 })]);
    await t.asUser(c.as('owner'), (q) => q('SELECT app.confirm_expense($1,$2::jsonb)',
      [expense, JSON.stringify({ expense_date: day, paid_from: 'bank', category_id: category!.id })]));
    const paper = await issue(72_000, { expense });
    const typed = await pay(72_000, paper.number);
    const s = await agree();
    expect(added(before.cheques, s.cheques)).toEqual({ count: 2, totalCentimes: 144_000 });
    expect(s.rows.filter((r) => r.amountCentimes === 72_000).map((r) => r.id).sort()).toEqual([paper.id, typed].sort());
  });
});

it('speed: the shared rows are hashed, never every paper against every payment (PostgreSQL 16 did: 7 s on a big company)', async () => {
  const [fn] = await t.asAdmin((q) => q<{ body: string; settings: string[] }>(
    "SELECT prosrc AS body, proconfig AS settings FROM pg_proc WHERE oid = 'app._issued_rows()'::regprocedure"));
  const lines = await t.asUser(c.as('owner'), async (q) => {
    await q('SET LOCAL ROLE app_owner');
    for (const s of fn!.settings) await q('SELECT set_config($1, $2, true)', [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]);
    return q<{ 'QUERY PLAN': string }>('EXPLAIN (COSTS OFF) ' + fn!.body);
  });
  const plan = lines.map((r) => r['QUERY PLAN']).join('\n');
  expect(plan).toContain('Hash');
  expect(plan).not.toContain('Nested Loop');
  // the company is a value, never one lookup per row read
  expect(plan).not.toMatch(/^\s*(Join )?Filter: .*current_company_id\(\)/m);
});

describe('rights and company are the same as before', () => {
  it('without supplier_payments.view: no list, no header, no outgoing figure; never on the AI channel', async () => {
    const sales = c.as('ventes');
    await expect(list(sales)).rejects.toThrow('forbidden_role');
    expect(await header(sales)).toBeNull();
    expect(await box(sales)).toMatchObject({ lcnDueThisWeek: { outgoing: null }, circulationVsBalance: null });
    for (const sql of ['SELECT app.issued_list()', 'SELECT app.issued_followup(NULL)', 'SELECT app.cheques_alerts(NULL)']) {
      await expect(t.asUser(c.as('owner'), async (q) => {
        await q("SELECT set_config('app.ai_channel','1',true)");
        return q(sql);
      })).rejects.toThrow('forbidden_role');
    }
  });

  it('the shared rows are internal: no signed-in user can read them directly', async () => {
    await expect(t.asUser(c.as('owner'), (q) => q('SELECT * FROM app._issued_rows()'))).rejects.toThrow('permission denied');
  });

  it("another company's cheques never show", async () => {
    const other = await seedInvoicing(t, 'Voisin SARL');
    const theirs = await pay(71_000, '4501', { co: other });
    expect((await list(other.as('owner'))).map((r) => r.id)).toEqual([theirs]);
    expect((await header(other.as('owner'))).inCirculation).toEqual({ count: 1, totalCentimes: 71_000 });
    expect((await agree()).rows.map((r) => r.id)).not.toContain(theirs);
  });
});
