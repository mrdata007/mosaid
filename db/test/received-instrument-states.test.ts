// 1485: « endossé », « protêt », « impayé soldé » on received cheques and LCN. MONEY: every move is tested, the refused ones too.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, ledgerOn, lockPeriodForTest, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';
import { instrumentBill } from './fixtures/issued-instruments.js';

let db: TestDb;
let a: InvoicingCo;
let customer2: string;
const day = '2026-09-10';
const later = '2026-09-12';

const query = <T>(who: UserCtx, sql: string, args: unknown[] = []) => db.asUser(who, (q) => q<T>(sql, args));
async function val<T>(who: UserCtx, sql: string, args: unknown[] = []): Promise<T> {
  return (await query<{ v: T }>(who, sql, args))[0]!.v;
}
const owner = () => a.as('owner');

/** Runs sql as the API would (context + the bound PIN hash, NO operator switch): 'ok' or the error message. */
async function asApi(role: keyof InvoicingCo['co']['userIds'], hash: string, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await db.asAdmin(async (q) => {
      await q(
        `SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true),
                set_config('app.pin_session_hash', $4, true), set_config('app.ai_channel', '0', true)`,
        [a.co.userIds[role], a.co.companyId, a.co.deviceId, hash],
      );
      await q(sql, params);
    });
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
}
/** What is still open on a supplier bill, in centimes. */
const openOf = async (bill: string) =>
  db.asAdmin(async (q) => {
    await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true)`,
      [a.co.userIds.owner, a.co.companyId, a.co.deviceId]);
    return (await q<{ v: string }>(`SELECT app._document_open('out', $1)::text AS v`, [bill]))[0]!.v;
  });

async function receive(method: 'cheque' | 'lcn', centimes: number, number: string, paidOn = day, customer = a.p.customer): Promise<string> {
  const instrument = method === 'lcn' ? { number, bank_name: 'BMCE', due_date: '2026-10-30' } : { number, bank_name: 'CIH', drawer_name: 'Client' };
  return val<string>(
    owner(),
    `SELECT app.record_customer_payment_once($1,$2,$3::app.payment_method,$4,$5,$6::jsonb,NULL,'[]'::jsonb) AS v`,
    [randomUUID(), customer, method, centimes, paidOn, JSON.stringify(instrument)],
  );
}
const endorse = (paymentId: string, on = day, allocations: object[] = [], who: UserCtx = owner(), supplier = a.p.supplier, event = randomUUID()) =>
  val<string>(who, `SELECT app.instrument_endorse_once($1,$2,$3,$4,$5::jsonb,NULL) AS v`, [event, paymentId, supplier, on, JSON.stringify(allocations)]);
const setStatus = (paymentId: string, status: string, on = later) =>
  query(owner(), `SELECT app.set_payment_status_once($1,$2,'in',$3::app.payment_status,$4,NULL,NULL)`, [randomUUID(), paymentId, status, on]);
const protest = (paymentId: string, on: string, cost: number, event = randomUUID()) =>
  val<string>(owner(), `SELECT app.instrument_protest_once($1,$2,$3,$4,NULL) AS v`, [event, paymentId, on, cost]);
const settle = (bounced: string, by: string, event = randomUUID()) =>
  val<string>(owner(), `SELECT app.bounce_settle_once($1,$2,$3,NULL) AS v`, [event, bounced, by]);
const status = (id: string) => db.asAdmin((q) => q<{ status: string; status_changed_on: string }>(`SELECT status::text, status_changed_on::text FROM payments WHERE id = $1`, [id])).then((r) => r[0]!);
const followUp = (id: string) => val<Record<string, unknown>>(owner(), `SELECT app.instrument_follow_up($1) AS v`, [id]);
const checks = () =>
  query<{ code: string; diff_centimes: string }>(owner(), `SELECT code, diff_centimes::text FROM app.ledger_checks()`);
const entriesOf = (paymentId: string) =>
  db.asAdmin((q) =>
    q<{ source_event: string; account: string; debit: string; credit: string; supplier_id: string | null; customer_id: string | null }>(
      `SELECT e.source_event, ac.code AS account, l.debit_centimes::text AS debit, l.credit_centimes::text AS credit,
              l.supplier_id::text AS supplier_id, l.customer_id::text AS customer_id
         FROM ledger_entries e JOIN ledger_lines l ON l.entry_id = e.id JOIN ledger_accounts ac ON ac.id = l.account_id
        WHERE e.source_type = 'payment' AND e.source_id = $1 ORDER BY e.source_event, l.line_no`,
      [paymentId],
    ),
  );

beforeAll(async () => {
  db = await createTestDb();
  a = await seedInvoicing(db, 'Etats Instruments SARL');
  await ledgerOn(db, a.co.companyId);
  customer2 = await db.asAdmin(async (q) =>
    (
      await q<{ id: string }>(
        `INSERT INTO customers (company_id, name, photo_path, legal_name, ice, city, legal_rev, created_by)
         VALUES ($1, 'Client 2', 'test/partner.jpg', 'Client 2 SARL', '000000000000009', 'Casablanca', 1, $2) RETURNING id::text AS id`,
        [a.co.companyId, a.co.userIds.owner],
      )
    )[0]!.id,
  );
}, 240_000);

afterAll(async () => {
  await db?.db.close();
});

describe('1. Endorsed cheque', () => {
  let paper: string;
  let supplierPayment: string;
  let bill: string;

  it('endorses a recorded cheque: the supplier bill is paid, the paper leaves the portfolio, the books move once', async () => {
    paper = await receive('cheque', 120000, 'CHQ-E-1');
    bill = await instrumentBill(db, a, 120000, 20000);
    supplierPayment = await endorse(paper, day, [{ document_id: bill, amount_centimes: 120000 }]);

    expect(await status(paper)).toMatchObject({ status: 'endorsed', status_changed_on: day });
    expect(await status(supplierPayment)).toMatchObject({ status: 'endorsed', status_changed_on: day });

    // the supplier payment is a real one: out, same cheque, the allocation is live and settles the bill
    const [sp] = await db.asAdmin((q) =>
      q<{ direction: string; method: string; instrument_number: string; amount_centimes: string; supplier_id: string; bank_name: string }>(
        `SELECT direction, method::text, instrument_number, amount_centimes::text, supplier_id::text, bank_name FROM payments WHERE id = $1`,
        [supplierPayment],
      ),
    );
    expect(sp).toMatchObject({ direction: 'out', method: 'cheque', instrument_number: 'CHQ-E-1', amount_centimes: '120000', supplier_id: a.p.supplier, bank_name: 'CIH' });
    const alloc = await db.asAdmin((q) =>
      q<{ amount: string }>(`SELECT amount_centimes::text AS amount FROM payment_allocations WHERE payment_id = $1 AND released_at IS NULL AND supplier_invoice_id = $2`, [supplierPayment, bill]),
    );
    expect(alloc).toEqual([{ amount: '120000' }]);
    expect(await openOf(bill)).toBe('0');

    // the link, both ways
    const f = await followUp(paper);
    expect(f.endorsement).toMatchObject({ supplierId: a.p.supplier, endorsedOn: day, supplierPaymentId: supplierPayment });
    const back = await followUp(supplierPayment);
    expect(back.endorsedFrom).toMatchObject({ paymentId: paper, endorsedOn: day });
  });

  it('posts ONE entry: Dr suppliers (supplier line) / Cr the cheques in hand; the received row posts nothing; the checks stay at zero', async () => {
    const received = await entriesOf(paper);
    expect(received.map((r) => r.source_event).every((e) => e.startsWith('status:'))).toBe(true);
    // recorded only: Dr cheques in hand 51111 / Cr customers; no entry for the endorsed row
    expect(received.filter((r) => r.account === '51111').map((r) => [r.debit, r.credit])).toEqual([['120000', '0']]);
    const skipped = await db.asAdmin((q) => q<{ reason: string }>(`SELECT reason FROM ledger_source_events WHERE source_id = $1 AND entry_id IS NULL`, [paper]));
    expect(skipped).toEqual([{ reason: 'covered_by_endorsement' }]);

    const out = await entriesOf(supplierPayment);
    expect(out.map((r) => [r.account, r.debit, r.credit, r.supplier_id])).toEqual(
      expect.arrayContaining([
        ['4411', '120000', '0', a.p.supplier],
        ['51111', '0', '120000', null],
      ]),
    );
    expect(out).toHaveLength(2);
    // cheques in hand: +120000 -120000 = 0, and no line anywhere on the issued-cheques account
    const balance = await db.asAdmin((q) =>
      q<{ v: string }>(
        `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS v FROM ledger_lines l JOIN ledger_accounts ac ON ac.id = l.account_id WHERE ac.code = '51111' AND l.company_id = $1`,
        [a.co.companyId],
      ),
    );
    expect(balance).toEqual([{ v: '0' }]);
    const bad = (await checks()).filter((c) => c.diff_centimes !== '0');
    expect(bad).toEqual([]);
  });

  it('shows the endorsed paper in the portfolio with its status, and in no due filter', async () => {
    const rows = await query<{ payment_id: string; status: string; days_late: number | null }>(
      owner(), `SELECT payment_id, status::text, days_late FROM app.instruments_portfolio($1::jsonb)`, [JSON.stringify({ direction: 'in', as_of: '2026-12-01' })],
    );
    expect(rows.find((r) => r.payment_id === paper)).toMatchObject({ status: 'endorsed', days_late: null });
    for (const due of ['week', 'late', 'bounced']) {
      const d = await query<{ payment_id: string }>(owner(), `SELECT payment_id FROM app.instruments_portfolio($1::jsonb)`, [JSON.stringify({ direction: 'in', due, as_of: '2026-12-01' })]);
      expect(d.map((r) => r.payment_id)).not.toContain(paper);
    }
    const depositable = await query<{ payment_id: string }>(owner(), `SELECT payment_id FROM app.instruments_portfolio($1::jsonb)`, [JSON.stringify({ direction: 'in', depositable: true })]);
    expect(depositable.map((r) => r.payment_id)).not.toContain(paper);
    const out = await query<{ payment_id: string; status: string }>(owner(), `SELECT payment_id, status::text FROM app.instruments_portfolio($1::jsonb)`, [JSON.stringify({ direction: 'out' })]);
    expect(out.find((r) => r.payment_id === supplierPayment)?.status).toBe('endorsed');
  });

  it('is replay-safe: the same event gives the same supplier payment and writes nothing twice', async () => {
    const p2 = await receive('cheque', 50000, 'CHQ-E-REPLAY');
    const ev = randomUUID();
    const first = await endorse(p2, day, [], owner(), a.p.supplier, ev);
    const again = await endorse(p2, day, [], owner(), a.p.supplier, ev);
    expect(again).toBe(first);
    expect(await db.asAdmin((q) => q<{ n: string }>(`SELECT count(*)::text AS n FROM received_instrument_endorsements WHERE payment_id = $1`, [p2]))).toEqual([{ n: '1' }]);
    // same event, other content
    await expect(endorse(p2, later, [], owner(), a.p.supplier, ev)).rejects.toThrow('invalid_event');
  });

  it('refuses every move out of endorsed, by the status op and by a direct write', async () => {
    for (const s of ['deposited', 'cleared', 'bounced', 'cancelled', 'recorded']) {
      await expect(setStatus(paper, s)).rejects.toThrow('invalid_transition');
    }
    await expect(db.asAdmin((q) => q(`UPDATE payments SET status = 'recorded', status_changed_on = $2 WHERE id = $1`, [paper, later]))).rejects.toThrow('invalid_transition');
    await expect(db.asAdmin((q) => q(`UPDATE payments SET status = 'cleared', status_changed_on = $2 WHERE id = $1`, [supplierPayment, later]))).rejects.toThrow('invalid_transition');
    // the supplier side cannot be bounced / cancelled by the supplier status op either
    await expect(query(owner(), `SELECT app.set_payment_status_once($1,$2,'out','cancelled',$3,NULL,NULL)`, [randomUUID(), supplierPayment, later])).rejects.toThrow('invalid_transition');
    await expect(endorse(paper)).rejects.toThrow('invalid_transition');   // already endorsed
    expect(await status(paper)).toMatchObject({ status: 'endorsed' });
  });

  it('refuses to endorse a paper that is deposited, cleared, bounced or cancelled', async () => {
    const deposited = await receive('cheque', 10000, 'CHQ-E-DEP');
    await setStatus(deposited, 'deposited', day);
    await expect(endorse(deposited)).rejects.toThrow('invalid_transition');
    const cleared = await receive('cheque', 10000, 'CHQ-E-CLR');
    await setStatus(cleared, 'cleared', day);
    await expect(endorse(cleared)).rejects.toThrow('invalid_transition');
    const bounced = await receive('cheque', 10000, 'CHQ-E-BNC');
    await setStatus(bounced, 'bounced', day);
    await expect(endorse(bounced)).rejects.toThrow('invalid_transition');
    const cancelled = await receive('cheque', 10000, 'CHQ-E-CNL');
    await setStatus(cancelled, 'cancelled', day);
    await expect(endorse(cancelled)).rejects.toThrow('invalid_transition');
    for (const id of [deposited, cleared, bounced, cancelled]) {
      expect(await db.asAdmin((q) => q(`SELECT 1 FROM received_instrument_endorsements WHERE payment_id = $1`, [id]))).toEqual([]);
    }
  });

  it('refuses a paper on a live deposit slip, cash / transfer, a supplier payment id, an unknown supplier', async () => {
    const onSlip = await receive('cheque', 10000, 'CHQ-E-SLIP');
    const slip = await val<string>(owner(), `SELECT app.save_bank_deposit($1::jsonb)::text AS v`, [JSON.stringify({ bank_name: 'Banque', bank_account: 'RIB', deposited_on: day, payment_ids: [onSlip] })]);
    await expect(endorse(onSlip)).rejects.toThrow('instrument_unavailable');
    await query(owner(), `SELECT app.cancel_bank_deposit($1)`, [slip]);
    await endorse(onSlip);    // the draft is cancelled: free again
    expect(await status(onSlip)).toMatchObject({ status: 'endorsed' });

    const transfer = await val<string>(owner(), `SELECT app.record_customer_payment_once($1,$2,'transfer',10000,$3,'{}'::jsonb,NULL,'[]'::jsonb) AS v`, [randomUUID(), a.p.customer, day]);
    await expect(endorse(transfer)).rejects.toThrow('invalid_transition');

    const supplierSide = (await db.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM payments WHERE direction = 'out' LIMIT 1`)))[0]!.id;
    await expect(endorse(supplierSide)).rejects.toThrow('not_found');
    const fresh = await receive('cheque', 10000, 'CHQ-E-NOSUP');
    await expect(endorse(fresh, day, [], owner(), randomUUID())).rejects.toThrow('not_found');
    expect(await status(fresh)).toMatchObject({ status: 'recorded' });
  });

  it('refuses a day before the payment or after today, and an allocation bigger than the paper', async () => {
    const p = await receive('cheque', 30000, 'CHQ-E-DATES', day);
    await expect(endorse(p, '2026-09-09')).rejects.toThrow('invalid_date');
    await expect(endorse(p, '2999-01-01')).rejects.toThrow('invalid_date');
    const b = await instrumentBill(db, a, 90000, 15000);
    await expect(endorse(p, day, [{ document_id: b, amount_centimes: 30001 }])).rejects.toThrow('over_allocated');
    await expect(endorse(p, day, [{ document_id: b, amount_centimes: 0 }])).rejects.toThrow('invalid_event');
    await expect(endorse(p, day, [{ document_id: randomUUID(), amount_centimes: 1000 }])).rejects.toThrow('not_found');
    expect(await status(p)).toMatchObject({ status: 'recorded' });
    expect(await db.asAdmin((q) => q(`SELECT 1 FROM received_instrument_endorsements WHERE payment_id = $1`, [p]))).toEqual([]);
    // a partial allocation is fine; the rest of the paper stays free on the supplier payment
    const sp = await endorse(p, day, [{ document_id: b, amount_centimes: 20000 }]);
    expect(await openOf(b)).toBe('70000');
    expect(await status(sp)).toMatchObject({ status: 'endorsed' });
  });

  it('needs both rights (payments.record and supplier_payments.record) and the PIN above 10 000 DH', async () => {
    const p = await receive('cheque', 60000, 'CHQ-E-RIGHTS');
    await expect(endorse(p, day, [], a.as('office'))).rejects.toThrow('forbidden_role');
    await expect(endorse(p, day, [], a.as('worker'))).rejects.toThrow();
    expect(await status(p)).toMatchObject({ status: 'recorded' });
    const big = await receive('cheque', 2_000_000, 'CHQ-E-BIG');
    const call = `SELECT app.instrument_endorse_once($1,$2,$3,$4,'[]'::jsonb,NULL)`;
    const args = (id: string) => [randomUUID(), id, a.p.supplier, day];
    expect(await asApi('owner', '', call, args(big))).toContain('pin_required');
    expect(await asApi('owner', '', call, args(p))).toBe('ok');   // 600 DH: under the line, no PIN
    // a fresh PIN session passes the big one
    await db.asAdmin(async (q) => {
      await q('INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false) ON CONFLICT DO NOTHING', [a.co.deviceId, createHash('sha256').update(a.co.deviceId).digest('hex')]);
      await q('INSERT INTO auth.credentials (user_id) SELECT m.user_id FROM memberships m WHERE m.company_id = $1 ON CONFLICT DO NOTHING', [a.co.companyId]);
    });
    const hash = createHash('sha256').update(randomUUID()).digest('hex');
    await db.asAdmin((q) =>
      q(
        `INSERT INTO auth.sessions (token_hash, company_id, user_id, device_id, expires_at, pin_verified_at, step_up_renewed_at, shared)
         VALUES ($1, $2, $3, $4, now() + interval '12 hours', now(), NULL, false)`,
        [hash, a.co.companyId, a.co.userIds.owner, a.co.deviceId],
      ),
    );
    const bigNo = await receive('cheque', 2_000_000, 'CHQ-E-BIG2');
    expect(await asApi('owner', hash, call, args(bigNo))).toBe('ok');
    expect(await status(bigNo)).toMatchObject({ status: 'endorsed' });
    expect(await status(big)).toMatchObject({ status: 'recorded' });
  });

  it('refuses a forged endorsed state: no insert or update of endorsed without its link row', async () => {
    const p = await receive('cheque', 10000, 'CHQ-E-FORGE');
    await expect(db.asAdmin((q) => q(`UPDATE payments SET status = 'endorsed', status_changed_on = $2 WHERE id = $1`, [p, later]))).rejects.toThrow('invalid_transition');
    await expect(
      db.asAdmin((q) =>
        q(
          `INSERT INTO payments (company_id, direction, number, year, supplier_id, method, amount_centimes, paid_on, status, status_changed_on, instrument_number, created_by)
           VALUES ($1,'out',99999,2026,$2,'cheque',10000,$3,'endorsed',$3,'CHQ-X',$4)`,
          [a.co.companyId, a.p.supplier, day, a.co.userIds.owner],
        ),
      ),
    ).rejects.toThrow('invalid_transition');
    // a link row on a paper that is not recorded is refused too
    const dep = await receive('cheque', 10000, 'CHQ-E-FORGE2');
    await setStatus(dep, 'deposited', day);
    await expect(
      db.asAdmin((q) =>
        q(
          `INSERT INTO received_instrument_endorsements (company_id, payment_id, supplier_payment_id, supplier_id, endorsed_on, amount_centimes, created_by)
           VALUES ($1,$2,$3,$4,$5,10000,$6)`,
          [a.co.companyId, dep, randomUUID(), a.p.supplier, later, a.co.userIds.owner],
        ),
      ),
    ).rejects.toThrow('invalid_transition');
  });

  it('keeps the link tables immutable and out of reach of app_user', async () => {
    await expect(db.asAdmin((q) => q(`UPDATE received_instrument_endorsements SET note = 'x'`))).rejects.toThrow();
    await expect(db.asAdmin((q) => q(`DELETE FROM received_instrument_endorsements`))).rejects.toThrow();
    for (const t of ['received_instrument_endorsements', 'received_instrument_protests', 'bounced_settlements']) {
      await expect(query(owner(), `SELECT * FROM ${t}`)).rejects.toThrow(/permission denied/);
    }
  });
});

