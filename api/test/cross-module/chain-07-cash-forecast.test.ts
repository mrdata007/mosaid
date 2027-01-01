// Golden Chain 07: W5-2 Cash forecast end to end on the real Fastify API (/v1/op/...) and real test DB
// (spec docs/superpowers/specs/2026-12-03-w5-architecture.md §2.6):
//   1. Enable cash forecast + set bank & cash starting balance
//   2. Post customer invoice -> receive customer cheque (in_payment: counted ONCE via cheque)
//   3. Confirm supplier bill -> issue & hand over supplier cheque (counted ONCE via payment; prudent TODAY vs agreed due_date)
//   4. Add recurring fixed cost -> validate pay run (net wages, CNSS, IR as ONE total line each)
//   5. Forecast matches a hand-computed table to the EXACT centime (prudent & agreed)
//   6. Non-payroll user (admin) sees NO payroll lines AND running balance excludes payroll (zero inference by subtraction)
//   7. AI channel raises 403 forbidden_role even as owner; NO forecast op declared in AI tool catalogs; ZERO ledger postings
//   8. Record settlements (clear customer cheque, clear supplier cheque, pay payroll net/CNSS/IR, update bank balance)
//      -> lines disappear and start balance moves by the exact amounts!
// Fictitious data only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CashForecast } from '../../../contract/src/index.js';
import type { Role } from '../../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../../db/src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from '../../../db/test/fixtures/invoicing.js';
import { instrumentAccount } from '../../../db/test/fixtures/issued-instruments.js';
import type { DbPool } from '../../src/db.js';
import { runOp, type Session, type SessionResolver } from '../../src/executor.js';
import { MCP_INTERNAL_OPS, TOOL_OPS } from '../../src/mcp/tools.js';
import { REGISTRY } from '../../src/registry/index.js';
import { buildServer } from '../../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from '../helpers.js';

function addDays(iso: string, delta: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

function monthEnd(year: number, month: number): string {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

function nextMonthDay(year: number, month: number, day: number): string {
  const dt = new Date(Date.UTC(year, month, day));
  return dt.toISOString().slice(0, 10);
}

function nextMonthEnd(year: number, month: number): string {
  return new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10);
}

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let today: string;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const ctx = contexts.get(token);
  return ctx ? { ...ctx, pinVerifiedAt: new Date() } : null;
};

function tok(role: Role): string {
  const k = `${C.co.companyId}.${role}`;
  contexts.set(k, { userId: C.co.userIds[role], companyId: C.co.companyId, deviceId: C.co.deviceId, isShop: false });
  return k;
}

type OpBody = { data?: unknown; code?: string };
async function call(name: string, token: string, payload: object = {}): Promise<{ status: number; body: OpBody }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as OpBody };
}

async function op<T = Record<string, unknown>>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

async function admin<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params)) as Promise<T[]>;
}

// Shared scenario state across sequential chain steps
const START_BANK = 3_000_000; // 30 000 DH
const START_CASH = 500_000;   //  5 000 DH
const START_TOTAL = START_BANK + START_CASH; // 3 500 000 c
const CUST_INV_AMT = 1_200_000; // 12 000 DH
const SUP_BILL_AMT = 800_000;   //  8 000 DH
const RECURRING_AMT = 300_000;  //  3 000 DH

