// Golden Chain 4 (public tenders) — cross-module end-to-end on the real API + test database.
// Marchés plan company (seedCompany: plan_tier 'marches'), ledger live, VAT payer, prices HT.
//
//   tender (AO) -> lines -> papers -> go -> Checker -> filed -> won
//   -> contract from the tender -> terms check -> commencement order -> avenant n° 1 (+1 000 000 HT)
//   -> décompte n° 1 (L1 400 m3, L2 50 m3): HT 8 000 000, VAT 1 600 000, TTC 9 600 000, retenue 10 % 960 000,
//      net 8 640 000 -> official invoice (Checker + fresh PIN) -> posted
//   -> payment clock (filed 2025-12-19 -> due 2026-03-20) -> partial payment 4 000 000 (2026-04-01)
//   -> rest of the net 4 640 000 (2026-04-19): paid on 04-19, 30 days late, moratory interest 25 304
//      (11 days at 350 bp + 19 days at 360 bp, hand-checked in db/test/payment-clocks.test.ts)
//   -> release of the retenue 2026-05-01 from the Paiements table (contracts.holdback_release)
//   -> released retenue paid 500 000 (2026-06-10) + 460 000 (2026-06-20)
//
// After every step: document state, the ledger entries the step posted (each balanced, CGNC accounts and
// amounts exact), the company trial balance 0, app.ledger_checks() clean, and the contract dossier figures
// (held, outstanding, payment due; migrations 1140 / 1141).
//
// SPEC GAP: late-payment (moratory) interest is display-only in Mosaid (app.public_payments, 0134:188; WIRING_AUDIT
//   P2-14). The figure is asserted; no ledger posting exists, so none is asserted (no interest invoice, no 7381).
// Setup outside the op surface (fixtures, as every release-*.test.ts): ledger switched live (ledgerOn), moratory
//   rates per quarter (admin_set_moratory_rate: admin-only reference data), public buyer flag on the customer.
// Fictitious data only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../../db/src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb } from '../../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../../src/db.js';
import type { Session, SessionResolver } from '../../src/executor.js';
import { buildServer } from '../../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from '../helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let c: InvoicingCo;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const ctx = contexts.get(token);
  return ctx ? { ...ctx, pinVerifiedAt: new Date() } : null;
};
function tok(role: Role): string {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
}