describe('2. Endorsed LCN', () => {
  it('endorses a recorded LCN: Dr suppliers / Cr the notes account (a customer account), checks at zero', async () => {
    const lcn = await receive('lcn', 200000, 'LCN-E-1');
    const sp = await endorse(lcn, day);
    expect(await status(lcn)).toMatchObject({ status: 'endorsed' });
    expect(await status(sp)).toMatchObject({ status: 'endorsed' });
    const [m] = await db.asAdmin((q) => q<{ method: string; due_date: string }>(`SELECT method::text, due_date::text FROM payments WHERE id = $1`, [sp]));
    expect(m).toMatchObject({ method: 'lcn', due_date: '2026-10-30' });
    const out = await entriesOf(sp);
    expect(out.find((r) => r.account === '4411')).toMatchObject({ debit: '200000', supplier_id: a.p.supplier });
    const noteLine = out.find((r) => r.credit === '200000')!;
    expect(noteLine.customer_id).toBe(a.p.customer);   // a customer partner account: the line carries the customer
    expect((await checks()).filter((c) => c.diff_centimes !== '0')).toEqual([]);
  });
});

describe('3. Protest on an unpaid LCN', () => {
  let lcn: string;

  it('records the protest day and cost after the bounce, and shows it', async () => {
    lcn = await receive('lcn', 250000, 'LCN-P-1');
    await setStatus(lcn, 'bounced', day);
    const id = await protest(lcn, later, 7500);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await followUp(lcn)).toMatchObject({ protest: { protestOn: later, costCentimes: 7500 } });
    // the bounced payment is untouched
    expect(await status(lcn)).toMatchObject({ status: 'bounced', status_changed_on: day });
  });

  it('is replay-safe and refuses a second protest', async () => {
    const l2 = await receive('lcn', 100000, 'LCN-P-2');
    await setStatus(l2, 'bounced', day);
    const ev = randomUUID();
    const first = await protest(l2, day, 0, ev);
    expect(await protest(l2, day, 0, ev)).toBe(first);   // cost 0 is allowed
    await expect(protest(l2, later, 100)).rejects.toThrow('already_decided');
  });

  it('refuses a protest on a cheque, on an LCN not bounced, a day before the bounce or in the future, a bad cost', async () => {
    const cheque = await receive('cheque', 10000, 'CHQ-P-1');
    await setStatus(cheque, 'bounced', day);
    await expect(protest(cheque, later, 100)).rejects.toThrow('invalid_transition');
    for (const s of ['recorded', 'deposited', 'cleared', 'cancelled']) {
      const l = await receive('lcn', 10000, `LCN-P-${s}`);
      if (s !== 'recorded') await setStatus(l, s, day);
      await expect(protest(l, later, 100)).rejects.toThrow('invalid_transition');
    }
    const endorsed = await receive('lcn', 10000, 'LCN-P-END');
    await endorse(endorsed);
    await expect(protest(endorsed, later, 100)).rejects.toThrow('invalid_transition');
    const l3 = await receive('lcn', 10000, 'LCN-P-3');
    await setStatus(l3, 'bounced', later);
    await expect(protest(l3, day, 100)).rejects.toThrow('invalid_date');
    await expect(protest(l3, '2999-01-01', 100)).rejects.toThrow('invalid_date');
    await expect(protest(l3, later, -1)).rejects.toThrow('invalid_amount');
    await expect(protest(l3, later, 1e13)).rejects.toThrow('invalid_amount');
    await expect(protest(randomUUID(), later, 1)).rejects.toThrow('not_found');
    expect(await db.asAdmin((q) => q(`SELECT 1 FROM received_instrument_protests WHERE payment_id = $1`, [l3]))).toEqual([]);
  });

  it('needs payments.record', async () => {
    const l = await receive('lcn', 10000, 'LCN-P-RIGHT');
    await setStatus(l, 'bounced', day);
    await expect(val(a.as('worker'), `SELECT app.instrument_protest_once($1,$2,$3,0,NULL) AS v`, [randomUUID(), l, later])).rejects.toThrow();
  });
});

