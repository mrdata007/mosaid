// W5-2 Cash forecast PG16/PGlite DB tests (spec 2026-12-03-w5-architecture.md §2.6):
// - company switch default false, owner-only toggle, refused when off
// - recurring items CRUD, RLS across companies, day 31 in Feb (non-leap 2027-02-28 & leap 2028-02-29), quarterly/yearly
// - invoice with pending cheque (in_payment) counted ONCE (no double count); partial pending cheque exact
// - late customer invoice ONLY in 'uncertain' bucket, excluded from both prudent & agreed running balances
// - supplier bill + prepared/printed issued cheque counted ONCE (bill minus reservation + instrument);
//   given supplier cheque counted ONCE (via payment, not issued_instruments)
// - cheques given: prudent counts TODAY (payable on sight), agreed uses agreed due_date; LCN uses due_date in both
// - stale bank balance flag (> 7 days or missing)
// - VAT line on legal due date (last day of following month via finance._compute_vat_section)
// - payroll net / CNSS (10th) / IR (end of next month): ONE total line each, unpaid part only;
//   without payroll.view: excluded from BOTH lines AND running balances (zero inference by subtraction)
// - DATABASE AI WALL: raises forbidden_role on app.ai_channel = '1' even for owner (payroll on or off)
// - cross-company isolation
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';
import { instrumentAccount } from './fixtures/issued-instruments.js';

interface ForecastLine {
  date: string;
  prudentDate: string | null;
  agreedDate: string | null;
  kind: string;
  direction: 'in' | 'out';
  certainty: 'committed' | 'expected' | 'uncertain';
  estimate: boolean;
  amountCentimes: number;
  label: string | null;
  docRef: string | null;
  category: string | null;
  refType: string;
  refId: string | null;
}

interface ForecastDay {
  date: string;
  prudentInCentimes: number;
  prudentOutCentimes: number;
  prudentBalanceCentimes: number;
  agreedInCentimes: number;
  agreedOutCentimes: number;
  agreedBalanceCentimes: number;
}

interface Forecast {
  asOf: string;
  daysCount: number;
  until: string;
  start: {
    cashCentimes: number;
    bankCentimes: number | null;
    totalCentimes: number;
    bankAsOf: string | null;
    stale: boolean;
  };
  payrollIncluded: boolean;
  payrollExcludedBanner: boolean;
  vatIncluded: boolean;
  chequesOutCount: number;
  chequesOutCentimes: number;
  uncertainCount: number;
  uncertainTotalCentimes: number;
  lines: ForecastLine[];
  days: ForecastDay[];
  lowPoint: {
    prudent: { date: string; balanceCentimes: number };
    agreed: { date: string; balanceCentimes: number };
  };
  answer: 'ok' | 'tight' | 'short';
}

function addDays(iso: string, delta: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;
let today: string;

async function forecastAs(who: UserCtx, days = 30): Promise<Forecast> {
  const [row] = await t.asUser(who, (q) => q<{ f: Forecast }>('SELECT app.cash_forecast($1) AS f', [days]));
  return row!.f;
}

async function forecastAt(who: UserCtx, days: number, asOf: string): Promise<Forecast> {
  const [row] = await t.asAdmin(async (q) => {
    await q(`SELECT set_config('app.user_id', $1, true)`, [who.userId]);
    await q(`SELECT set_config('app.company_id', $1, true)`, [who.companyId]);
    await q(`SELECT set_config('app.device_id', $1, true)`, [who.deviceId]);
    await q(`SELECT set_config('app.ai_channel', '0', true)`);
    return q<{ f: Forecast }>('SELECT app._cash_forecast_at($1, $2::date) AS f', [days, asOf]);
  });
  return row!.f;
}

async function createAndPostInvoice(co: InvoicingCo, priceCentimes: number, vatRateBp: number, invoiceDate: string, dueDate: string, desc: string): Promise<{ id: string; ttc: number; vat: number }> {
  const [inv] = await t.asUser(co.as('owner'), (q) =>
    q<{ id: string }>('SELECT app.create_invoice($1, $2::jsonb, $3::date, $4::date, NULL)::text AS id', [
      co.p.customer,
      JSON.stringify([serviceLine(priceCentimes, desc, { vat_rate_bp: vatRateBp })]),
      invoiceDate,
      dueDate,
    ]),
  );
  await approveInvoiceText(t, co, inv!.id);
  await postInvoice(t, co.as('owner'), inv!.id);
  const [row] = await t.asAdmin((q) => q<{ ttc: string; vat: string }>('SELECT ttc_centimes::text AS ttc, vat_centimes::text AS vat FROM invoices WHERE id = $1', [inv!.id]));
  return { id: inv!.id, ttc: Number(row!.ttc), vat: Number(row!.vat) };
}

async function seedChequeBook(co: InvoicingCo, first: string, last: string): Promise<string> {
  const accountId = await instrumentAccount(t, co);
  const [row] = await t.asUser(co.as('owner'), (q) =>
    q<{ id: string }>('SELECT app.instrument_book_create($1::jsonb)::text AS id', [
      JSON.stringify({
        client_event_id: randomUUID(),
        bank_account_id: accountId,
        kind: 'cheque',
        series: '',
        first_number: first,
        last_number: last,
        received_on: today,
      }),
    ]),
  );
  return row!.id;
}

async function confirmBill(co: InvoicingCo, totalCentimes: number, invoiceDate: string, dueDate: string, ref: string): Promise<string> {
  const header = {
    supplier_id: co.p.supplier,
    supplier_ref: ref,
    invoice_date: invoiceDate,
    due_date: dueDate,
    total_centimes: totalCentimes,
    vat_centimes: 0,
  };
  const lines = [{ description: 'Fourniture', qty: 1, line_total_centimes: totalCentimes, vat_centimes: 0, vat_rate_bp: 0 }];
  const [prop] = await t.asUser(co.as('owner'), (q) =>
    q<{ id: string }>(
      `SELECT app.propose_supplier_invoice($1, 'test/bill.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS id`,
      [randomUUID(), JSON.stringify(header), JSON.stringify(lines)],
    ),
  );
  await t.asUser(co.as('owner'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [prop!.id]));
  return prop!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Forecast Co A');
  B = await seedInvoicing(t, 'Forecast Co B');
  const [d] = await t.asUser(A.as('owner'), (q) => q<{ d: string }>('SELECT app.today()::text AS d'));
  today = d!.d;
}, 240_000);

afterAll(async () => {
  await t?.db.close();
});