let custChequeId: string;
let custChequeDue: string;
let supChequePaymentId: string;
let supChequeAgreed: string;
let recurringId: string;
let recurringOccurOn: string;
let payRunId: string;
let wagesDue = 0;
let cnssDue = 0;
let irDue = 0;
let wagesDate: string;
let cnssDate: string;
let irDate: string;
let payYear: number;
let payMonth: number;

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Golden Chain 07 Workshop');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  today = (await admin<{ d: string }>('SELECT app.today()::text AS d'))[0]!.d;
  const [y, m] = today.split('-').map(Number) as [number, number];
  payYear = y;
  payMonth = m;
  await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from IN ('2026-01-01', '2027-01-01')`);
}, 180_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('chain 7: W5-2 cash forecast end-to-end (no double count, hand-computed centimes, AI wall, settlement)', () => {
  it('step 1: enable cash forecast switch, seed starting cash (500 000 c) and bank (3 000 000 c), zero ledger postings', async () => {
    const owner = tok('owner');
    // Default off
    expect((await op<{ cashForecast: boolean }>('me.company', owner)).cashForecast).toBe(false);
    expect((await call('cash_forecast.get', owner, { days: 60 })).status).toBe(403);

    // Owner enables switch (no PIN)
    expect(await op('company.set_cash_forecast', owner, { on: true })).toEqual({ on: true });
    expect((await op<{ cashForecast: boolean }>('me.company', owner)).cashForecast).toBe(true);

    // Set bank balance today and cash register balance
    await op('cash.bank_balance_set', owner, { clientEventId: randomUUID(), amountCentimes: START_BANK, asOf: today });
    const reg = await op<{ id: string }>('cash.create_register', owner, { clientEventId: randomUUID(), name: 'Caisse Chain 07' });
    await op('cash.move', owner, { clientEventId: randomUUID(), registerId: reg.id, kind: 'from_bank', amountCentimes: START_CASH, occurredOn: today });

    const f0 = await op<CashForecast>('cash_forecast.get', owner, { days: 60 });
    expect(f0.start).toEqual({
      cashCentimes: START_CASH,
      bankCentimes: START_BANK,
      totalCentimes: START_TOTAL,
      bankAsOf: today,
      stale: false,
    });
    expect(f0.lines).toEqual([]);
    expect(f0.answer).toBe('ok');
  });

  it('step 2: invoice posted -> customer cheque received; supplier bill -> cheque issued; recurring cost; pay run validated', async () => {
    const owner = tok('owner');
    const rh = tok('rh');

    // 2a. Customer invoice (1 200 000 c) + customer cheque received due in +10 days
    custChequeDue = addDays(today, 10);
    const [invRow] = await t.asUser(C.as('owner'), (q) =>
      q<{ id: string }>('SELECT app.create_invoice($1, $2::jsonb, $3::date, $4::date, NULL)::text AS id', [
        C.p.customer,
        JSON.stringify([serviceLine(CUST_INV_AMT, 'Travaux lot A', { vat_rate_bp: 2000 })]),
        today,
        addDays(today, 5),
      ]),
    );
    const invId = invRow!.id;
    await approveInvoiceText(t, C, invId);
    await postInvoice(t, C.as('owner'), invId);
    const payIn = await op<{ id: string }>('payments.record', owner, {
      clientEventId: randomUUID(),
      customerId: C.p.customer,
      method: 'cheque',
      amountCentimes: CUST_INV_AMT,
      paidOn: today,
      instrument: { instrumentNumber: 'CHQ-C7-IN-1', dueDate: custChequeDue },
      allocations: [{ documentId: invId, amountCentimes: CUST_INV_AMT }],
    });
    custChequeId = payIn.id;

    // 2b. Supplier bill (800 000 c) + issued cheque handed over (agreed date +15 days)
    supChequeAgreed = addDays(today, 15);
    const billHeader = {
      supplier_id: C.p.supplier,
      supplier_ref: 'C7-SUP-001',
      invoice_date: today,
      due_date: addDays(today, 20),
      total_centimes: SUP_BILL_AMT,
      vat_centimes: 0,
    };
    const billLines = [{ description: 'Bois brut', qty: 1, line_total_centimes: SUP_BILL_AMT, vat_centimes: 0, vat_rate_bp: 0 }];
    const [billProp] = await t.asUser(C.as('owner'), (q) =>
      q<{ id: string }>(
        `SELECT app.propose_supplier_invoice($1, 'test/c7-bill.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS id`,
        [randomUUID(), JSON.stringify(billHeader), JSON.stringify(billLines)],
      ),
    );
    await t.asUser(C.as('owner'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [billProp!.id]));

    const accountId = await instrumentAccount(t, C);
    const [bookRow] = await t.asUser(C.as('owner'), (q) =>
      q<{ id: string }>('SELECT app.instrument_book_create($1::jsonb)::text AS id', [
        JSON.stringify({
          client_event_id: randomUUID(),
          bank_account_id: accountId,
          kind: 'cheque',
          series: '',
          first_number: '7000001',
          last_number: '7000010',
          received_on: today,
        }),
      ]),
    );
    const bookId = bookRow!.id;
    const [paper] = await t.asUser(C.as('owner'), (q) =>
      q<{ id: string }>(
        `SELECT app.issued_save($1::jsonb)::text AS id`,
        [
          JSON.stringify({
            client_event_id: randomUUID(),
            book_id: bookId,
            supplier_id: C.p.supplier,
            amount_centimes: SUP_BILL_AMT,
            place: 'Rabat',
            issue_date: today,
            due_date: supChequeAgreed,
            allocations: [{ document_id: billProp!.id, amount_centimes: SUP_BILL_AMT }],
          }),
        ],
      ),
    );
    const sessHash = 'b'.repeat(64);
    await admin(
      `INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, shared, expires_at, pin_verified_at, step_up_renewed_at)
       VALUES ($1, $2, $3, $4, false, now() + interval '1 hour', now(), now())`,
      [sessHash, C.co.userIds.owner, C.co.companyId, C.co.deviceId],
    );
    await t.asUser({ ...C.as('owner'), deviceId: C.co.deviceId }, async (q) => {
      await q(`SELECT set_config('app.cheque_session_hash', $1, true)`, [sessHash]);
      await q(`SELECT app.instrument_give($1, $2, '7000001', true, 'Fournisseur C7', NULL)`, [randomUUID(), paper!.id]);
    });
    const [payOutRow] = await admin<{ payment_id: string }>('SELECT payment_id::text FROM issued_instruments WHERE id = $1', [paper!.id]);
    supChequePaymentId = payOutRow!.payment_id;

    // 2c. Recurring fixed cost (300 000 c) occurring in +7 days
    recurringOccurOn = addDays(today, 7);
    const recDay = Number(recurringOccurOn.slice(8, 10));
    const recRes = await op<{ id: string }>('cash_recurring.create', owner, {
      label: 'Loyer atelier C7',
      direction: 'out',
      amountCentimes: RECURRING_AMT,
      category: 'rent',
      frequency: 'monthly',
      dayOfMonth: recDay,
      startOn: recurringOccurOn,
      endOn: recurringOccurOn,
    });
    recurringId = recRes.id;

    // 2d. Payroll run for the current month (validated, unpaid -> wages end of month, CNSS 10th next month, IR end of next month)
    const empId = (
      await admin<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, pay_basis, day_rate_centimes, cnss_number, cnss_state, hired_on)
         VALUES ($1, 'Salarie Confidentiel C7', 'p/f.jpg', 0, 'permanent', 'mois', 25000, 'C70001', 'immatricule', '2020-01-01') RETURNING id::text AS id`,
        [C.co.companyId],
      )
    )[0]!.id;
    await op('payroll.pay_terms_set', owner, {
      clientEventId: randomUUID(),
      employeeId: empId,
      validFrom: '2026-01-01',
      payBasis: 'mois',
      amountCentimes: 900_000,
      timeSource: 'manual',
      seniorityStart: null,
      cimrMember: false,
      contractKind: 'cdi',
    });
    await op('payroll.pay_facts_set', owner, {
      clientEventId: randomUUID(),
      employeeId: empId,
      validFrom: '2026-01-01',
      dependents: 0,
      maritalStatus: 'celibataire',
      address: null,
      payMethod: 'cheque',
    });
    await op('payroll.opening_ytd_none_all', owner, {
      clientEventId: randomUUID(),
      year: payYear,
      employeeIds: [empId],
      note: 'Test chain-07',
    });
    const run = await op<{ id: string }>('payroll.run_open', rh, { clientEventId: randomUUID(), year: payYear, month: payMonth });
    payRunId = run.id;
    await op('payroll.run_compute', rh, { runId: payRunId });
    await op('payroll.run_check', owner, { clientEventId: randomUUID(), runId: payRunId });
    await op('payroll.run_post', owner, { clientEventId: randomUUID(), runId: payRunId });

    const payTotals = await op<{
      totals: {
        wages: { dueCentimes: number };
        cnss: { dueCentimes: number };
        ir: { dueCentimes: number };
      };
    }>('payroll.run_payments_list', owner, { runId: payRunId });
    wagesDue = payTotals.totals.wages.dueCentimes;
    cnssDue = payTotals.totals.cnss.dueCentimes;
    irDue = payTotals.totals.ir.dueCentimes;
    wagesDate = monthEnd(payYear, payMonth);
    cnssDate = nextMonthDay(payYear, payMonth, 10);
    irDate = nextMonthEnd(payYear, payMonth);
    expect(wagesDue).toBeGreaterThan(0);
    expect(cnssDue).toBeGreaterThan(0);
    expect(irDue).toBeGreaterThan(0);
  });

  it('step 3: forecast matches hand-computed centime table (prudent & agreed) + non-payroll user & AI wall checks', async () => {
    const owner = tok('owner');
    const adminTok = tok('admin');
    const ledgerCountBefore = Number((await admin<{ c: string }>('SELECT count(*)::text AS c FROM ledger_entries WHERE company_id = $1', [C.co.companyId]))[0]!.c);

    // 70-day horizon covers today, +7, +10, +15, month-end, next-month 10th, and next-month end
    const f = await op<CashForecast>('cash_forecast.get', owner, { days: 70 });

    // ZERO ledger postings created by forecast!
    const ledgerCountAfter = Number((await admin<{ c: string }>('SELECT count(*)::text AS c FROM ledger_entries WHERE company_id = $1', [C.co.companyId]))[0]!.c);
    expect(ledgerCountAfter).toBe(ledgerCountBefore);

    // Exactly 6 lines: cheque_in, cheque_out (given once!), recurring, payroll_net, payroll_cnss, payroll_ir
    expect(f.lines).toHaveLength(6);
    expect(f.lines.map((l) => l.kind).sort()).toEqual([
      'cheque_in',
      'cheque_out',
      'payroll_cnss',
      'payroll_ir',
      'payroll_net',
      'recurring',
    ]);
    // Zero employee names leak
    expect(JSON.stringify(f)).not.toContain('Salarie Confidentiel C7');

    // Hand-compute prudent & agreed running balances for EVERY day in the 70-day window!
    const prudentDelta = new Map<string, number>();
    const agreedDelta = new Map<string, number>();
    const addMap = (m: Map<string, number>, d: string, v: number) => m.set(d, (m.get(d) ?? 0) + v);

    // 1. cheque_in: +1 200 000 on custChequeDue (both scenarios)
    addMap(prudentDelta, custChequeDue, +CUST_INV_AMT);
    addMap(agreedDelta, custChequeDue, +CUST_INV_AMT);
    // 2. cheque_out: -800 000 TODAY in prudent, on supChequeAgreed in agreed
    addMap(prudentDelta, today, -SUP_BILL_AMT);
    addMap(agreedDelta, supChequeAgreed, -SUP_BILL_AMT);
    // 3. recurring: -300 000 on recurringOccurOn (both scenarios)
    addMap(prudentDelta, recurringOccurOn, -RECURRING_AMT);
    addMap(agreedDelta, recurringOccurOn, -RECURRING_AMT);
    // 4. payroll net, CNSS, IR (both scenarios, clamped to >= today)
    const clamp = (d: string) => (d < today ? today : d);
    addMap(prudentDelta, clamp(wagesDate), -wagesDue);
    addMap(agreedDelta, clamp(wagesDate), -wagesDue);
    addMap(prudentDelta, clamp(cnssDate), -cnssDue);
    addMap(agreedDelta, clamp(cnssDate), -cnssDue);
    addMap(prudentDelta, clamp(irDate), -irDue);
    addMap(agreedDelta, clamp(irDate), -irDue);

    let runP = START_TOTAL;
    let runA = START_TOTAL;
    let expectedLowP = { date: today, balanceCentimes: Number.POSITIVE_INFINITY };
    let expectedLowA = { date: today, balanceCentimes: Number.POSITIVE_INFINITY };

    for (const dayRow of f.days) {
      runP += prudentDelta.get(dayRow.date) ?? 0;
      runA += agreedDelta.get(dayRow.date) ?? 0;
      expect(dayRow.prudentBalanceCentimes, `prudent ${dayRow.date}`).toBe(runP);
      expect(dayRow.agreedBalanceCentimes, `agreed ${dayRow.date}`).toBe(runA);
      if (runP < expectedLowP.balanceCentimes) expectedLowP = { date: dayRow.date, balanceCentimes: runP };
      if (runA < expectedLowA.balanceCentimes) expectedLowA = { date: dayRow.date, balanceCentimes: runA };
    }
    expect(f.lowPoint.prudent).toEqual(expectedLowP);
    expect(f.lowPoint.agreed).toEqual(expectedLowA);

    // Non-payroll user (admin): payroll excluded from BOTH lines AND running balance (zero inference by subtraction!)
    const fAdmin = await op<CashForecast>('cash_forecast.get', adminTok, { days: 70 });
    expect(fAdmin.payrollIncluded).toBe(false);
    expect(fAdmin.payrollExcludedBanner).toBe(true);
    expect(fAdmin.lines.map((l) => l.kind).sort()).toEqual(['cheque_in', 'cheque_out', 'recurring']);
    const expectedAdminEnd = START_TOTAL + CUST_INV_AMT - SUP_BILL_AMT - RECURRING_AMT;
    expect(fAdmin.days[fAdmin.days.length - 1]!.prudentBalanceCentimes).toBe(expectedAdminEnd);
    expect(fAdmin.days[fAdmin.days.length - 1]!.agreedBalanceCentimes).toBe(expectedAdminEnd);

    // AI WALL: executor with aiChannel: true MUST reject with forbidden_role even as owner!
    await expect(
      runOp(
        { pool, sessions, now: () => new Date(), aiChannel: true },
        REGISTRY.get('cash_forecast.get')!,
        owner,
        { days: 30 },
      ),
    ).rejects.toThrow('forbidden_role');

    // No cash_forecast or cash_recurring op is ever declared to any AI model tool!
    const allAiOps = [...Object.values(TOOL_OPS).flat(), ...MCP_INTERNAL_OPS];
    expect(allAiOps.filter((name) => name.startsWith('cash_forecast.') || name.startsWith('cash_recurring.'))).toEqual([]);
  });

  it('step 4: record all settlements -> forecast lines disappear and start balance moves by exact amounts', async () => {
    const owner = tok('owner');

    // Clear customer cheque (+1 200 000 c) and supplier cheque (-800 000 c)
    await op('payments.set_status', owner, { clientEventId: randomUUID(), paymentId: custChequeId, status: 'cleared', statusOn: today });
    // Supplier cheque is linked to issued_instrument -> settle via app.instrument_outcome ('cashed')
    const [paperRow] = await admin<{ id: string }>('SELECT id::text FROM issued_instruments WHERE payment_id = $1', [supChequePaymentId]);
    await t.asUser({ ...C.as('owner'), deviceId: C.co.deviceId }, async (q) => {
      await q(`SELECT set_config('app.cheque_session_hash', $1, true)`, ['b'.repeat(64)]);
      await q(`SELECT app.instrument_outcome($1, $2, 'cashed', $3::date, NULL, NULL)`, [randomUUID(), paperRow!.id, today]);
    });

    // Pay payroll net, CNSS, and IR in full (virement)
    await op('payroll.run_pay', owner, {
      clientEventId: randomUUID(),
      runId: payRunId,
      kind: 'wages',
      method: 'virement',
      paidOn: today,
      amountCentimes: wagesDue,
      bankAccountId: null,
      cashRegisterId: null,
    });
    await op('payroll.run_pay', owner, {
      clientEventId: randomUUID(),
      runId: payRunId,
      kind: 'cnss',
      method: 'virement',
      paidOn: today,
      amountCentimes: cnssDue,
      bankAccountId: null,
      cashRegisterId: null,
    });
    await op('payroll.run_pay', owner, {
      clientEventId: randomUUID(),
      runId: payRunId,
      kind: 'ir',
      method: 'virement',
      paidOn: today,
      amountCentimes: irDue,
      bankAccountId: null,
      cashRegisterId: null,
    });

    // Archive the recurring item once paid
    await op('cash_recurring.archive', owner, { id: recurringId, active: false });

    // Update bank balance to reflect the exact settled movements:
    // + CUST_INV_AMT - SUP_BILL_AMT - wagesDue - cnssDue - irDue - RECURRING_AMT
    const newBank = START_BANK + CUST_INV_AMT - SUP_BILL_AMT - wagesDue - cnssDue - irDue - RECURRING_AMT;
    await op('cash.bank_balance_set', owner, { clientEventId: randomUUID(), amountCentimes: newBank, asOf: today });

    const fAfter = await op<CashForecast>('cash_forecast.get', owner, { days: 70 });
    expect(fAfter.lines).toEqual([]);
    expect(fAfter.start.bankCentimes).toBe(newBank);
    expect(fAfter.start.totalCentimes).toBe(newBank + START_CASH);
    expect(fAfter.lowPoint.prudent.balanceCentimes).toBe(newBank + START_CASH);
    expect(fAfter.lowPoint.agreed.balanceCentimes).toBe(newBank + START_CASH);
  });
});