describe('4. Bounced then settled', () => {
  it('links the new payment to the bounced one and shows the bounced paper as settled, without rewriting it', async () => {
    const bounced = await receive('cheque', 80000, 'CHQ-S-1');
    await query(owner(), `SELECT app.set_payment_status_once($1,$2,'in','bounced',$3,'absence_ou_insuffisance_provision',NULL)`, [randomUUID(), bounced, day]);
    const before = await db.asAdmin((q) => q(`SELECT * FROM payments WHERE id = $1`, [bounced]));
    const repay = await receive('cheque', 80000, 'CHQ-S-1B', later);
    const link = await settle(bounced, repay);
    expect(link).toMatch(/^[0-9a-f-]{36}$/);
    expect(await db.asAdmin((q) => q(`SELECT * FROM payments WHERE id = $1`, [bounced]))).toEqual(before);
    const f = await followUp(bounced);
    expect(f.settlement).toMatchObject({ settledByPaymentId: repay, settledOn: later, amountCentimes: 80000, effective: true });
    expect(((await followUp(repay)).settles as unknown[]).length).toBe(1);
    expect((await checks()).filter((c) => c.diff_centimes !== '0')).toEqual([]);
  });

  it('is replay-safe and refuses a second settlement while the first holds', async () => {
    const bounced = await receive('lcn', 40000, 'LCN-S-2');
    await setStatus(bounced, 'bounced', day);
    const r1 = await receive('cheque', 40000, 'CHQ-S-2B', later);
    const r2 = await receive('cheque', 40000, 'CHQ-S-2C', later);
    const ev = randomUUID();
    const first = await settle(bounced, r1, ev);
    expect(await settle(bounced, r1, ev)).toBe(first);
    await expect(settle(bounced, r2)).rejects.toThrow('already_decided');
  });

  it('lets a paper be settled again when the paying payment itself bounces; the old link stays', async () => {
    const bounced = await receive('cheque', 30000, 'CHQ-S-3');
    await setStatus(bounced, 'bounced', day);
    const r1 = await receive('cheque', 30000, 'CHQ-S-3B', later);
    await settle(bounced, r1);
    await setStatus(r1, 'bounced', later);
    expect((await followUp(bounced)).settlement).toMatchObject({ settledByPaymentId: r1, effective: false });
    const r2 = await receive('cheque', 30000, 'CHQ-S-3C', later);
    await settle(bounced, r2);
    expect((await followUp(bounced)).settlement).toMatchObject({ settledByPaymentId: r2, effective: true });
    expect(await db.asAdmin((q) => q<{ n: string }>(`SELECT count(*)::text AS n FROM bounced_settlements WHERE bounced_payment_id = $1`, [bounced]))).toEqual([{ n: '2' }]);
  });

  it('refuses: not bounced, paying payment bounced / cancelled, other customer, older than the bounce, too small, itself, supplier side', async () => {
    const bounced = await receive('cheque', 50000, 'CHQ-S-4');
    await setStatus(bounced, 'bounced', later);
    const ok = await receive('cheque', 50000, 'CHQ-S-4B', later);
    const live = await receive('cheque', 50000, 'CHQ-S-4LIVE', later);
    await expect(settle(live, ok)).rejects.toThrow('invalid_transition');                 // the settled one is not bounced
    const dead = await receive('cheque', 50000, 'CHQ-S-4D', later);
    await setStatus(dead, 'bounced', later);
    await expect(settle(bounced, dead)).rejects.toThrow('invalid_transition');            // the paying payment is bounced
    const cancelled = await receive('cheque', 50000, 'CHQ-S-4C', later);
    await setStatus(cancelled, 'cancelled', later);
    await expect(settle(bounced, cancelled)).rejects.toThrow('invalid_transition');
    const other = await receive('cheque', 50000, 'CHQ-S-4O', later, customer2);
    await expect(settle(bounced, other)).rejects.toThrow('partner_mismatch');
    const old = await receive('cheque', 50000, 'CHQ-S-4OLD', day);
    await expect(settle(bounced, old)).rejects.toThrow('invalid_date');                   // received before the bounce
    await expect(settle(bounced, bounced)).rejects.toThrow('invalid_event');
    await expect(settle(bounced, randomUUID())).rejects.toThrow('not_found');
    const supplierSide = (await db.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM payments WHERE direction = 'out' LIMIT 1`)))[0]!.id;
    await expect(settle(bounced, supplierSide)).rejects.toThrow('not_found');
    expect(await db.asAdmin((q) => q(`SELECT 1 FROM bounced_settlements WHERE bounced_payment_id = $1`, [bounced]))).toEqual([]);

    // one payment of 50 000 cannot settle two papers of 50 000 / a bigger one
    const b2 = await receive('cheque', 50000, 'CHQ-S-4E');
    await setStatus(b2, 'bounced', later);
    await settle(bounced, ok);
    await expect(settle(b2, ok)).rejects.toThrow('over_allocated');
    // a bigger payment settles two small papers
    const s1 = await receive('cheque', 20000, 'CHQ-S-5A');
    const s2 = await receive('cheque', 30000, 'CHQ-S-5B');
    await setStatus(s1, 'bounced', later);
    await setStatus(s2, 'bounced', later);
    const big = await receive('cheque', 50000, 'CHQ-S-5C', later);
    await settle(s1, big);
    await settle(s2, big);
    expect(((await followUp(big)).settles as unknown[]).length).toBe(2);
  });

  it('refuses a protest once the paper is settled, and keeps the protest when it is settled later', async () => {
    const l1 = await receive('lcn', 60000, 'LCN-S-6');
    await setStatus(l1, 'bounced', day);
    const r = await receive('cheque', 60000, 'CHQ-S-6B', later);
    await settle(l1, r);
    await expect(protest(l1, later, 100)).rejects.toThrow('invalid_transition');
    const l2 = await receive('lcn', 60000, 'LCN-S-7');
    await setStatus(l2, 'bounced', day);
    await protest(l2, later, 4000);
    const r2 = await receive('cheque', 60000, 'CHQ-S-7B', later);
    await settle(l2, r2);
    expect(await followUp(l2)).toMatchObject({ protest: { costCentimes: 4000 }, settlement: { effective: true } });
  });

  it('keeps the books balanced after every scenario above', async () => {
    expect((await checks()).filter((c) => c.diff_centimes !== '0')).toEqual([]);
    for (const t of ['received_instrument_protests', 'bounced_settlements']) {
      await expect(db.asAdmin((q) => q(`DELETE FROM ${t}`))).rejects.toThrow();
      await expect(db.asAdmin((q) => q(`UPDATE ${t} SET note = 'x'`))).rejects.toThrow();
    }
  });
});

// ---- review fixes: VAT day, endorsement returned, meta -----------------------------------------------------------

async function pinSession(c: InvoicingCo): Promise<string> {
  await db.asAdmin(async (q) => {
    await q('INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false) ON CONFLICT DO NOTHING', [c.co.deviceId, createHash('sha256').update(c.co.deviceId).digest('hex')]);
    await q('INSERT INTO auth.credentials (user_id) SELECT m.user_id FROM memberships m WHERE m.company_id = $1 ON CONFLICT DO NOTHING', [c.co.companyId]);
  });
  const hash = createHash('sha256').update(randomUUID()).digest('hex');
  await db.asAdmin((q) =>
    q(
      `INSERT INTO auth.sessions (token_hash, company_id, user_id, device_id, expires_at, pin_verified_at, step_up_renewed_at, shared)
       VALUES ($1, $2, $3, $4, now() + interval '12 hours', now(), NULL, false)`,
      [hash, c.co.companyId, c.co.userIds.owner, c.co.deviceId],
    ),
  );
  return hash;
}
const openOfDoc = async (c: InvoicingCo, direction: 'in' | 'out', doc: string) =>
  db.asAdmin(async (q) => {
    await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true)`, [c.co.userIds.owner, c.co.companyId, c.co.deviceId]);
    return (await q<{ v: string }>(`SELECT app._document_open($1, $2)::text AS v`, [direction, doc]))[0]!.v;
  });
async function postedInvoice(c: InvoicingCo, date: string, ht = 100000): Promise<string> {
  await db.asAdmin((q) => q('UPDATE companies SET prices_include_vat=false WHERE id=$1', [c.co.companyId]));
  const invoice = await createInvoice(db, c.as('office'), c.p.customer, [serviceLine(ht, 'Prestation')], date);
  await approveInvoiceText(db, c, invoice);
  await postInvoice(db, c.as('office'), invoice, c.cat.warehouse);
  return invoice;
}
async function receiveOn(c: InvoicingCo, method: 'cheque' | 'lcn', centimes: number, number: string, paidOn: string, due: string, invoice: string | null): Promise<string> {
  const instrument = method === 'lcn' ? { number, bank_name: 'BMCE', due_date: due } : { number, bank_name: 'CIH' };
  const allocations = invoice ? [{ document_id: invoice, amount_centimes: centimes }] : [];
  return (
    await db.asUser(c.as('owner'), (q) =>
      q<{ v: string }>(`SELECT app.record_customer_payment_once($1,$2,$3::app.payment_method,$4,$5,$6::jsonb,NULL,$7::jsonb)::text AS v`, [randomUUID(), c.p.customer, method, centimes, paidOn, JSON.stringify(instrument), JSON.stringify(allocations)]),
    )
  )[0]!.v;
}

describe('5. VAT: the day an endorsed paper counts (default, the accountant may change it)', () => {
  let v: InvoicingCo;
  const vat = async (from: string, to = from) => {
    const rows = await db.asUser(v.as('owner'), (q) => q<{ side: string; vat_centimes: string }>(`SELECT side, vat_centimes::text FROM app.vat_settled_summary_range($1::date, $2::date)`, [from, to]));
    return Object.fromEntries(rows.map((r) => [r.side, Number(r.vat_centimes)]));
  };
  const endorseV = (paper: string, on: string, bill: string | null) =>
    val<string>(v.as('owner'), `SELECT app.instrument_endorse_once($1,$2,$3,$4,$5::jsonb,NULL) AS v`, [randomUUID(), paper, v.p.supplier, on, JSON.stringify(bill ? [{ document_id: bill, amount_centimes: 120000 }] : [])]);

  beforeAll(async () => {
    v = await seedInvoicing(db, 'VAT Endossement SARL');
    await db.asAdmin((q) => q('UPDATE companies SET prices_include_vat=false WHERE id=$1', [v.co.companyId]));
    await ledgerOn(db, v.co.companyId);
  }, 120_000);

  it('customer side, cheque: the collected VAT counts on the endorsement day, not before', async () => {
    const inv = await postedInvoice(v, '2026-08-01');
    const chq = await receiveOn(v, 'cheque', 120000, 'V-CHQ-1', '2026-08-05', '2026-08-05', inv);
    await endorseV(chq, '2026-08-20', null);
    expect((await vat('2026-08-19')).collected ?? 0).toBe(0);
    expect((await vat('2026-08-05')).collected ?? 0).toBe(0);
    expect((await vat('2026-08-20')).collected).toBe(20000);
    expect((await vat('2026-08-21')).collected ?? 0).toBe(0);
  });

  it('customer side, LCN: the endorsement day, whether before or after the due date', async () => {
    const before = await postedInvoice(v, '2026-08-01');
    const l1 = await receiveOn(v, 'lcn', 120000, 'V-LCN-B', '2026-08-05', '2026-10-30', before);
    await endorseV(l1, '2026-09-10', null);   // before the due date
    expect((await vat('2026-09-10')).collected).toBe(20000);
    expect((await vat('2026-10-30')).collected ?? 0).toBe(0);
    const after = await postedInvoice(v, '2026-08-02');
    const l2 = await receiveOn(v, 'lcn', 120000, 'V-LCN-A', '2026-08-05', '2026-08-10', after);
    await endorseV(l2, '2026-09-14', null);   // after the due date
    expect((await vat('2026-09-14')).collected).toBe(20000);
  });

  it('supplier side, cheque: the deductible VAT counts on the endorsement day', async () => {
    const bill = await instrumentBill(db, v, 120000, 20000);
    const chq = await receiveOn(v, 'cheque', 120000, 'V-CHQ-S', '2026-09-05', '2026-09-05', null);
    await endorseV(chq, '2026-09-11', bill);
    expect((await vat('2026-09-10')).deductible ?? 0).toBe(0);
    expect((await vat('2026-09-11')).deductible).toBe(20000);
  });

  it('supplier side, LCN before the due date: the VAT counts on the due date', async () => {
    const bill = await instrumentBill(db, v, 120000, 20000);
    const lcn = await receiveOn(v, 'lcn', 120000, 'V-LCN-SB', '2026-08-05', '2026-10-30', null);
    await endorseV(lcn, '2026-09-12', bill);
    expect((await vat('2026-09-12')).deductible ?? 0).toBe(0);
    expect((await vat('2026-10-29')).deductible ?? 0).toBe(0);
    expect((await vat('2026-10-30')).deductible).toBe(20000);
  });

  it('supplier side, LCN endorsed after the due date: the VAT counts on the endorsement day', async () => {
    const bill = await instrumentBill(db, v, 120000, 20000);
    const lcn = await receiveOn(v, 'lcn', 120000, 'V-LCN-SA', '2026-08-01', '2026-08-20', null);
    await endorseV(lcn, '2026-09-16', bill);
    expect((await vat('2026-08-20')).deductible ?? 0).toBe(0);
    expect((await vat('2026-09-15')).deductible ?? 0).toBe(0);
    expect((await vat('2026-09-16')).deductible).toBe(20000);
  });

  it('a returned endorsement ends the VAT too: the paper is bounced, nothing stays settled by it', async () => {
    const inv = await postedInvoice(v, '2026-08-04');
    const bill = await instrumentBill(db, v, 120000, 20000);
    const chq = await receiveOn(v, 'cheque', 120000, 'V-CHQ-R', '2026-08-05', '2026-08-05', inv);
    await endorseV(chq, '2026-09-17', bill);
    expect((await vat('2026-09-17')).collected).toBe(20000);
    await val(v.as('owner'), `SELECT app.instrument_endorsement_return_once($1,$2,$3,NULL) AS v`, [randomUUID(), chq, '2026-09-18']);
    // released allocations: neither side keeps a live allocation from these payments
    expect((await vat('2026-09-18')).deductible).toBe(-20000);   // given back on the return day, both sides
    expect((await vat('2026-09-18')).collected).toBe(-20000);
    expect((await vat('2026-09-19')).deductible ?? 0).toBe(0);
    expect((await vat('2026-09-17')).deductible).toBe(20000);   // history keeps the day it counted
  });
});

describe('6. Endorsement returned', () => {
  const returnIt = (paper: string, on = later, who: UserCtx = owner(), event = randomUUID()) =>
    val<string>(who, `SELECT app.instrument_endorsement_return_once($1,$2,$3,NULL) AS v`, [event, paper, on]);

  it('reverses the entry, releases the bills, bounces the paper (invoice reopens) and never goes back to recorded', async () => {
    const invoice = await postedInvoice(a, '2026-09-01');
    const bill = await instrumentBill(db, a, 120000, 20000);
    const paper = await receiveOn(a, 'cheque', 120000, 'RET-CHQ-1', day, day, invoice);
    const sp = await endorse(paper, day, [{ document_id: bill, amount_centimes: 120000 }]);
    expect(await openOf(bill)).toBe('0');
    expect(await openOfDoc(a, 'in', invoice)).toBe('0');

    const id = await returnIt(paper, later);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await status(paper)).toMatchObject({ status: 'bounced', status_changed_on: later });
    expect(await status(sp)).toMatchObject({ status: 'cancelled', status_changed_on: later });
    expect(await openOf(bill)).toBe('120000');                       // the bill is open again
    expect(await openOfDoc(a, 'in', invoice)).toBe('120000');        // the customer invoice is open again
    const released = await db.asAdmin((q) => q<{ n: string; d: string }>(`SELECT count(*)::text AS n, min(released_on)::text AS d FROM payment_allocations WHERE payment_id = $1 AND released_at IS NOT NULL`, [sp]));
    expect(released).toEqual([{ n: '1', d: later }]);

    // entries: the endorsement, then its exact mirror on the return day
    const out = await entriesOf(sp);
    expect(out).toHaveLength(4);
    const lines = out.map((r) => [r.account, r.debit, r.credit]);
    expect(lines).toEqual(expect.arrayContaining([['4411', '120000', '0'], ['51111', '0', '120000'], ['51111', '120000', '0'], ['4411', '0', '120000']]));
    expect(out.filter((r) => r.account === '4411').every((r) => r.supplier_id === a.p.supplier)).toBe(true);
    // the paper: recorded, then the normal bounce (customer debited again, paper account credited)
    const received = (await entriesOf(paper)).map((r) => [r.account, r.debit, r.credit]);
    expect(received).toEqual(expect.arrayContaining([['51111', '120000', '0'], ['51111', '0', '120000']]));
    expect((await checks()).filter((c) => c.diff_centimes !== '0')).toEqual([]);

    // never back to recorded, never endorsed again, never returned twice
    for (const s of ['recorded', 'deposited', 'cleared']) await expect(setStatus(paper, s, '2026-09-13')).rejects.toThrow('invalid_transition');
    await expect(endorse(paper, '2026-09-13')).rejects.toThrow('invalid_transition');
    await expect(returnIt(paper, '2026-09-13')).rejects.toThrow('invalid_transition');
    await expect(db.asAdmin((q) => q(`UPDATE payments SET status = 'recorded', status_changed_on = $2 WHERE id = $1`, [paper, '2026-09-13']))).rejects.toThrow();
    await expect(db.asAdmin((q) => q(`UPDATE payments SET status = 'endorsed', status_changed_on = $2 WHERE id = $1`, [sp, '2026-09-13']))).rejects.toThrow();
    // the follow-up says it, on both sides
    expect(((await followUp(paper)).endorsement as { returnedOn: string }).returnedOn).toBe(later);
    expect(((await followUp(sp)).endorsedFrom as { returnedOn: string }).returnedOn).toBe(later);
  });

  it('protest and impayé soldé apply to a returned LCN', async () => {
    const lcn = await receiveOn(a, 'lcn', 90000, 'RET-LCN-1', day, '2026-10-30', null);
    await endorse(lcn, day);
    await returnIt(lcn, later);
    await protest(lcn, later, 3000);
    const repay = await receive('cheque', 90000, 'RET-REPAY-1', later);
    await settle(lcn, repay);
    expect(await followUp(lcn)).toMatchObject({ protest: { costCentimes: 3000 }, settlement: { effective: true } });
  });

  it('is replay-safe', async () => {
    const paper = await receive('cheque', 20000, 'RET-REPLAY');
    await endorse(paper);
    const ev = randomUUID();
    const first = await returnIt(paper, later, owner(), ev);
    expect(await returnIt(paper, later, owner(), ev)).toBe(first);
    expect(await db.asAdmin((q) => q<{ n: string }>(`SELECT count(*)::text AS n FROM received_instrument_endorsement_returns WHERE payment_id = $1`, [paper]))).toEqual([{ n: '1' }]);
  });

  it('refuses: not endorsed, a day before the endorsement or after today, a supplier payment id, no right', async () => {
    const recorded = await receive('cheque', 10000, 'RET-NOT-ENDORSED');
    await expect(returnIt(recorded)).rejects.toThrow('invalid_transition');
    const dep = await receive('cheque', 10000, 'RET-DEP');
    await setStatus(dep, 'deposited', day);
    await expect(returnIt(dep)).rejects.toThrow('invalid_transition');
    const paper = await receive('cheque', 10000, 'RET-DATES');
    const sp = await endorse(paper, later);
    await expect(returnIt(paper, day)).rejects.toThrow('invalid_date');       // before the endorsement
    await expect(returnIt(paper, '2999-01-01')).rejects.toThrow('invalid_date');
    await expect(returnIt(sp)).rejects.toThrow('not_found');                  // the supplier-side id
    await expect(returnIt(paper, later, a.as('office'))).rejects.toThrow('forbidden_role');
    await expect(returnIt(randomUUID())).rejects.toThrow('not_found');
    expect(await status(paper)).toMatchObject({ status: 'endorsed' });
    expect(await status(sp)).toMatchObject({ status: 'endorsed' });
    // a plain status call cannot bounce an endorsed paper: only the return can
    await expect(setStatus(paper, 'bounced', '2026-09-13')).rejects.toThrow('invalid_transition');
  });

  it('asks the PIN above 10 000 DH like endorsing', async () => {
    const hash = await pinSession(a);
    const big = await receive('cheque', 2_000_000, 'RET-BIG');
    const call = `SELECT app.instrument_endorse_once($1,$2,$3,$4,'[]'::jsonb,NULL)`;
    expect(await asApi('owner', hash, call, [randomUUID(), big, a.p.supplier, day])).toBe('ok');
    const ret = `SELECT app.instrument_endorsement_return_once($1,$2,$3,NULL)`;
    expect(await asApi('owner', '', ret, [randomUUID(), big, later])).toContain('pin_required');
    expect(await status(big)).toMatchObject({ status: 'endorsed' });
    expect(await asApi('owner', hash, ret, [randomUUID(), big, later])).toBe('ok');
    expect(await status(big)).toMatchObject({ status: 'bounced' });
  });

  it('refuses a return dated in a locked period, and changes nothing', async () => {
    const paper = await receive('cheque', 30000, 'RET-LOCK', '2026-08-05');
    const sp = await endorse(paper, '2026-08-10');
    await lockPeriodForTest(db, a.co.companyId, 2026, 8);
    await expect(returnIt(paper, '2026-08-12')).rejects.toThrow(/period_locked|year_closed/);
    expect(await status(paper)).toMatchObject({ status: 'endorsed' });
    expect(await status(sp)).toMatchObject({ status: 'endorsed' });
    expect(await db.asAdmin((q) => q(`SELECT 1 FROM received_instrument_endorsement_returns WHERE payment_id = $1`, [paper]))).toEqual([]);
    await returnIt(paper, later);   // September is open
    expect(await status(paper)).toMatchObject({ status: 'bounced' });
  });
});

describe('7. The ledger and bank hooks stay in place (a later restate cannot drop them silently)', () => {
  const body = async (name: string) =>
    (await db.asAdmin((q) => q<{ src: string }>(`SELECT string_agg(p.prosrc, E'\\n') AS src FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app' AND p.proname = $1`, [name])))[0]!.src;

  it('_ledger_lines_payment_status calls the endorsement builders; _ledger_from_payment_status records a skip', async () => {
    const wrapper = await body('_ledger_lines_payment_status');
    expect(wrapper).toContain('_ledger_lines_endorsement(');
    expect(wrapper).toContain('_ledger_lines_endorsement_return(');
    expect(wrapper).toContain('_ledger_lines_payment_status_base(');
    expect(await body('_ledger_from_payment_status')).toContain("'skip'");
  });

  it('the VAT readers, the bounce path and the bank proposals know « endorsed »', async () => {
    for (const fn of ['_ledger_vat_pay_eff', '_ledger_vat_pays', 'vat_settled_summary_range', 'vat_settled_opening_range', '_ledger_vat_historical_state']) {
      expect(await body(fn), fn).toContain('_ledger_vat_hday(');
    }
    expect(await body('set_payment_status')).toContain("'endorsed'");
    expect(await body('bank_proposals')).toContain("'endorsed'");
    for (const fn of ['_ledger_checks_sales', '_ledger_checks_purchases', 'ledger_checks_by_partner']) expect(await body(fn), fn).toContain("'endorsed'");
  });
});