type Row = Record<string, unknown>;
type OpBody = { data?: unknown; code?: string };
async function callOp(name: string, token: string, payload: object = {}): Promise<{ status: number; body: OpBody }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as OpBody };
}
async function op<T = Row>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await callOp(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

// ---- ledger helpers (self-contained) ------------------------------------------------------------------
type EntryRow = { id: string; source_type: string; source_event: string; entry_date: string; dr: string; cr: string };
const seenEntries = new Set<string>();

async function allEntries(): Promise<EntryRow[]> {
  return t.asAdmin((q) =>
    q<EntryRow>(
      `SELECT e.id::text, e.source_type, e.source_event, e.entry_date::text,
              sum(l.debit_centimes)::text AS dr, sum(l.credit_centimes)::text AS cr
         FROM ledger_entries e JOIN ledger_lines l ON (l.company_id, l.entry_id) = (e.company_id, e.id)
        WHERE e.company_id = $1
        GROUP BY e.id ORDER BY e.seq`,
      [c.co.companyId],
    ),
  );
}

/** The entries posted since the last call: each balanced; returns them with their net per CGNC account. */
async function newEntries(): Promise<{ entries: EntryRow[]; net: Record<string, number> }> {
  const entries = (await allEntries()).filter((e) => !seenEntries.has(e.id));
  for (const e of entries) {
    seenEntries.add(e.id);
    expect(Number(e.dr), `entry ${e.source_type}/${e.source_event} balanced`).toBe(Number(e.cr));
    expect(Number(e.dr)).toBeGreaterThan(0);
  }
  const net: Record<string, number> = {};
  if (entries.length > 0) {
    const rows = await t.asAdmin((q) =>
      q<{ code: string; net: string }>(
        `SELECT a.code, sum(l.debit_centimes - l.credit_centimes)::text AS net
           FROM ledger_lines l JOIN ledger_accounts a ON (a.company_id, a.id) = (l.company_id, l.account_id)
          WHERE l.company_id = $1 AND l.entry_id = ANY ($2::uuid[])
          GROUP BY a.code ORDER BY a.code`,
        [c.co.companyId, entries.map((e) => e.id)],
      ),
    );
    for (const r of rows) if (Number(r.net) !== 0) net[r.code] = Number(r.net);
  }
  return { entries, net };
}

/** Cumulative company balance per account (debit - credit), zero accounts dropped. */
async function balances(): Promise<Record<string, number>> {
  const rows = await t.asAdmin((q) =>
    q<{ code: string; net: string }>(
      `SELECT a.code, sum(l.debit_centimes - l.credit_centimes)::text AS net
         FROM ledger_lines l JOIN ledger_accounts a ON (a.company_id, a.id) = (l.company_id, l.account_id)
        WHERE l.company_id = $1 GROUP BY a.code ORDER BY a.code`,
      [c.co.companyId],
    ),
  );
  const out: Record<string, number> = {};
  for (const r of rows) if (Number(r.net) !== 0) out[r.code] = Number(r.net);
  return out;
}

async function expectTrialBalanceZero(): Promise<void> {
  const tb = await t.asAdmin((q) =>
    q<{ dr: string; cr: string }>(
      `SELECT coalesce(sum(debit_centimes), 0)::text AS dr, coalesce(sum(credit_centimes), 0)::text AS cr FROM ledger_lines WHERE company_id = $1`,
      [c.co.companyId],
    ),
  );
  expect(Number(tb[0]!.dr)).toBe(Number(tb[0]!.cr));
  await expectLedgerClean(t, c.as('owner'));
}

/** The customer's sub-ledger on an account (3421 / 3423), debit - credit. */
async function customerOn(code: string): Promise<number> {
  const rows = await t.asAdmin((q) =>
    q<{ net: string }>(
      `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS net
         FROM ledger_lines l JOIN ledger_accounts a ON (a.company_id, a.id) = (l.company_id, l.account_id)
        WHERE l.company_id = $1 AND a.code = $2 AND l.customer_id = $3`,
      [c.co.companyId, code, c.p.customer],
    ),
  );
  return Number(rows[0]!.net);
}

// ---- domain reads -------------------------------------------------------------------------------------
type Dossier = {
  amount: { initialTtcCentimes: number; avenantsTtcCentimes: number; currentTtcCentimes: number };
  billing: { billedHtCentimes: number; billedTtcCentimes: number; paidCentimes: number; outstandingCentimes: number; invoiceCount: number };
  blocked: { retenueHeldCentimes: number };
  events: { kind: string; on: string; amountCentimes: number | null; decompteNumber?: number | null }[];
};
const dossier = () => op<Dossier>('contracts.dossier', tok('owner'), { contractId: K });
const paymentDue = (d: Dossier) => d.events.filter((e) => e.kind === 'payment_due').map((e) => [e.on, e.amountCentimes, e.decompteNumber]);

type PublicPayment = { decompteId: string; baseCentimes: number; dueOn: string; paidOn: string | null; daysLate: number; interestCentimes: number | null };
async function clockRow(): Promise<PublicPayment> {
  const p = await op<{ rows: PublicPayment[]; total: number }>('public_payments.list', tok('owner'), { contractId: K });
  expect(p.total).toBe(1);
  return p.rows[0]!;
}

type InvoiceView = { status: string; displayNumber: string | null; htCentimes: number; vatCentimes: number; ttcCentimes: number; openCentimes: number | null; paymentState: string | null };
const invoice = () => op<InvoiceView>('invoices.get', tok('finance'), { invoiceId: INV });

async function pay(amount: number, paidOn: string): Promise<string> {
  return (
    await op<{ id: string }>('payments.record', tok('finance'), {
      clientEventId: randomUUID(),
      customerId: c.p.customer,
      method: 'transfer',
      amountCentimes: amount,
      paidOn,
      allocations: [{ documentId: INV, amountCentimes: amount }],
    })
  ).id;
}

let T = '';
let K = '';
let D1 = '';
let INV = '';
let HB = '';

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  c = await seedInvoicing(t, 'Chain04 BTP Marchés', { live: true });
  await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat($1)', [false]));
  await t.asAdmin(async (q) => {
    await q(`UPDATE customers SET is_public_buyer = true, buyer_type = 'etat', name = 'Commune Fictive' WHERE id = $1`, [c.p.customer]);
    await q(`SELECT app.admin_set_moratory_rate('2026-Q1', 350, 'test value')`);
    await q(`SELECT app.admin_set_moratory_rate('2026-Q2', 360, 'test value')`);
  });
  await ledgerOn(t, c.co.companyId, '2026-01-01');
}, 240_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('Chain 4 — marchés publics: tender -> contract -> avenant -> décompte with retenue -> invoice -> payments -> interest -> release -> retenue paid', () => {
  it('step 0: the company is on the Marchés plan, ledger live, empty books', async () => {
    const plan = await t.asAdmin((q) => q<{ plan_tier: string }>('SELECT plan_tier FROM companies WHERE id = $1', [c.co.companyId]));
    expect(plan).toEqual([{ plan_tier: 'marches' }]);
    const live = await t.asAdmin((q) => q<{ live: boolean }>('SELECT live FROM ledger_settings WHERE company_id = $1', [c.co.companyId]));
    expect(live).toEqual([{ live: true }]);
    expect((await newEntries()).entries).toEqual([]);
    await expectTrialBalanceZero();
  });

  it('step 1: tender created, priced, papers ready, go, Checker, filed, won (no ledger entry)', async () => {
    const ventes = tok('ventes');
    const admin = tok('admin');
    T = (
      await op<{ id: string }>('tenders.create', ventes, {
        clientEventId: randomUUID(),
        reference: 'AO 04/2027-CHAIN',
        buyerName: 'Commune Fictive',
        buyerCustomerId: c.p.customer,
        object: 'Construction d’un mur de soutènement (fictif)',
        nature: 'travaux',
        procedure: 'aoo',
        estimateCentimes: 35_000_000,
        submissionDeadline: '2030-12-09T10:00',
      })
    ).id;
    await op('tender_lines.save', ventes, { tenderId: T, fields: { kind: 'section', designation: 'Lot unique — gros œuvre' } });
    await op('tender_lines.save', ventes, {
      tenderId: T,
      fields: { priceNo: '1', designation: 'Terrassement', unit: 'm3', quantity: 1000, unitPriceCentimes: 5_000, vatRateBp: 2000 },
    });
    await op('tender_lines.save', ventes, {
      tenderId: T,
      fields: { priceNo: '2', designation: 'Béton', unit: 'm3', quantity: 200, unitPriceCentimes: 120_000, vatRateBp: 2000 },
    });
    const priced = await op<{ totals: Row[] }>('tender_lines.list', ventes, { tenderId: T });
    expect(priced.totals.find((x) => x.isTotal)).toMatchObject({ htCentimes: 29_000_000, vatCentimes: 5_800_000, ttcCentimes: 34_800_000 });

    const reqs = await op<{ rows: Row[] }>('tender_requirements.list', ventes, { tenderId: T });
    for (const r of reqs.rows) {
      if (r.askedFrom !== 'tous') continue;
      const fields = r.docType === null ? { markedReady: true } : { notApplicable: true };
      await op('tender_requirements.save', ventes, { tenderId: T, requirementId: r.id, fields });
    }
    expect((await op<{ ring: string }>('tender_requirements.list', ventes, { tenderId: T })).ring).toBe('green');

    await op('tenders.decide_go', admin, { tenderId: T, go: true, note: 'Chaîne 4' });
    const { checkId } = await op<{ checkId: string }>('tenders.request_check', ventes, { tenderId: T });
    await op('checks.decide', tok('checker'), { checkId, approve: true, note: null });
    await op('tenders.mark_submitted', admin, { clientEventId: randomUUID(), tenderId: T, submittedAtLocal: null, note: null, receiptDocumentId: null });
    expect((await op<Row>('tenders.get', ventes, { tenderId: T })).stage).toBe('depose');
    await op('tenders.mark_won', ventes, { tenderId: T });
    expect(await op<Row>('tenders.get', ventes, { tenderId: T })).toMatchObject({ stage: 'gagne', winningAmountCentimes: 34_800_000, ourRank: 1 });

    expect((await newEntries()).entries).toEqual([]);
    await expectTrialBalanceZero();
  });

  it('step 2: contract from the won tender (lines copied, 34 800 000 TTC), terms checked, commencement order', async () => {
    const ventes = tok('ventes');
    K = (
      await op<{ id: string }>('contracts.create_from_tender', ventes, {
        clientEventId: randomUUID(),
        tenderId: T,
        number: 'M-CH4-001',
        approvalNotifiedOn: '2026-01-05',
        executionDays: 90,
      })
    ).id;
    const k = await op<Row>('contracts.get', ventes, { contractId: K });
    expect(k).toMatchObject({
      number: 'M-CH4-001',
      clientKind: 'public',
      status: 'notifie',
      amounts: { initialHtCentimes: 29_000_000, initialVatCentimes: 5_800_000, initialTtcCentimes: 34_800_000, currentTtcCentimes: 34_800_000, invoicedTtcCentimes: 0 },
      terms: { retenueBp: 1000, retenueCapBp: 700, retenueBasis: 'ttc', paymentDecree: true },
    });
    const lines = await op<Row[]>('contract_lines.list', ventes, { contractId: K });
    expect(lines.filter((l) => l.kind === 'prix').map((l) => [l.priceNo, l.htCentimes])).toEqual([
      ['1', 5_000_000],
      ['2', 24_000_000],
    ]);
    const { checkId } = await op<{ checkId: string }>('contracts.request_terms_check', ventes, { contractId: K });
    await op('checks.decide', tok('checker'), { checkId, approve: true });
    await op('service_orders.save', ventes, {
      clientEventId: randomUUID(),
      contractId: K,
      fields: { kind: 'commencement', notifiedOn: '2026-01-15', effectiveOn: '2026-01-15' },
    });
    expect(await op<Row>('contracts.get', ventes, { contractId: K })).toMatchObject({ status: 'en_cours', termsCheckState: 'approved' });

    expect((await newEntries()).entries).toEqual([]);
    await expectTrialBalanceZero();
    const d = await dossier();
    expect(d.amount).toMatchObject({ initialTtcCentimes: 34_800_000, avenantsTtcCentimes: 0, currentTtcCentimes: 34_800_000 });
    expect(d.billing).toMatchObject({ billedTtcCentimes: 0, paidCentimes: 0, outstandingCentimes: 0 });
    expect(d.blocked.retenueHeldCentimes).toBe(0);
  });

  it('step 3: avenant n° 1 (+1 000 000 HT, 20 %) approved -> current TTC 36 000 000; no ledger entry', async () => {
    const ventes = tok('ventes');
    const id = (
      await op<{ id: string }>('amendments.save', ventes, {
        clientEventId: randomUUID(),
        contractId: K,
        fields: { reason: 'Travaux supplémentaires (fictif)', amountChangeHtCentimes: 1_000_000, vatRateBp: 2000, daysChange: 10, status: 'projet' },
      })
    ).id;
    await op('amendments.save', ventes, { clientEventId: randomUUID(), amendmentId: id, contractId: K, fields: { status: 'signe' } });
    await op('amendments.approve', ventes, { amendmentId: id, approvedOn: '2026-02-01' });
    expect(await op<Row[]>('amendments.list', ventes, { contractId: K })).toEqual([
      expect.objectContaining({ id, number: 1, status: 'approuve', amountChangeHtCentimes: 1_000_000, amountChangeVatCentimes: 200_000, amountChangeTtcCentimes: 1_200_000 }),
    ]);
    expect(await op<Row>('contracts.get', ventes, { contractId: K })).toMatchObject({ amounts: { currentTtcCentimes: 36_000_000 } });
    const d = await dossier();
    expect(d.amount).toMatchObject({ initialTtcCentimes: 34_800_000, avenantsTtcCentimes: 1_200_000, currentTtcCentimes: 36_000_000 });
    expect((await newEntries()).entries).toEqual([]);
    await expectTrialBalanceZero();
  });

  it('step 4: décompte n° 1 (L1 400, L2 50): 8 000 000 HT / 1 600 000 VAT / 9 600 000 TTC, retenue 960 000, net 8 640 000, approved', async () => {
    const ventes = tok('ventes');
    const lines = await op<Row[]>('contract_lines.list', ventes, { contractId: K });
    const l1 = lines.find((l) => l.priceNo === '1')!.id as string;
    const l2 = lines.find((l) => l.priceNo === '2')!.id as string;
    D1 = (await op<{ id: string }>('decomptes.create', ventes, { clientEventId: randomUUID(), contractId: K, kind: 'provisoire', periodTo: '2026-02-28' })).id;
    await op('decomptes.save', ventes, {
      decompteId: D1,
      fields: { penaltyDaysOurs: 0 },
      lines: [
        { priceLineId: l1, qtyCumOurs: 400 },
        { priceLineId: l2, qtyCumOurs: 50 },
      ],
    });
    await op('decomptes.propose', ventes, { decompteId: D1 });
    const v = await op<Row & { ours: { cumulative: Row; period: Row } }>('decomptes.get', ventes, { decompteId: D1 });
    expect(v.ours.cumulative).toMatchObject({ ht: 8_000_000, vat: 1_600_000, ttc: 9_600_000, retenue: 960_000, penalty: 0, net: 8_640_000 });
    expect(v.retenueCapReached).toBe(false);
    await op('decomptes.record_approved', ventes, { decompteId: D1, approvedOn: '2026-03-10', buyerNetCumCentimes: 8_640_000 });
    const { checkId } = await op<{ checkId: string }>('decomptes.request_check', ventes, { decompteId: D1 });
    await op('checks.decide', tok('checker'), { checkId, approve: true });
    expect(await op<Row>('decomptes.get', ventes, { decompteId: D1 })).toMatchObject({ status: 'approuve', number: 1, buyerNetCumCentimes: 8_640_000 });
    expect((await newEntries()).entries).toEqual([]);
    await expectTrialBalanceZero();
  });

  it('step 5: official invoice of the décompte posted -> Dr 3421 9 600 000 / Cr 7124 8 000 000 / Cr 4455 1 600 000; Dr 3423 / Cr 3421 960 000', async () => {
    INV = (await op<{ invoiceId: string }>('decomptes.create_invoice', tok('owner'), { clientEventId: randomUUID(), decompteId: D1, invoiceDate: '2026-03-15' })).invoiceId;
    expect(await invoice()).toMatchObject({ status: 'draft', htCentimes: 8_000_000, vatCentimes: 1_600_000, ttcCentimes: 9_600_000 });
    expect((await newEntries()).entries).toEqual([]);
    const { checkId } = await op<{ checkId: string }>('invoices.request_check', tok('ventes'), { invoiceId: INV });
    await op('checks.decide', tok('checker'), { checkId, approve: true });
    await op('invoices.post', tok('ventes'), { invoiceId: INV });

    // invoices.get openCentimes is the gross claim (TTC - paid, held retenue included) = 3421 + 3423 for this
    // customer; contracts.dossier outstandingCentimes is the net due now (held retenue excluded). Both asserted.
    const inv = await invoice();
    expect(inv).toMatchObject({ status: 'posted', htCentimes: 8_000_000, vatCentimes: 1_600_000, ttcCentimes: 9_600_000, openCentimes: 9_600_000 });
    expect(inv.displayNumber).toEqual(expect.any(String));
    expect(await op<Row>('decomptes.get', tok('ventes'), { decompteId: D1 })).toMatchObject({ status: 'facture', invoiceId: INV });

    const hb = await op<{ rows: Row[]; openCentimes: number }>('holdbacks.list', tok('owner'), { contractId: K, state: 'open' });
    expect(hb.openCentimes).toBe(960_000);
    expect(hb.rows).toEqual([expect.objectContaining({ decompteNumber: 1, invoiceId: INV, kind: 'retenue_garantie', amountCentimes: 960_000, releasedOn: null })]);
    HB = hb.rows[0]!.id as string;

    const step = await newEntries();
    expect(step.entries.map((e) => [e.source_type, e.source_event, e.entry_date])).toEqual([['invoice', 'post', '2026-03-15']]);
    expect(step.net).toEqual({ '3421': 8_640_000, '3423': 960_000, '4455': -1_600_000, '7124': -8_000_000 });
    await expectTrialBalanceZero();
    expect(await customerOn('3421')).toBe(8_640_000);
    expect(await customerOn('3423')).toBe(960_000);

    const d = await dossier();
    expect(d.billing).toMatchObject({ billedHtCentimes: 8_000_000, billedTtcCentimes: 9_600_000, paidCentimes: 0, outstandingCentimes: 8_640_000, invoiceCount: 1 });
    expect(d.blocked.retenueHeldCentimes).toBe(960_000);
  });

  it('step 6: payment clock filed 2025-12-19 -> due 2026-03-20; partial payment 4 000 000 on 2026-04-01', async () => {
    await op('payment_clocks.save', tok('ventes'), { decompteId: D1, filedOn: '2025-12-19' });
    let row = await clockRow();
    expect(row).toMatchObject({ decompteId: D1, baseCentimes: 8_640_000, dueOn: '2026-03-20', paidOn: null });
    expect(paymentDue(await dossier())).toEqual([['2026-03-20', 8_640_000, 1]]);

    await pay(4_000_000, '2026-04-01');
    expect(await invoice()).toMatchObject({ status: 'posted', openCentimes: 5_600_000 });
    row = await clockRow();
    expect(row).toMatchObject({ baseCentimes: 8_640_000, dueOn: '2026-03-20', paidOn: null });

    const step = await newEntries();
    expect(step.entries.map((e) => [e.source_type, e.entry_date])).toEqual([['payment', '2026-04-01']]);
    expect(step.net).toEqual({ '3421': -4_000_000, '5141': 4_000_000 });
    await expectTrialBalanceZero();
    expect(await customerOn('3421')).toBe(4_640_000);

    const d = await dossier();
    expect(d.billing).toMatchObject({ billedTtcCentimes: 9_600_000, paidCentimes: 4_000_000, outstandingCentimes: 4_640_000 });
    expect(d.blocked.retenueHeldCentimes).toBe(960_000);
    expect(paymentDue(d)).toEqual([['2026-03-20', 4_640_000, 1]]);
  });

  it('step 7: rest of the net 4 640 000 on 2026-04-19 -> paid on 04-19, 30 days late, interest 25 304 (display only)', async () => {
    await pay(4_640_000, '2026-04-19');
    expect(await invoice()).toMatchObject({ openCentimes: 960_000 });
    expect(await clockRow()).toMatchObject({ baseCentimes: 8_640_000, dueOn: '2026-03-20', paidOn: '2026-04-19', daysLate: 30, interestCentimes: 25_304 });

    const step = await newEntries();
    expect(step.entries).toHaveLength(1);
    expect(step.net).toEqual({ '3421': -4_640_000, '5141': 4_640_000 });
    // SPEC GAP (P2-14): the moratory interest is never posted: no entry other than the payment, no 7381 anywhere.
    expect(Object.keys(await balances()).some((code) => code.startsWith('738'))).toBe(false);
    await expectTrialBalanceZero();
    expect(await customerOn('3421')).toBe(0);
    expect(await customerOn('3423')).toBe(960_000);

    const d = await dossier();
    expect(d.billing).toMatchObject({ paidCentimes: 8_640_000, outstandingCentimes: 0 });
    expect(d.blocked.retenueHeldCentimes).toBe(960_000);
    expect(paymentDue(d)).toEqual([]);
  });

  it('step 8: retenue released 2026-05-01 (contracts.holdback_release) -> only Dr 3421 / Cr 3423 960 000; revenue and VAT untouched', async () => {
    const before = await balances();
    // Paiements reads the full list, including released rows. Select the posted guarantee retention from that list.
    const listInput = { contractId: K, state: 'all', offset: 0, limit: 80 };
    const listed = await op<{ rows: Row[]; openCentimes: number }>('holdbacks.list', tok('owner'), listInput);
    expect(listed.openCentimes).toBe(960_000);
    expect(listed.rows).toEqual([expect.objectContaining({
      id: HB, kind: 'retenue_garantie', invoiceNumber: expect.any(String), amountCentimes: 960_000, releasedOn: null,
    })]);
    await op('contracts.holdback_release', tok('owner'), { clientEventId: randomUUID(), holdbackId: listed.rows[0]!.id, releasedOn: '2026-05-01' });
    const reloaded = await op<{ rows: Row[]; openCentimes: number }>('holdbacks.list', tok('owner'), listInput);
    expect(reloaded).toMatchObject({
      openCentimes: 0, rows: [expect.objectContaining({ id: HB, amountCentimes: 960_000, releasedOn: '2026-05-01' })],
    });
    const released = await op<{ rows: Row[]; openCentimes: number }>('holdbacks.list', tok('owner'), { contractId: K, state: 'released' });
    expect(released.rows).toEqual([expect.objectContaining({ id: HB, amountCentimes: 960_000, releasedOn: '2026-05-01' })]);
    expect((await op<{ openCentimes: number }>('holdbacks.list', tok('owner'), { contractId: K, state: 'open' })).openCentimes).toBe(0);

    const step = await newEntries();
    expect(step.entries.map((e) => [e.source_type, e.source_event, e.entry_date, Number(e.dr)])).toEqual([['invoice_holdback', 'release', '2026-05-01', 960_000]]);
    expect(step.net).toEqual({ '3421': 960_000, '3423': -960_000 });
    const after = await balances();
    expect(after['7124']).toBe(before['7124']);
    expect(after['4455']).toBe(before['4455']);
    expect(after['7124']).toBe(-8_000_000);
    expect(after['4455']).toBe(-1_600_000);
    await expectTrialBalanceZero();
    expect(await customerOn('3421')).toBe(960_000);
    expect(await customerOn('3423')).toBe(0);

    expect(await invoice()).toMatchObject({ status: 'posted', ttcCentimes: 9_600_000, vatCentimes: 1_600_000 });
    // 1141: the payment clock stays on the décompte net.
    expect(await clockRow()).toMatchObject({ paidOn: '2026-04-19', daysLate: 30, interestCentimes: 25_304 });

    const d = await dossier();
    expect(d.billing).toMatchObject({ billedTtcCentimes: 9_600_000, paidCentimes: 8_640_000, outstandingCentimes: 960_000 });
    expect(d.blocked.retenueHeldCentimes).toBe(0);
    expect(paymentDue(d)).toEqual([['2026-05-01', 960_000, 1]]);
  });

  it('step 9: released retenue paid 500 000 (06-10) + 460 000 (06-20) -> receivable exactly 0; clock and interest unchanged', async () => {
    await pay(500_000, '2026-06-10');
    expect(await invoice()).toMatchObject({ openCentimes: 460_000 });
    let step = await newEntries();
    expect(step.entries).toHaveLength(1);
    expect(step.net).toEqual({ '3421': -500_000, '5141': 500_000 });
    await expectTrialBalanceZero();
    expect(await clockRow()).toMatchObject({ paidOn: '2026-04-19', daysLate: 30, interestCentimes: 25_304 });
    let d = await dossier();
    expect(d.billing).toMatchObject({ paidCentimes: 9_140_000, outstandingCentimes: 460_000 });
    expect(paymentDue(d)).toEqual([['2026-05-01', 460_000, 1]]);

    await pay(460_000, '2026-06-20');
    step = await newEntries();
    expect(step.entries).toHaveLength(1);
    expect(step.net).toEqual({ '3421': -460_000, '5141': 460_000 });
    await expectTrialBalanceZero();

    expect(await clockRow()).toMatchObject({ baseCentimes: 8_640_000, dueOn: '2026-03-20', paidOn: '2026-04-19', daysLate: 30, interestCentimes: 25_304 });
    expect(await customerOn('3421')).toBe(0);
    expect(await customerOn('3423')).toBe(0);
    expect(await invoice()).toMatchObject({ status: 'posted', openCentimes: 0 });
    d = await dossier();
    expect(d.billing).toMatchObject({ billedTtcCentimes: 9_600_000, paidCentimes: 9_600_000, outstandingCentimes: 0 });
    expect(d.blocked.retenueHeldCentimes).toBe(0);
    expect(paymentDue(d)).toEqual([]);
  });

  it('step 10: end state — revenue 8 000 000 and VAT 1 600 000 booked once; receivable 0; every entry balanced', async () => {
    const b = await balances();
    expect(b['7124']).toBe(-8_000_000);
    expect(b['4455'] ?? 0).toBe(-1_600_000);
    expect(b['3421'] ?? 0).toBe(0);
    expect(b['3423'] ?? 0).toBe(0);
    expect(b['5141']).toBe(9_600_000);
    expect(b).toEqual({ '4455': -1_600_000, '5141': 9_600_000, '7124': -8_000_000 });
    // Every revenue / VAT-collected line in the books comes from the one invoice posting.
    const rev = await t.asAdmin((q) =>
      q<{ source_type: string; code: string; cr: string }>(
        `SELECT e.source_type, a.code, sum(l.credit_centimes - l.debit_centimes)::text AS cr
           FROM ledger_lines l JOIN ledger_entries e ON (e.company_id, e.id) = (l.company_id, l.entry_id)
           JOIN ledger_accounts a ON (a.company_id, a.id) = (l.company_id, l.account_id)
          WHERE l.company_id = $1 AND (a.code LIKE '7%' OR a.code LIKE '445%')
          GROUP BY e.source_type, a.code ORDER BY a.code, e.source_type`,
        [c.co.companyId],
      ),
    );
    expect(rev).toEqual([
      { source_type: 'invoice', code: '4455', cr: '1600000' },
      { source_type: 'invoice', code: '7124', cr: '8000000' },
    ]);
    for (const e of await allEntries()) expect(Number(e.dr)).toBe(Number(e.cr));
    await expectTrialBalanceZero();
    // VAT report: the décompte's VAT once, in March; nothing collected in May (release) or June (retenue paid).
    const sumCollected = (v: { lines: { side: string; vatCentimes: number }[] }) =>
      v.lines.filter((l) => l.side === 'collected').reduce((s, l) => s + l.vatCentimes, 0);
    const months = [3, 4, 5, 6];
    const collected: number[] = [];
    for (const month of months) collected.push(sumCollected(await op('vat.summary', tok('finance'), { year: 2026, month })));
    expect(collected.reduce((s, v) => s + v, 0)).toBe(1_600_000);
    expect(collected[2]).toBe(0);
  });
});