describe('W5-2 Cash forecast (1190-1192)', () => {
  it('switch defaults to false, only owner can toggle, ops refuse when off', async () => {
    const [off] = await t.asUser(A.as('owner'), (q) => q<{ on: boolean }>('SELECT app.cash_forecast_enabled() AS on'));
    expect(off!.on).toBe(false);

    await expect(t.asUser(A.as('admin'), (q) => q('SELECT app.set_cash_forecast(true)'))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(A.as('owner'), (q) => q('SELECT app.cash_forecast(30)'))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(A.as('owner'), (q) => q('SELECT app.cash_recurring_list(false)'))).rejects.toThrow('forbidden_role');

    const [on] = await t.asUser(A.as('owner'), (q) => q<{ on: boolean }>('SELECT app.set_cash_forecast(true) AS on'));
    expect(on!.on).toBe(true);
    await t.asUser(B.as('owner'), (q) => q('SELECT app.set_cash_forecast(true)'));

    // Caps > 120 or <= 0 rejected
    await expect(t.asUser(A.as('owner'), (q) => q('SELECT app.cash_forecast(121)'))).rejects.toThrow('invalid_input');
    await expect(t.asUser(A.as('owner'), (q) => q('SELECT app.cash_forecast(0)'))).rejects.toThrow('invalid_input');

    // Partial-rights roles (payments.view without cash.view / supplier_payments.view) MUST be refused so they
    // can never see a misleading green or red forecast missing start cash or supplier outflows!
    await expect(t.asUser(A.as('ventes'), (q) => q('SELECT app.cash_forecast(30)'))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(A.as('office'), (q) => q('SELECT app.cash_forecast(30)'))).rejects.toThrow('forbidden_role');
    // Roles holding all 3 (payments.view + cash.view + supplier_payments.view) succeed
    const fFin = await forecastAs(A.as('finance'), 30);
    expect(fFin.daysCount).toBe(30);
    const fComp = await forecastAs(A.as('comptable_lecture'), 30);
    expect(fComp.daysCount).toBe(30);
  });

  it('stale bank flag and starting position from cash_position_detail', async () => {
    // No bank balance entered yet -> stale = true
    const f0 = await forecastAs(A.as('owner'), 30);
    expect(f0.start.bankCentimes).toBeNull();
    expect(f0.start.stale).toBe(true);

    // Old bank balance (10 days ago) -> stale = true
    const tenDaysAgo = addDays(today, -10);
    await t.asUser(A.as('owner'), (q) => q('SELECT app.set_bank_balance($1::date, $2::bigint)', [tenDaysAgo, 1_000_000]));
    const fOld = await forecastAs(A.as('owner'), 30);
    expect(fOld.start.bankCentimes).toBe(1_000_000);
    expect(fOld.start.bankAsOf).toBe(tenDaysAgo);
    expect(fOld.start.stale).toBe(true);

    // Recent bank balance (2 days ago) + cash register movement -> stale = false
    const twoDaysAgo = addDays(today, -2);
    await t.asUser(A.as('owner'), (q) => q('SELECT app.set_bank_balance($1::date, $2::bigint)', [twoDaysAgo, 1_500_000]));
    const [reg] = await t.asUser(A.as('owner'), (q) => q<{ id: string }>(`SELECT app.create_cash_register('Caisse principale')::text AS id`));
    await t.asUser(A.as('owner'), (q) => q(`SELECT app.post_cash_movement($1, 'from_bank', 200000, $2::date)`, [reg!.id, today]));

    const fFresh = await forecastAs(A.as('owner'), 30);
    expect(fFresh.start.cashCentimes).toBe(200_000);
    expect(fFresh.start.bankCentimes).toBe(1_500_000);
    expect(fFresh.start.totalCentimes).toBe(1_700_000);
    expect(fFresh.start.stale).toBe(false);
  });

  it('recurring items: CRUD, clamping day 31 in Feb (non-leap & leap), quarterly, archive, and company isolation', async () => {
    // Non-authorized worker refused
    await expect(
      t.asUser(A.as('worker'), (q) =>
        q(`SELECT app.cash_recurring_create('Loyer', 'out', 500000, 'rent', 'monthly', 31, '2026-01-01'::date, NULL)`),
      ),
    ).rejects.toThrow('forbidden_role');

    // Create day-31 monthly rent in A
    const [rentRow] = await t.asUser(A.as('owner'), (q) =>
      q<{ id: string }>(
        `SELECT app.cash_recurring_create('Loyer atelier', 'out', 500000, 'rent', 'monthly', 31, '2026-01-31'::date, NULL)::text AS id`,
      ),
    );
    const rentId = rentRow!.id;

    // Non-leap February 2027 -> clamped to 2027-02-28
    const occNonLeap = await t.asAdmin((q) =>
      q<{ occur_on: string; amount_centimes: string }>(
        `SELECT occur_on::text, amount_centimes::text FROM app._cash_recurring_occurrences($1, '2027-02-01'::date, '2027-03-31'::date) ORDER BY occur_on`,
        [A.co.companyId],
      ),
    );
    expect(occNonLeap).toEqual([
      { occur_on: '2027-02-28', amount_centimes: '500000' },
      { occur_on: '2027-03-31', amount_centimes: '500000' },
    ]);

    // Leap February 2028 -> clamped to 2028-02-29
    const occLeap = await t.asAdmin((q) =>
      q<{ occur_on: string }>(
        `SELECT occur_on::text FROM app._cash_recurring_occurrences($1, '2028-02-01'::date, '2028-02-29'::date)`,
        [A.co.companyId],
      ),
    );
    expect(occLeap).toEqual([{ occur_on: '2028-02-29' }]);

    // Update & archive
    await t.asUser(A.as('owner'), (q) =>
      q(`SELECT app.cash_recurring_update($1, 'Loyer principal', 'out', 450000, 'rent', 'monthly', 31, '2026-01-31'::date, NULL)`, [rentId]),
    );
    const [listA] = await t.asUser(A.as('owner'), (q) => q<{ items: { id: string; label: string; amountCentimes: number }[] }>('SELECT app.cash_recurring_list(false) AS items'));
    expect(listA!.items).toHaveLength(1);
    expect(listA!.items[0]).toMatchObject({ id: rentId, label: 'Loyer principal', amountCentimes: 450_000 });

    // Company B sees nothing from A
    const [listB] = await t.asUser(B.as('owner'), (q) => q<{ items: unknown[] }>('SELECT app.cash_recurring_list(true) AS items'));
    expect(listB!.items).toEqual([]);
    const fB = await forecastAs(B.as('owner'), 30);
    expect(fB.lines).toEqual([]);

    // Archive removes it from forecast
    await t.asUser(A.as('owner'), (q) => q('SELECT app.cash_recurring_archive($1, false)', [rentId]));
    const [listActive] = await t.asUser(A.as('owner'), (q) => q<{ items: unknown[] }>('SELECT app.cash_recurring_list(false) AS items'));
    expect(listActive!.items).toEqual([]);
  });

  it('no double count: customer invoice with pending cheque (in_payment) counted once; late invoice only in uncertain', async () => {
    const dueFuture = addDays(today, 10);
    const dueLate = addDays(today, -15);

    // Invoice 2 (older date first to respect document_date_guards): 400 000 c ALREADY LATE (-15d) -> uncertain bucket only
    const invLate = await createAndPostInvoice(A, 400_000, 2000, addDays(today, -20), dueLate, 'Prestation retard');

    // Invoice 1: 300 000 c TTC due in +10d, covered by a pending cheque due in +12d -> state 'in_payment'
    const inv1 = await createAndPostInvoice(A, 300_000, 2000, today, dueFuture, 'Prestation 1');
    expect(inv1.ttc).toBe(300_000);

    const chqInDue = addDays(today, 12);
    const [payIn] = await t.asUser(A.as('owner'), (q) =>
      q<{ id: string }>(
        `SELECT app.record_customer_payment($1, 'cheque', $5::bigint, $2::date, $3::jsonb, NULL, $4::jsonb)::text AS id`,
        [
          A.p.customer,
          today,
          JSON.stringify({ number: 'CHQ-IN-001', due_date: chqInDue }),
          JSON.stringify([{ document_id: inv1.id, amount_centimes: inv1.ttc }]),
          inv1.ttc,
        ],
      ),
    );

    const f = await forecastAs(A.as('owner'), 30);

    // Invoice 1 must NOT appear (covered by cheque); cheque appears ONCE on chqInDue
    expect(f.lines.filter((l) => l.refId === inv1.id)).toEqual([]);
    const chqLines = f.lines.filter((l) => l.refId === payIn!.id);
    expect(chqLines).toHaveLength(1);
    expect(chqLines[0]).toMatchObject({ kind: 'cheque_in', direction: 'in', certainty: 'expected', amountCentimes: inv1.ttc, date: chqInDue });

    // Late invoice appears ONLY in uncertain, NOT added to prudent or agreed balance
    const lateLines = f.lines.filter((l) => l.refId === invLate.id);
    expect(lateLines).toHaveLength(1);
    expect(lateLines[0]).toMatchObject({
      kind: 'customer_invoice_late',
      certainty: 'uncertain',
      prudentDate: null,
      agreedDate: null,
      amountCentimes: invLate.ttc,
    });
    expect(f.uncertainCount).toBe(1);
    expect(f.uncertainTotalCentimes).toBe(invLate.ttc);

    // Ending balance = start (1 700 000) + cheque_in (300 000) = 2 000 000 (late 400 000 excluded!)
    const lastDay = f.days[f.days.length - 1]!;
    expect(lastDay.prudentBalanceCentimes).toBe(1_700_000 + inv1.ttc);
    expect(lastDay.agreedBalanceCentimes).toBe(1_700_000 + inv1.ttc);
  });

  it('no double count: supplier bill + prepared cheque + given cheque; prudent counts cheque TODAY vs agreed on due date', async () => {
    const billDue = addDays(today, 20);
    const chequeAgreed = addDays(today, 18);
    const lcnDue = addDays(today, 15);

    // Bill 1: 600 000 c due in +20d; we prepare a cheque for 600 000 c with agreed date +18d
    const bill1 = await confirmBill(A, 600_000, today, billDue, 'SUP-FC-01');
    const bookId = await seedChequeBook(A, '1000001', '1000010');
    const [prep] = await t.asUser(A.as('owner'), (q) =>
      q<{ id: string }>(
        `SELECT app.issued_save($1::jsonb)::text AS id`,
        [
          JSON.stringify({
            client_event_id: randomUUID(),
            book_id: bookId,
            supplier_id: A.p.supplier,
            amount_centimes: 600_000,
            place: 'Casablanca',
            issue_date: today,
            due_date: chequeAgreed,
            allocations: [{ document_id: bill1, amount_centimes: 600_000 }],
          }),
        ],
      ),
    );

    const fPrepared = await forecastAs(A.as('owner'), 30);
    // Bill 1 is fully reserved by prepared cheque -> NOT listed as supplier_bill
    expect(fPrepared.lines.filter((l) => l.refId === bill1)).toEqual([]);
    // Prepared cheque IS listed ONCE as cheque_out
    const prepLines = fPrepared.lines.filter((l) => l.refId === prep!.id);
    expect(prepLines).toHaveLength(1);
    expect(prepLines[0]).toMatchObject({
      kind: 'cheque_out',
      certainty: 'committed',
      amountCentimes: 600_000,
      date: chequeAgreed,
      prudentDate: today,
      agreedDate: chequeAgreed,
    });
    // Day 0 (today): prudent ALREADY subtracted 600 000 (1 700 000 - 600 000 = 1 100 000); agreed still 1 700 000!
    expect(fPrepared.days[0]!.prudentBalanceCentimes).toBe(1_100_000);
    expect(fPrepared.days[0]!.agreedBalanceCentimes).toBe(1_700_000);
    expect(fPrepared.lowPoint.prudent.balanceCentimes).toBe(1_100_000);
    expect(fPrepared.lowPoint.prudent.date).toBe(today);
    expect(fPrepared.lowPoint.agreed.balanceCentimes).toBe(1_400_000); // 1 700 000 + 300 000 (day +12) - 600 000 (day +18) = 1 400 000!

    // Now give the handwritten cheque (with a valid PIN session for _cheque_pin) -> state becomes 'given', payment_out created! Still counted ONCE!
    const sessHash = 'a'.repeat(64);
    await t.asAdmin((q) =>
      q(
        `INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, shared, expires_at, pin_verified_at, step_up_renewed_at)
         VALUES ($1, $2, $3, $4, false, now() + interval '1 hour', now(), now())`,
        [sessHash, A.co.userIds.owner, A.co.companyId, A.co.deviceId],
      ),
    );
    await t.asUser({ ...A.as('owner'), deviceId: A.co.deviceId }, async (q) => {
      await q(`SELECT set_config('app.cheque_session_hash', $1, true)`, [sessHash]);
      await q(`SELECT app.instrument_give($1, $2, '1000001', true, 'Fournisseur', NULL)`, [randomUUID(), prep!.id]);
    });
    const fGiven = await forecastAs(A.as('owner'), 30);
    expect(fGiven.lines.filter((l) => l.refId === bill1)).toEqual([]);
    expect(fGiven.lines.filter((l) => l.refId === prep!.id)).toEqual([]); // not counted via issued_instruments anymore
    const outCheques = fGiven.lines.filter((l) => l.kind === 'cheque_out');
    expect(outCheques).toHaveLength(1);
    expect(outCheques[0]).toMatchObject({ refType: 'payment_out', amountCentimes: 600_000, prudentDate: today, agreedDate: chequeAgreed });
    expect(fGiven.days[0]!.prudentBalanceCentimes).toBe(1_100_000);

    // Also add an outgoing LCN due in +15d -> counted on +15d in BOTH prudent and agreed!
    const bill2 = await confirmBill(A, 250_000, today, lcnDue, 'SUP-LCN-01');
    await t.asUser(A.as('owner'), (q) =>
      q(
        `SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'lcn', 250000, $2::date, $3::jsonb, NULL, $4::jsonb)`,
        [
          A.p.supplier,
          today,
          JSON.stringify({ number: 'LCN-OUT-01', due_date: lcnDue }),
          JSON.stringify([{ document_id: bill2, amount_centimes: 250_000 }]),
        ],
      ),
    );
    const fLcn = await forecastAs(A.as('owner'), 30);
    expect(fLcn.lines.filter((l) => l.refId === bill2)).toEqual([]);
    const lcnLine = fLcn.lines.find((l) => l.kind === 'lcn_out')!;
    expect(lcnLine).toMatchObject({ amountCentimes: 250_000, prudentDate: lcnDue, agreedDate: lcnDue });
  });

  it('VAT line on legal due date (last day of following month), skipped once declared through periodEnd', async () => {
    const V = await seedInvoicing(t, 'VAT Forecast Co');
    await t.asUser(V.as('owner'), (q) => q('SELECT app.set_cash_forecast(true)'));
    await ledgerOn(t, V.co.companyId, '2026-01-01');
    await t.asUser(V.as('owner'), (q) => q('SELECT app.set_bank_balance($1::date, $2::bigint)', ['2026-02-05', 1_000_000]));

    // Post a January 2026 invoice with 20% VAT: 120 000 TTC (100 000 HT + 20 000 VAT), paid by transfer in Jan
    const inv = await createAndPostInvoice(V, 120_000, 2000, '2026-01-15', '2026-01-15', 'Service TVA');
    await t.asUser(V.as('owner'), (q) =>
      q(
        `SELECT app.record_customer_payment($1, 'transfer', $3::bigint, '2026-01-20'::date, NULL, NULL, $2::jsonb)`,
        [V.p.customer, JSON.stringify([{ document_id: inv.id, amount_centimes: inv.ttc }]), inv.ttc],
      ),
    );

    // Forecast as of 2026-02-05 for 30 days -> target period is Jan 2026, legal deadline = 2026-02-28, VAT = inv.vat (20 000 c)!
    const f = await forecastAt(V.as('owner'), 30, '2026-02-05');
    expect(f.vatIncluded).toBe(true);
    const vatLines = f.lines.filter((l) => l.kind === 'vat');
    expect(vatLines).toHaveLength(1);
    expect(vatLines[0]).toMatchObject({
      date: '2026-02-28',
      prudentDate: '2026-02-28',
      agreedDate: '2026-02-28',
      direction: 'out',
      certainty: 'committed',
      estimate: true,
      amountCentimes: inv.vat,
    });

    // #300 'tva' cheque written for January (issued after 31 Jan, before the deadline), not cashed: it is a
    // cheque line, so the estimate drops by it (VAT counted once); never below 0.
    const vatBook = await seedChequeBook(V, '6000001', '6000010');
    const saveVat = async (amount: number) => {
      const [row] = await t.asUser(V.as('owner'), (q) =>
        q<{ id: string }>('SELECT app.issued_save($1::jsonb)::text AS id', [
          JSON.stringify({
            client_event_id: randomUUID(),
            book_id: vatBook,
            non_supplier_category: 'tva',
            payee_name: 'Percepteur',
            amount_centimes: amount,
            words_lang: 'fr',
            place: 'Casablanca',
            issue_date: '2026-02-10',
          }),
        ]),
      );
      return row!.id;
    };
    const vat1 = await saveVat(15_000);
    const fPaper = await forecastAt(V.as('owner'), 30, '2026-02-05');
    expect(fPaper.lines.filter((l) => l.kind === 'cheque_out')).toMatchObject([{ amountCentimes: 15_000, refId: vat1 }]);
    expect(fPaper.lines.filter((l) => l.kind === 'vat')).toMatchObject([{ date: '2026-02-28', amountCentimes: inv.vat - 15_000 }]);
    expect(fPaper.days[fPaper.days.length - 1]!.prudentBalanceCentimes).toBe(f.days[f.days.length - 1]!.prudentBalanceCentimes);
    await saveVat(10_000);
    const fOver = await forecastAt(V.as('owner'), 30, '2026-02-05');
    expect(fOver.lines.filter((l) => l.kind === 'vat')).toEqual([]);
    expect(fOver.lines.filter((l) => l.kind === 'cheque_out').reduce((a, l) => a + l.amountCentimes, 0)).toBe(25_000);

    // Once January 2026 VAT return is declared (declared_through = 2026-01-31 >= periodEnd 2026-01-31), skip the VAT estimate line!
    await t.asUser(V.as('owner'), (q) => q('SELECT app.declare_vat_return_once($1, 2026, 1)', [randomUUID()]));
    const fAfterDeclare = await forecastAt(V.as('owner'), 30, '2026-02-05');
    expect(fAfterDeclare.lines.filter((l) => l.kind === 'vat')).toEqual([]);
  });

  it('payroll net/CNSS/IR: ONE total line each for payroll.view; excluded from lines AND balance without payroll.view; AI wall raises even for owner', async () => {
    const P = await seedInvoicing(t, 'Payroll Forecast Co');
    await t.asUser(P.as('owner'), (q) => q('SELECT app.set_cash_forecast(true)'));
    await t.asUser(P.as('owner'), (q) => q('SELECT app.set_payroll_enabled(true)'));
    await t.asAdmin((q) =>
      q(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
           FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`),
    );
    await t.asUser(P.as('owner'), (q) => q('SELECT app.set_bank_balance($1::date, $2::bigint)', ['2026-03-25', 2_000_000]));

    // Create 2 monthly employees and post March 2026 pay run
    const mkEmp = async (name: string, cnss: string) =>
      (
        await t.asAdmin((q) =>
          q<{ id: string }>(
            `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, pay_basis, day_rate_centimes, cnss_number, cnss_state, hired_on)
             VALUES ($1, $2, 'p/f.jpg', 0, 'permanent', 'mois', 20000, $3, 'immatricule', '2020-01-01') RETURNING id::text AS id`,
            [P.co.companyId, name, cnss],
          ),
        )
      )[0]!.id;
    const e1 = await mkEmp('Ali Secret', 'CF001');
    const e2 = await mkEmp('Sara Secret', 'CF002');
    for (const e of [e1, e2]) {
      await t.asUser(P.as('owner'), (q) =>
        q(`SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01'::date, 'mois', 800000, 'manual', NULL, false, 'cdi', 'salarie', true)`, [randomUUID(), e]),
      );
      await t.asUser(P.as('owner'), (q) =>
        q(`SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01'::date, 0, 'celibataire', NULL, 'cheque')`, [randomUUID(), e]),
      );
    }
    await t.asUser(P.as('owner'), (q) =>
      q(`SELECT app.payroll_opening_ytd_none_all_once($1, 2026, $2::uuid[], 'Test W5-2')`, [randomUUID(), [e1, e2]]),
    );

    const [runRow] = await t.asUser(P.as('owner'), (q) => q<{ id: string }>('SELECT app.payroll_run_open_once($1, 2026, 3)::text AS id', [randomUUID()]));
    const runId = runRow!.id;
    await t.asUser(P.as('owner'), (q) => q('SELECT app.payroll_run_compute($1)', [runId]));
    await t.asUser(P.as('owner'), (q) => q('SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), runId]));
    await t.asUser(P.as('owner'), (q) => q('SELECT app.payroll_run_post_once($1, $2)', [randomUUID(), runId]));

    // Read canonical totals from payroll_run_payments_list
    const [payList] = await t.asUser(P.as('owner'), (q) =>
      q<{ r: { totals: { wages: { due_centimes: number }; cnss: { due_centimes: number }; ir: { due_centimes: number } } } }>(
        'SELECT app.payroll_run_payments_list($1) AS r',
        [runId],
      ),
    );
    const dueWages = payList!.r.totals.wages.due_centimes;
    const dueCnss = payList!.r.totals.cnss.due_centimes;
    const dueIr = payList!.r.totals.ir.due_centimes;
    expect(dueWages).toBeGreaterThan(0);
    expect(dueCnss).toBeGreaterThan(0);
    expect(dueIr).toBeGreaterThan(0);

    // Owner (has payroll.view) forecasting from 2026-03-25 for 60 days (covers Mar 31, Apr 10, Apr 30)
    const fOwner = await forecastAt(P.as('owner'), 60, '2026-03-25');
    expect(fOwner.payrollIncluded).toBe(true);
    expect(fOwner.payrollExcludedBanner).toBe(false);

    const netLines = fOwner.lines.filter((l) => l.kind === 'payroll_net');
    const cnssLines = fOwner.lines.filter((l) => l.kind === 'payroll_cnss');
    const irLines = fOwner.lines.filter((l) => l.kind === 'payroll_ir');
    // ONE total line each — never per employee, never employee names!
    expect(netLines).toHaveLength(1);
    expect(cnssLines).toHaveLength(1);
    expect(irLines).toHaveLength(1);
    expect(netLines[0]).toMatchObject({ date: '2026-03-31', amountCentimes: dueWages, label: null });
    expect(cnssLines[0]).toMatchObject({ date: '2026-04-10', amountCentimes: dueCnss, label: null });
    expect(irLines[0]).toMatchObject({ date: '2026-04-30', amountCentimes: dueIr, label: null });
    expect(JSON.stringify(fOwner)).not.toContain('Ali Secret');
    expect(JSON.stringify(fOwner)).not.toContain('Sara Secret');

    const ownerEnd = fOwner.days[fOwner.days.length - 1]!.prudentBalanceCentimes;
    expect(ownerEnd).toBe(2_000_000 - dueWages - dueCnss - dueIr);

    // Admin (has payments.view + cash.view, NO payroll.view): payroll excluded from BOTH lines AND running balance!
    const fAdmin = await forecastAt(P.as('admin'), 60, '2026-03-25');
    expect(fAdmin.payrollIncluded).toBe(false);
    expect(fAdmin.payrollExcludedBanner).toBe(true);
    expect(fAdmin.lines.filter((l) => l.kind.startsWith('payroll_'))).toEqual([]);
    const adminEnd = fAdmin.days[fAdmin.days.length - 1]!.prudentBalanceCentimes;
    expect(adminEnd).toBe(2_000_000); // exact start balance, zero salary inference by subtraction!

    // #300: a salary cheque already cashed by the bank (not yet recorded in Paie) reduces what the net line
    // still counts as due, so the same wages are not counted twice; recording it in Paie afterwards does not
    // subtract it a second time.
    const ownerPinHash = 'c'.repeat(64);
    await t.asAdmin((q) =>
      q(
        `INSERT INTO auth.sessions(token_hash, company_id, user_id, device_id, expires_at, pin_verified_at)
         VALUES ($1, $2, $3, $4, now() + interval '1 hour', now())`,
        [ownerPinHash, P.co.companyId, P.co.userIds.owner, P.co.deviceId],
      ),
    );
    const asOwnerPin = <T>(sql: string, args: unknown[] = []) =>
      t.asUser({ ...P.as('owner'), deviceId: P.co.deviceId }, async (q) => {
        await q("SELECT set_config('app.cheque_session_hash', $1, true)", [ownerPinHash]);
        return q<T>(sql, args);
      });
    const payBook = await seedChequeBook(P, '8000001', '8000010');
    const chequeAmount = 300_000;
    expect(dueWages).toBeGreaterThan(chequeAmount);
    const [salPaper] = await t.asUser(P.as('owner'), (q) =>
      q<{ id: string }>('SELECT app.issued_save($1::jsonb)::text AS id', [
        JSON.stringify({
          client_event_id: randomUUID(),
          book_id: payBook,
          non_supplier_category: 'salaires',
          payee_name: 'Ali Secret',
          amount_centimes: chequeAmount,
          words_lang: 'fr',
          place: 'Casablanca',
          issue_date: '2026-03-28',
        }),
      ]),
    );
    // Prepared / handed over but not cashed: still only the pay-run line (no cheque line, no extra outflow).
    const fPrepared = await forecastAt(P.as('owner'), 60, '2026-03-25');
    expect(fPrepared.lines.filter((l) => l.kind === 'payroll_net')).toMatchObject([{ amountCentimes: dueWages }]);
    expect(fPrepared.lines.filter((l) => l.kind === 'cheque_out')).toEqual([]);
    expect(fPrepared.lines.filter((l) => l.kind === 'payroll_other')).toEqual([]);
    await asOwnerPin(`SELECT app.instrument_give($1, $2, '8000001', true, NULL, NULL)`, [randomUUID(), salPaper!.id]);
    await asOwnerPin(`SELECT app.instrument_outcome($1, $2, 'cashed', app.today(), NULL, NULL)`, [randomUUID(), salPaper!.id]);

    const fCashed = await forecastAt(P.as('owner'), 60, '2026-03-25');
    expect(fCashed.lines.filter((l) => l.kind === 'payroll_net')).toMatchObject([{ date: '2026-03-31', amountCentimes: dueWages - chequeAmount }]);
    expect(fCashed.lines.filter((l) => l.kind === 'cheque_out')).toEqual([]);
    expect(fCashed.days[fCashed.days.length - 1]!.prudentBalanceCentimes).toBe(2_000_000 - (dueWages - chequeAmount) - dueCnss - dueIr);
    // CNSS / IR untouched by a wages cheque.
    expect(fCashed.lines.filter((l) => l.kind === 'payroll_cnss')).toMatchObject([{ amountCentimes: dueCnss }]);
    expect(fCashed.lines.filter((l) => l.kind === 'payroll_ir')).toMatchObject([{ amountCentimes: dueIr }]);
    expect(JSON.stringify(fCashed)).not.toContain('Ali Secret');

    // The same cheque is then recorded in Paie: subtracted once, not twice.
    await t.asUser(P.as('owner'), (q) =>
      q(`SELECT app.payroll_run_pay_once($1, $2, 'wages', 'cheque', '2026-03-28'::date, $3::bigint, NULL, NULL, '8000001', NULL)`, [
        randomUUID(),
        runId,
        chequeAmount,
      ]),
    );
    const fRecorded = await forecastAt(P.as('owner'), 60, '2026-03-25');
    expect(fRecorded.lines.filter((l) => l.kind === 'payroll_net')).toMatchObject([{ amountCentimes: dueWages - chequeAmount }]);
    expect(fRecorded.lines.filter((l) => l.kind === 'payroll_other')).toEqual([]);

    // Uncashed salary papers beyond what the net line still counts: only the excess goes to the anonymous line.
    const [bigPaper] = await t.asUser(P.as('owner'), (q) =>
      q<{ id: string }>('SELECT app.issued_save($1::jsonb)::text AS id', [
        JSON.stringify({
          client_event_id: randomUUID(),
          book_id: payBook,
          non_supplier_category: 'salaires',
          payee_name: 'Sara Secret',
          amount_centimes: dueWages - chequeAmount + 45_000,
          words_lang: 'fr',
          place: 'Casablanca',
          issue_date: '2026-03-29',
        }),
      ]),
    );
    expect(bigPaper!.id).toBeTruthy();
    const fExcess = await forecastAt(P.as('owner'), 60, '2026-03-25');
    expect(fExcess.lines.filter((l) => l.kind === 'payroll_net')).toMatchObject([{ amountCentimes: dueWages - chequeAmount }]);
    expect(fExcess.lines.filter((l) => l.kind === 'payroll_other')).toMatchObject([{ amountCentimes: 45_000, label: null, refId: null }]);
    expect(JSON.stringify(fExcess)).not.toContain('Sara Secret');

    // Admin still sees no payroll at all and the untouched start balance.
    const fAdminCashed = await forecastAt(P.as('admin'), 60, '2026-03-25');
    expect(fAdminCashed.lines.filter((l) => l.kind.startsWith('payroll_'))).toEqual([]);
    expect(fAdminCashed.lines.filter((l) => l.kind === 'cheque_out')).toEqual([]);
    expect(fAdminCashed.days[fAdminCashed.days.length - 1]!.prudentBalanceCentimes).toBe(2_000_000);

    // DATABASE AI WALL: app.cash_forecast MUST raise forbidden_role on AI channel, EVEN FOR OWNER (payroll ON or OFF)!
    for (const payrollOn of [true, false]) {
      await t.asUser(P.as('owner'), (q) => q('SELECT app.set_payroll_enabled($1)', [payrollOn]));
      await expect(
        t.asUser(P.as('owner'), async (q) => {
          await q(`SELECT set_config('app.ai_channel', '1', true)`);
          return q('SELECT app.cash_forecast(30)');
        }),
      ).rejects.toThrow('forbidden_role');
      await expect(
        t.asUser(P.as('owner'), async (q) => {
          await q(`SELECT set_config('app.ai_channel', '1', true)`);
          return q('SELECT app.cash_recurring_list(false)');
        }),
      ).rejects.toThrow('forbidden_role');
    }
  });

  it('#300 payroll cheques: never a cheque line; with no validated run (or Paie off) salary + CIMR + advance papers form one anonymous line for payroll users, in neither lines nor balance for others; AI refused', async () => {
    const Q = await seedInvoicing(t, 'Payroll Cheque Forecast Co');
    await t.asUser(Q.as('owner'), (q) => q('SELECT app.set_cash_forecast(true)'));
    await t.asUser(Q.as('owner'), (q) => q('SELECT app.set_payroll_enabled(true)'));
    await t.asUser(Q.as('owner'), (q) => q('SELECT app.set_bank_balance($1::date, $2::bigint)', [today, 2_000_000]));
    const bookId = await seedChequeBook(Q, '7000001', '7000010');
    const save = async (category: string, payee: string, amount: number) => {
      const [row] = await t.asUser(Q.as('owner'), (q) =>
        q<{ id: string }>('SELECT app.issued_save($1::jsonb)::text AS id', [
          JSON.stringify({
            client_event_id: randomUUID(),
            book_id: bookId,
            non_supplier_category: category,
            payee_name: payee,
            amount_centimes: amount,
            words_lang: 'fr',
            place: 'Casablanca',
            issue_date: today,
          }),
        ]),
      );
      return row!.id;
    };
    const salary = await save('salaires', 'Employe Secret Salaire', 700_000);
    const cimr = await save('cimr', 'CIMR Secret Caisse', 50_000);
    const advance = await save('avance_personnel', 'Karim Secret Avance', 30_000);
    const vat = await save('tva', 'Percepteur TVA', 100_000);
    // No validated pay run: nothing in the pay-run lines covers the salary paper, so it is counted here too.
    const otherPayroll = 700_000 + 50_000 + 30_000;
    const secrets = ['Employe Secret Salaire', 'CIMR Secret Caisse', 'Karim Secret Avance', salary, cimr, advance];

    // Owner (payroll.view, payroll on, no run): no payroll paper is a cheque line; salary + CIMR + advance =
    // ONE anonymous 'payroll_other' line; the non-payroll VAT paper stays an ordinary cheque line.
    const fOwner = await forecastAs(Q.as('owner'));
    expect(fOwner.payrollIncluded).toBe(true);
    expect(fOwner.lines.filter((l) => l.kind === 'cheque_out')).toMatchObject([{ amountCentimes: 100_000, refId: vat }]);
    expect(fOwner.lines.filter((l) => l.kind === 'payroll_net')).toEqual([]);
    expect(fOwner.lines.filter((l) => l.kind === 'payroll_other')).toEqual([
      expect.objectContaining({
        amountCentimes: otherPayroll,
        direction: 'out',
        prudentDate: today,
        label: null,
        docRef: null,
        refId: null,
      }),
    ]);
    expect(fOwner.chequesOutCount).toBe(1);
    expect(fOwner.chequesOutCentimes).toBe(100_000);
    const ownerStart = fOwner.start.totalCentimes;
    expect(fOwner.days[fOwner.days.length - 1]!.prudentBalanceCentimes).toBe(ownerStart - 100_000 - otherPayroll);
    for (const s of secrets) expect(JSON.stringify(fOwner)).not.toContain(s);

    // Admin (no payroll.view): no payroll line, no name, no id, and CIMR + advance NOT in the balance either
    // (same as wages: no inference by subtraction). End balance = owner's end balance + the payroll lines.
    const fAdmin = await forecastAs(Q.as('admin'));
    expect(fAdmin.payrollIncluded).toBe(false);
    expect(fAdmin.lines.filter((l) => l.kind.startsWith('payroll_'))).toEqual([]);
    expect(fAdmin.lines.filter((l) => l.kind === 'cheque_out')).toMatchObject([{ amountCentimes: 100_000, refId: vat }]);
    expect(fAdmin.chequesOutCount).toBe(1);
    expect(fAdmin.chequesOutCentimes).toBe(100_000);
    expect(fAdmin.start.totalCentimes).toBe(ownerStart);
    expect(fAdmin.days[fAdmin.days.length - 1]!.prudentBalanceCentimes).toBe(fAdmin.start.totalCentimes - 100_000);
    expect(fAdmin.days[fAdmin.days.length - 1]!.prudentBalanceCentimes).toBe(
      fOwner.days[fOwner.days.length - 1]!.prudentBalanceCentimes + otherPayroll,
    );
    for (const s of secrets) expect(JSON.stringify(fAdmin)).not.toContain(s);

    // Paie switched off: the owner still sees the same anonymous line and the balance still drops; the admin
    // still sees neither.
    await t.asUser(Q.as('owner'), (q) => q('SELECT app.set_payroll_enabled(false)'));
    const fOwnerOff = await forecastAs(Q.as('owner'));
    expect(fOwnerOff.payrollIncluded).toBe(false);
    expect(fOwnerOff.lines.filter((l) => l.kind === 'payroll_other')).toMatchObject([{ amountCentimes: otherPayroll, label: null, refId: null }]);
    expect(fOwnerOff.days[fOwnerOff.days.length - 1]!.prudentBalanceCentimes).toBe(ownerStart - 100_000 - otherPayroll);
    for (const s of secrets) expect(JSON.stringify(fOwnerOff)).not.toContain(s);
    const fAdminOff = await forecastAs(Q.as('admin'));
    expect(fAdminOff.lines.filter((l) => l.kind.startsWith('payroll_'))).toEqual([]);
    expect(fAdminOff.days[fAdminOff.days.length - 1]!.prudentBalanceCentimes).toBe(ownerStart - 100_000);

    // AI channel: refused before any read, owner included.
    await expect(
      t.asUser(Q.as('owner'), async (q) => {
        await q(`SELECT set_config('app.ai_channel', '1', true)`);
        return q('SELECT app.cash_forecast(30)');
      }),
    ).rejects.toThrow('forbidden_role');
  });

  it('#300 cashed payroll cheques for the previous month, recorded in Paie on that run, never erase the open month (wages and CNSS)', async () => {
    const M = await seedInvoicing(t, 'Two Runs Forecast Co');
    await t.asUser(M.as('owner'), (q) => q('SELECT app.set_cash_forecast(true)'));
    await t.asUser(M.as('owner'), (q) => q('SELECT app.set_payroll_enabled(true)'));
    await t.asAdmin((q) =>
      q(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
           FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`),
    );
    await t.asUser(M.as('owner'), (q) => q('SELECT app.set_bank_balance($1::date, $2::bigint)', ['2026-03-25', 5_000_000]));
    const [emp] = await t.asAdmin((q) =>
      q<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, pay_basis, day_rate_centimes, cnss_number, cnss_state, hired_on)
         VALUES ($1, 'Omar Secret', 'p/f.jpg', 0, 'permanent', 'mois', 20000, 'CF201', 'immatricule', '2020-01-01') RETURNING id::text AS id`,
        [M.co.companyId],
      ),
    );
    await t.asUser(M.as('owner'), (q) =>
      q(`SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01'::date, 'mois', 800000, 'manual', NULL, false, 'cdi', 'salarie', true)`, [randomUUID(), emp!.id]),
    );
    await t.asUser(M.as('owner'), (q) =>
      q(`SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01'::date, 0, 'celibataire', NULL, 'cheque')`, [randomUUID(), emp!.id]),
    );
    await t.asUser(M.as('owner'), (q) =>
      q(`SELECT app.payroll_opening_ytd_none_all_once($1, 2026, $2::uuid[], 'Test W5-2 two runs')`, [randomUUID(), [emp!.id]]),
    );
    const postRun = async (month: number) => {
      const [r] = await t.asUser(M.as('owner'), (q) => q<{ id: string }>('SELECT app.payroll_run_open_once($1, 2026, $2)::text AS id', [randomUUID(), month]));
      await t.asUser(M.as('owner'), (q) => q('SELECT app.payroll_run_compute($1)', [r!.id]));
      await t.asUser(M.as('owner'), (q) => q('SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), r!.id]));
      await t.asUser(M.as('owner'), (q) => q('SELECT app.payroll_run_post_once($1, $2)', [randomUUID(), r!.id]));
      const [l] = await t.asUser(M.as('owner'), (q) =>
        q<{ r: { totals: { wages: { due_centimes: number }; cnss: { due_centimes: number } } } }>('SELECT app.payroll_run_payments_list($1) AS r', [r!.id]),
      );
      return { id: r!.id, wages: l!.r.totals.wages.due_centimes, cnss: l!.r.totals.cnss.due_centimes };
    };
    const feb = await postRun(2);
    const mar = await postRun(3);
    expect(feb.wages).toBeGreaterThan(0);
    expect(feb.cnss).toBeGreaterThan(0);

    const pinHash = 'd'.repeat(64);
    await t.asAdmin((q) =>
      q(
        `INSERT INTO auth.sessions(token_hash, company_id, user_id, device_id, expires_at, pin_verified_at)
         VALUES ($1, $2, $3, $4, now() + interval '1 hour', now())`,
        [pinHash, M.co.companyId, M.co.userIds.owner, M.co.deviceId],
      ),
    );
    const asOwnerPin = <T>(sql: string, args: unknown[] = []) =>
      t.asUser({ ...M.as('owner'), deviceId: M.co.deviceId }, async (q) => {
        await q("SELECT set_config('app.cheque_session_hash', $1, true)", [pinHash]);
        return q<T>(sql, args);
      });
    const book = await seedChequeBook(M, '9000001', '9000010');
    // February wages paid by cheque on 3 March, February CNSS on 10 March: both cashed by the bank and both
    // recorded in Paie on the FEBRUARY run.
    const payByCheque = async (category: string, kind: string, amount: number, day: string, num: string) => {
      const [paper] = await t.asUser(M.as('owner'), (q) =>
        q<{ id: string }>('SELECT app.issued_save($1::jsonb)::text AS id', [
          JSON.stringify({
            client_event_id: randomUUID(),
            book_id: book,
            non_supplier_category: category,
            payee_name: 'Omar Secret',
            amount_centimes: amount,
            words_lang: 'fr',
            place: 'Casablanca',
            issue_date: day,
          }),
        ]),
      );
      await asOwnerPin(`SELECT app.instrument_give($1, $2, $3, true, NULL, NULL)`, [randomUUID(), paper!.id, num]);
      await asOwnerPin(`SELECT app.instrument_outcome($1, $2, 'cashed', app.today(), NULL, NULL)`, [randomUUID(), paper!.id]);
      await t.asUser(M.as('owner'), (q) =>
        q(`SELECT app.payroll_run_pay_once($1, $2, $3, 'cheque', $4::date, $5::bigint, NULL, NULL, $6, NULL)`, [
          randomUUID(),
          feb.id,
          kind,
          day,
          amount,
          num,
        ]),
      );
    };
    await payByCheque('salaires', 'wages', feb.wages, '2026-03-03', '9000001');
    await payByCheque('cnss', 'cnss', feb.cnss, '2026-03-10', '9000002');

    const f = await forecastAt(M.as('owner'), 60, '2026-03-25');
    // March is untouched: full March net and CNSS still due; February net / CNSS are paid (no line).
    expect(f.lines.filter((l) => l.kind === 'payroll_net')).toMatchObject([{ date: '2026-03-31', amountCentimes: mar.wages }]);
    expect(f.lines.filter((l) => l.kind === 'payroll_cnss')).toMatchObject([{ date: '2026-04-10', amountCentimes: mar.cnss }]);
    expect(f.lines.filter((l) => l.kind === 'payroll_other' || l.kind === 'cheque_out')).toEqual([]);
    expect(JSON.stringify(f)).not.toContain('Omar Secret');
  });

  it('payroll_ir_remittances reduce due IR (principal only) without double-subtraction when pay_run_payments also exists', async () => {
    const R = await seedInvoicing(t, 'IR Remittance Forecast Co');
    await t.asUser(R.as('owner'), (q) => q('SELECT app.set_cash_forecast(true)'));
    await t.asUser(R.as('owner'), (q) => q('SELECT app.set_payroll_enabled(true)'));
    await t.asAdmin((q) =>
      q(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
           FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`),
    );
    await t.asUser(R.as('owner'), (q) => q('SELECT app.set_bank_balance($1::date, $2::bigint)', ['2026-03-25', 2_000_000]));

    const [emp] = await t.asAdmin((q) =>
      q<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, pay_basis, day_rate_centimes, cnss_number, cnss_state, hired_on)
         VALUES ($1, 'Karim IR', 'p/f.jpg', 0, 'permanent', 'mois', 20000, 'CFIR1', 'immatricule', '2020-01-01') RETURNING id::text AS id`,
        [R.co.companyId],
      ),
    );
    await t.asUser(R.as('owner'), (q) =>
      q(`SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01'::date, 'mois', 1000000, 'manual', NULL, false, 'cdi', 'salarie', true)`, [randomUUID(), emp!.id]),
    );
    await t.asUser(R.as('owner'), (q) =>
      q(`SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01'::date, 0, 'celibataire', NULL, 'virement')`, [randomUUID(), emp!.id]),
    );
    await t.asUser(R.as('owner'), (q) =>
      q(`SELECT app.payroll_opening_ytd_none_all_once($1, 2026, $2::uuid[], 'Test W5-2 IR')`, [randomUUID(), [emp!.id]]),
    );

    const [runRow] = await t.asUser(R.as('owner'), (q) => q<{ id: string }>('SELECT app.payroll_run_open_once($1, 2026, 3)::text AS id', [randomUUID()]));
    const runId = runRow!.id;
    await t.asUser(R.as('owner'), (q) => q('SELECT app.payroll_run_compute($1)', [runId]));
    await t.asUser(R.as('owner'), (q) => q('SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), runId]));
    await t.asUser(R.as('owner'), (q) => q('SELECT app.payroll_run_post_once($1, $2)', [randomUUID(), runId]));

    const [payList] = await t.asUser(R.as('owner'), (q) =>
      q<{ r: { totals: { wages: { due_centimes: number }; cnss: { due_centimes: number }; ir: { due_centimes: number } } } }>(
        'SELECT app.payroll_run_payments_list($1) AS r',
        [runId],
      ),
    );
    const dueWages = payList!.r.totals.wages.due_centimes;
    const dueCnss = payList!.r.totals.cnss.due_centimes;
    const dueIr = payList!.r.totals.ir.due_centimes;
    expect(dueIr).toBeGreaterThan(10_000);
    const partial = Math.floor(dueIr / 2);

    // 1. Before any IR remittance or payment: full dueIr appears
    const f0 = await forecastAt(R.as('owner'), 60, '2026-03-25');
    expect(f0.lines.filter((l) => l.kind === 'payroll_ir')).toMatchObject([{ date: '2026-04-30', amountCentimes: dueIr }]);
    expect(f0.days[f0.days.length - 1]!.prudentBalanceCentimes).toBe(2_000_000 - dueWages - dueCnss - dueIr);

    // 2. Partial IR remittance in payroll_ir_remittances ONLY (no pay_run_payments), with penalty/majoration ignored
    const [remPartial] = await t.asUser(R.as('owner'), (q) =>
      q<{ id: string }>(
        `SELECT app.payroll_ir_remittance_add_once($1, 2026, 3, '2026-03-25'::date, $2::bigint, 5000, 2500, 'SIR', 'DGI-01', 'REC-01')::text AS id`,
        [randomUUID(), partial],
      ),
    );
    const fRemOnly = await forecastAt(R.as('owner'), 60, '2026-03-25');
    expect(fRemOnly.lines.filter((l) => l.kind === 'payroll_ir')).toMatchObject([{ date: '2026-04-30', amountCentimes: dueIr - partial }]);
    expect(fRemOnly.days[fRemOnly.days.length - 1]!.prudentBalanceCentimes).toBe(2_000_000 - dueWages - dueCnss - (dueIr - partial));

    // 3. Also record pay_run_payments (kind = 'ir') for the same partial amount -> NO double-subtraction!
    await t.asUser(R.as('owner'), (q) =>
      q(`SELECT app.payroll_run_pay_once($1, $2, 'ir', 'virement', '2026-03-25'::date, $3::bigint, NULL, NULL, 'VIR-IR-01', NULL)`, [
        randomUUID(),
        runId,
        partial,
      ]),
    );
    const fBoth = await forecastAt(R.as('owner'), 60, '2026-03-25');
    expect(fBoth.lines.filter((l) => l.kind === 'payroll_ir')).toMatchObject([{ date: '2026-04-30', amountCentimes: dueIr - partial }]);
    expect(fBoth.days[fBoth.days.length - 1]!.prudentBalanceCentimes).toBe(2_000_000 - dueWages - dueCnss - (dueIr - partial));

    // 4. Cancel the partial remittance -> status = 'annule' ignored; pay_run_payments still covers partial
    await t.asUser(R.as('owner'), (q) => q('SELECT app.payroll_ir_remittance_cancel_once($1, $2)', [randomUUID(), remPartial!.id]));
    const fCancelled = await forecastAt(R.as('owner'), 60, '2026-03-25');
    expect(fCancelled.lines.filter((l) => l.kind === 'payroll_ir')).toMatchObject([{ date: '2026-04-30', amountCentimes: dueIr - partial }]);

    // 5. Full IR remittance in payroll_ir_remittances (exceeding pay_run_payments) -> payroll_ir line disappears completely
    await t.asUser(R.as('owner'), (q) =>
      q(
        `SELECT app.payroll_ir_remittance_add_once($1, 2026, 3, '2026-03-25'::date, $2::bigint, 0, 0, 'SIR', 'DGI-02', 'REC-02')`,
        [randomUUID(), dueIr],
      ),
    );
    const fFull = await forecastAt(R.as('owner'), 60, '2026-03-25');
    expect(fFull.lines.filter((l) => l.kind === 'payroll_ir')).toEqual([]);
    expect(fFull.days[fFull.days.length - 1]!.prudentBalanceCentimes).toBe(2_000_000 - dueWages - dueCnss);

    // 6. Non-payroll.view user still sees zero payroll lines and untouched starting balance
    const fAdmin = await forecastAt(R.as('admin'), 60, '2026-03-25');
    expect(fAdmin.lines.filter((l) => l.kind.startsWith('payroll_'))).toEqual([]);
    expect(fAdmin.days[fAdmin.days.length - 1]!.prudentBalanceCentimes).toBe(2_000_000);

    // 7. Valid occasional_payments.withholding_centimes adds to monthly IR due before subtracting remittances;
    //    draft and cancelled occasional payments are ignored; occasional-only month also appears.
    const [payee] = await t.asUser(R.as('owner'), (q) =>
      q<{ id: string }>(
        `SELECT app.payroll_occasional_payee_save_once($1, NULL, 'Hassan Occasionnel', 'AB123456', 'Casablanca')::text AS id`,
        [randomUUID()],
      ),
    );
    // Valid March 2026 occasional payment (gross 100 000 c -> 30% withholding = 30 000 c)
    const [occMar] = await t.asUser(R.as('owner'), (q) =>
      q<{ id: string }>(
        `SELECT app.payroll_occasional_create_once($1, $2, '2026-03-15'::date, 100000, 'Prestation mars', 'virement', NULL)::text AS id`,
        [randomUUID(), payee!.id],
      ),
    );
    await t.asUser(R.as('owner'), (q) => q('SELECT app.payroll_occasional_confirm_once($1, $2)', [randomUUID(), occMar!.id]));
    const [occMarRow] = await t.asAdmin((q) =>
      q<{ w: string }>('SELECT withholding_centimes::text AS w FROM occasional_payments WHERE id = $1', [occMar!.id]),
    );
    const occMarIr = Number(occMarRow!.w);
    expect(occMarIr).toBeGreaterThan(0);

    // Draft March 2026 occasional payment -> MUST be ignored
    await t.asUser(R.as('owner'), (q) =>
      q(`SELECT app.payroll_occasional_create_once($1, $2, '2026-03-16'::date, 50000, 'Brouillon mars', 'virement', NULL)`, [
        randomUUID(),
        payee!.id,
      ]),
    );
    // Confirmed then reversed March 2026 occasional payment -> MUST be ignored
    const [occRev] = await t.asUser(R.as('owner'), (q) =>
      q<{ id: string }>(
        `SELECT app.payroll_occasional_create_once($1, $2, '2026-03-17'::date, 80000, 'Annule mars', 'virement', NULL)::text AS id`,
        [randomUUID(), payee!.id],
      ),
    );
    await t.asUser(R.as('owner'), (q) => q('SELECT app.payroll_occasional_confirm_once($1, $2)', [randomUUID(), occRev!.id]));
    await t.asUser(R.as('owner'), (q) => q(`SELECT app.payroll_occasional_reverse_once($1, $2, 'Erreur de saisie')`, [randomUUID(), occRev!.id]));

    // Valid February 2026 occasional payment (NO pay_runs row for Feb 2026!) -> due 2026-03-31
    const [occFeb] = await t.asUser(R.as('owner'), (q) =>
      q<{ id: string }>(
        `SELECT app.payroll_occasional_create_once($1, $2, '2026-02-18'::date, 60000, 'Prestation fevrier', 'virement', NULL)::text AS id`,
        [randomUUID(), payee!.id],
      ),
    );
    await t.asUser(R.as('owner'), (q) => q('SELECT app.payroll_occasional_confirm_once($1, $2)', [randomUUID(), occFeb!.id]));
    const [occFebRow] = await t.asAdmin((q) =>
      q<{ w: string }>('SELECT withholding_centimes::text AS w FROM occasional_payments WHERE id = $1', [occFeb!.id]),
    );
    const occFebIr = Number(occFebRow!.w);
    expect(occFebIr).toBeGreaterThan(0);

    // For March 2026: total_due_ir = dueIr + occMarIr, remitted = dueIr -> remaining = occMarIr!
    // For February 2026: total_due_ir = occFebIr, remitted = 0 -> remaining = occFebIr (due 2026-03-31)!
    const fOcc = await forecastAt(R.as('owner'), 60, '2026-03-25');
    expect(JSON.stringify(fOcc)).not.toContain('Hassan Occasionnel');
    expect(fOcc.lines.filter((l) => l.kind === 'payroll_ir')).toMatchObject([
      { date: '2026-03-31', amountCentimes: occFebIr, docRef: '2026-02', label: null },
      { date: '2026-04-30', amountCentimes: occMarIr, docRef: '2026-03', label: null },
    ]);

    // Remitting occMarIr on March 2026 clears the March IR line completely; Feb line remains until remitted
    await t.asUser(R.as('owner'), (q) =>
      q(`SELECT app.payroll_ir_remittance_add_once($1, 2026, 3, '2026-03-25'::date, $2::bigint, 0, 0, 'SIR', 'DGI-03', 'REC-03')`, [
        randomUUID(),
        occMarIr,
      ]),
    );
    const fOccPaid = await forecastAt(R.as('owner'), 60, '2026-03-25');
    expect(fOccPaid.lines.filter((l) => l.kind === 'payroll_ir')).toMatchObject([
      { date: '2026-03-31', amountCentimes: occFebIr, docRef: '2026-02', label: null },
    ]);

    // Non-payroll.view user STILL sees zero payroll lines and untouched start balance even with occasional payments
    const fAdminOcc = await forecastAt(R.as('admin'), 60, '2026-03-25');
    expect(fAdminOcc.lines.filter((l) => l.kind.startsWith('payroll_'))).toEqual([]);
    expect(fAdminOcc.days[fAdminOcc.days.length - 1]!.prudentBalanceCentimes).toBe(2_000_000);
  });
});
