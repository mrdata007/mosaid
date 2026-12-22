// Golden Chain 01: order to cash + VAT, end to end on the real Fastify API (/v1/op/...) and the real test database
// (createTestDb + poolFor + buildServer, the release-*.test.ts pattern). One fictitious company, one product X
// tracked by lot, two stores, one customer that starts without an ICE.
//
//   1. goods receipt of 2 lots of X with different expiry dates into store A (PO -> receipt)
//   2. transfer part of the earliest lot to store B (lot and expiry kept)
//   3. quote -> order -> delivery note from store A (FEFO takes the earliest-expiry lot first)
//   4. OFFICIAL invoice while the customer has no ICE -> hard block, no number used
//   5. ICE added and approved -> invoice posted (FA-YYYY-0001)
//   6. LCN received -> deposit slip (REM-) -> bank statement imported and matched (cashing)
//   7. PARTIAL credit note (return to stock)
//   8. final: gapless numbers per type, aging = exact remainder, stock HT value, VAT return in BOTH regimes,
//      accountant export reconciles to 0.00 MAD and the ledger trial balance is 0.
//   9. restore from a dump, later issuance evidence and a checked counter, then post the next invoice.
//   10. keep quotes held through a publisher outage until the lead reconciles the issued documents.
//   11. 1570: a 30 % deposit invoice (4421), then the final invoice deducting it (revenue and VAT once, 4421 = 0).
//
// After every step: document status / number, stock per store and lot, and the ledger: every entry the step
// posted is balanced, the cumulative trial balance is 0, and the CGNC accounts moved are exactly the expected ones.
//
// SPEC GAPs (see the report):
// - "import 2 batches": the opening-stock Excel import refuses lot-tracked items (WIRING_AUDIT P2-20), so the lots
//   come in through the real purchase flow (PO -> goods receipt with lot number + expiry).
// - "cheque handover" is the SUPPLIER side (issued cheques). The customer side is: receive the LCN
//   (payments.record) -> deposit slip (bank_deposits.save / done) -> cashing by bank statement match.
// - The accountant export (/v1/export/accountant) has no journal / trial-balance sheet. "Balanced to 0.00" is
//   asserted two ways: (a) the workbook's own sheets reconcile (invoices - credit notes - payments - aged open = 0)
//   and (b) the ledger trial balance (ledger.trial_balance) nets to 0.
// - A company has ONE cost basis (HT or TTC): the stock is valued on the HT basis; the TTC figure is checked on the
//   purchase order (HT + recoverable VAT), not as a second stock valuation.
// Fictitious data only.
import { randomUUID } from 'node:crypto';
import { readSheet } from 'read-excel-file/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../../db/test/fixtures/invoicing.js';
import { countersTemplate, type Challenge } from '../../src/cli/issue-register-transport.js';
import type { DbPool } from '../../src/db.js';
import type { Session, SessionResolver } from '../../src/executor.js';
import { buildServer } from '../../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from '../helpers.js';
import { pdfTextLayer } from '../pdf-text.js';

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const master = { id: 'chain-01-bank', key: Buffer.alloc(32, 17) };

// ---- sessions & op helpers (self-contained, as the release tests) ----------------------------------------------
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
type OpBody = { data?: unknown; code?: string; detail?: unknown };
async function call(name: string, token: string, payload: object = {}): Promise<{ status: number; body: OpBody }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as OpBody };
}
async function op<T = Record<string, unknown>>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const ev = () => randomUUID();

// ---- database probes ----------------------------------------------------------------------------------------------
async function sql<T>(text: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(text, params)) as Promise<T[]>;
}

async function restoreTarget(dumpAt: string) {
  await t.db.exec(`
    CREATE SCHEMA numbering_recovery_hold;
    CREATE TABLE numbering_recovery_hold.context (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      dump_at timestamptz NOT NULL, project text NOT NULL, purpose text NOT NULL
    )`);
  await sql("INSERT INTO numbering_recovery_hold.context(dump_at,project,purpose) VALUES ($1,'chain-recovery','recovery')", [dumpAt]);
  const [row] = await sql<{ target: Challenge }>('SELECT app.numbering_register_target() AS target');
  return row!.target;
}
/** Quantity of the item per (store, lot), only non-zero rows, as 'store|lot' -> '0.000'. */
async function stockMap(itemId: string): Promise<Record<string, string>> {
  const rows = await sql<{ loc: string; batch: string | null; q: string }>(
    `SELECT location_id::text AS loc, batch_id::text AS batch, sum(qty_base)::text AS q
       FROM stock_levels WHERE company_id = $1 AND item_id = $2 GROUP BY 1, 2 HAVING sum(qty_base) <> 0`,
    [C.co.companyId, itemId],
  );
  const out: Record<string, string> = {};
  for (const r of rows) out[`${r.loc}|${r.batch}`] = r.q;
  return out;
}

type LedgerEntry = { id: string; seq: number; sourceType: string; sourceEvent: string; debit: number; credit: number };
let ledgerSeq = 0;
/**
 * Every ledger entry posted since the last call: each balanced (sum debit = sum credit), and the cumulative trial
 * balance of the company is 0. Returns the entries and the net movement per CGNC account code (debit - credit).
 */
async function ledgerStep(): Promise<{ entries: LedgerEntry[]; net: Record<string, number> }> {
  const entries = (
    await sql<{ id: string; seq: string; source_type: string; source_event: string; d: string; c: string }>(
      `SELECT e.id::text, e.seq::text, e.source_type, e.source_event,
              coalesce(sum(l.debit_centimes), 0)::text AS d, coalesce(sum(l.credit_centimes), 0)::text AS c
         FROM ledger_entries e LEFT JOIN ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
        WHERE e.company_id = $1 AND e.seq > $2 GROUP BY e.id ORDER BY e.seq`,
      [C.co.companyId, ledgerSeq],
    )
  ).map((r) => ({ id: r.id, seq: Number(r.seq), sourceType: r.source_type, sourceEvent: r.source_event, debit: Number(r.d), credit: Number(r.c) }));
  for (const e of entries) expect(e.debit, `entry ${e.sourceType}/${e.sourceEvent} balanced`).toBe(e.credit);
  const lines = await sql<{ code: string; net: string }>(
    `SELECT a.code, sum(l.debit_centimes - l.credit_centimes)::text AS net
       FROM ledger_lines l JOIN ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
       JOIN ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
      WHERE l.company_id = $1 AND e.seq > $2 GROUP BY a.code`,
    [C.co.companyId, ledgerSeq],
  );
  const net: Record<string, number> = {};
  for (const l of lines) if (Number(l.net) !== 0) net[l.code] = Number(l.net);
  const total = await sql<{ d: string; c: string }>(
    `SELECT coalesce(sum(debit_centimes), 0)::text AS d, coalesce(sum(credit_centimes), 0)::text AS c FROM ledger_lines WHERE company_id = $1`,
    [C.co.companyId],
  );
  expect(Number(total[0]!.d), 'cumulative trial balance is 0').toBe(Number(total[0]!.c));
  if (entries.length) ledgerSeq = entries[entries.length - 1]!.seq;
  return { entries, net };
}
/** Ledger skips with a reason (0300:468) for a source document, to explain a missing entry. */
async function ledgerSkips(): Promise<{ source_type: string; source_event: string; reason: string }[]> {
  return sql(`SELECT * FROM ledger_source_events WHERE company_id = $1 AND entry_id IS NULL ORDER BY at`, [C.co.companyId]);
}

// ---- shared state of the chain ------------------------------------------------------------------------------------
let today = '';
let year = 0;
let month = 0;
let storeA = '';
let storeB = '';
let itemX = '';
let lotLate = ''; // LOT-X-LATE, expiry 2031-06-30
let lotEarly = ''; // LOT-X-EARLY, expiry 2030-03-31
let customer = '';
let quoteId = '';
let orderId = '';
let dnId = '';
let invoiceId = '';
let invoiceLineId = '';
let lcnId = '';
let slipId = '';
let creditNoteId = '';
let bankAccountId = '';

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Chaine 01 Distribution (societe fictive)', { live: true });
  await t.asUser(C.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  const d = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  today = d;
  year = Number(d.slice(0, 4));
  month = Number(d.slice(5, 7));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({ filesMasterKey: master }), sessions: mirrorSessions(sessions) });
  await app.ready();
  await op('company.set_cost_basis', tok('owner'), { clientEventId: ev(), basis: 'ht' });
  // Ledger on from 1 January of this year, stock posted per movement so each step books its own entry.
  await op('ledger.activate', tok('owner'), { clientEventId: ev(), booksStart: `${year}-01-01`, recoversVat: true });
  await op('ledger.settings_save', tok('owner'), { fields: { stockPosting: 'per_move' } });
  storeA = C.cat.warehouse;
  ledgerSeq = 0;
  await ledgerStep();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('Chain 01 — order to cash + VAT', () => {
  it('step 1: PO -> goods receipt of 2 lots of X (different expiry) into store A', async () => {
    const owner = tok('owner');
    expect(await op('ledger.settings', tok('finance'))).toMatchObject({ vatRegime: 'encaissement', stockPosting: 'per_move' });
    itemX = (
      await op<{ id: string }>('items.save', owner, {
        name: 'Produit X (lot)',
        baseUnitId: C.cat.piece,
        tracksBatches: true,
        salePriceCentimes: 10_000,
        saleVatRateBp: 2000,
      })
    ).id;
    // 20 x 50,00 HT @ 20 % = 1 000,00 HT + 200,00 TVA = 1 200,00 TTC
    const { id: poId } = await op<{ id: string }>('purchase_orders.create', owner, {
      clientEventId: ev(),
      supplierId: C.p.supplier,
      lines: [{ itemId: itemX, unitId: C.cat.piece, qty: 20, unitPriceCentimes: 5_000, vatRateBp: 2000 }],
    });
    await op('purchase_orders.send', owner, { clientEventId: ev(), purchaseOrderId: poId });
    const po = await op<{ status: string; number: number | null; htCentimes: number; vatCentimes: number; totalCentimes: number }>(
      'purchase_orders.get',
      owner,
      { purchaseOrderId: poId },
    );
    expect(po).toMatchObject({ number: 1 });
    // TTC figure of the stock bought: HT 100 000 + recoverable VAT 20 000.
    expect({ ht: po.htCentimes, vat: po.vatCentimes, ttc: po.totalCentimes }).toEqual({ ht: 100_000, vat: 20_000, ttc: 120_000 });
    const poLineId = (await op<{ poLineId: string }[]>('purchase_orders.remaining', owner, { purchaseOrderId: poId }))[0]!.poLineId;
    const { id: rcId } = await op<{ id: string }>('receipts.draft', owner, {
      clientEventId: ev(),
      supplierId: C.p.supplier,
      purchaseOrderId: poId,
      lines: [
        { itemId: itemX, unitId: C.cat.piece, qty: 10, batchNumber: 'LOT-X-LATE', expiryDate: '2031-06-30', poLineId },
        { itemId: itemX, unitId: C.cat.piece, qty: 10, batchNumber: 'LOT-X-EARLY', expiryDate: '2030-03-31', poLineId },
      ],
    });
    const posted = await op<{ number: number }>('receipts.post', owner, { clientEventId: ev(), receiptId: rcId });
    expect(posted.number).toBe(1);
    expect(await op('receipts.get', owner, { receiptId: rcId })).toMatchObject({ status: 'posted' });

    const lots = await sql<{ id: string; batch_number: string; expiry_date: string }>(
      `SELECT id::text, batch_number, expiry_date::text FROM batches WHERE company_id = $1 AND item_id = $2 ORDER BY batch_number`,
      [C.co.companyId, itemX],
    );
    expect(lots.map((l) => [l.batch_number, l.expiry_date])).toEqual([
      ['LOT-X-EARLY', '2030-03-31'],
      ['LOT-X-LATE', '2031-06-30'],
    ]);
    lotEarly = lots[0]!.id;
    lotLate = lots[1]!.id;
    expect(await stockMap(itemX)).toEqual({ [`${storeA}|${lotEarly}`]: '10.000', [`${storeA}|${lotLate}`]: '10.000' });
    const value = await op<{ locationId: string; valueCentimes: number; unitCostCentimes: number; qtyBase: string }[]>('stock.by_location', owner, {
      itemIds: [itemX],
    });
    expect(value).toEqual([expect.objectContaining({ locationId: storeA, qtyBase: '20.000', valueCentimes: 100_000, unitCostCentimes: 5_000 })]);

    // Ledger (per-move stock posting, 0306): Dr 3111 stock de marchandises / Cr 6114 variation des stocks, at HT cost.
    const { net } = await ledgerStep();
    expect(net).toEqual({ '3111': 100_000, '6114': -100_000 });
    expect(await ledgerSkips()).toEqual([]);
  });

  it('step 2: transfer 4 units of the earliest lot from store A to store B (lot and expiry preserved)', async () => {
    const owner = tok('owner');
    storeB = (await op<{ id: string }>('locations.save', owner, { kind: 'warehouse', name: 'Magasin B (fictif)' })).id;
    const { transferId } = await op<{ transferId: string }>('stock.transfer', owner, {
      clientEventId: ev(),
      itemId: itemX,
      fromLocationId: storeA,
      toLocationId: storeB,
      batchId: lotEarly,
      qtyBase: 4,
    });
    expect(transferId).toBeTruthy();
    expect(await stockMap(itemX)).toEqual({
      [`${storeA}|${lotEarly}`]: '6.000',
      [`${storeA}|${lotLate}`]: '10.000',
      [`${storeB}|${lotEarly}`]: '4.000',
    });
    // The lot in store B is the same lot row: same number, same expiry.
    const lotsB = await op<{ batchId: string; batchNumber: string; expiryDate: string | null; qtyBase: string }[]>('batches.suggest', owner, {
      itemId: itemX,
      locationId: storeB,
      qtyBase: 4,
    });
    expect(lotsB).toEqual([{ batchId: lotEarly, batchNumber: 'LOT-X-EARLY', expiryDate: '2030-03-31', qtyBase: '4.000' }]);
    const value = await op<{ locationId: string; valueCentimes: number }[]>('stock.by_location', owner, { itemIds: [itemX] });
    expect(Object.fromEntries(value.map((v) => [v.locationId, v.valueCentimes]))).toEqual({ [storeA]: 80_000, [storeB]: 20_000 });
    // Transfers are skipped by design in the ledger (0306:59): no entry, trial balance still 0.
    const { entries } = await ledgerStep();
    expect(entries).toEqual([]);
  });

  it('step 3: quote -> order -> delivery note from store A; FEFO takes the earliest-expiry lot first', async () => {
    const owner = tok('owner');
    const ventes = tok('ventes');
    // A customer created through the real op, a company, WITHOUT an ICE. Its legal text is approved by the checker.
    customer = (
      await op<{ id: string }>('customers.create', owner, {
        name: 'Client Sans ICE (fictif)',
        legal: { legalName: 'Client Sans ICE SARL', address: '5 avenue Fictive', city: 'Rabat', isCompany: true, paymentTermsDays: 30 },
      })
    ).id;
    const { checkId: custCheck } = await op<{ checkId: string }>('customers.request_check', owner, { customerId: customer });
    await op('checks.decide', tok('checker'), { checkId: custCheck, approve: true });

    // 8 x 100,00 HT @ 20 % = 800,00 HT, 160,00 TVA, 960,00 TTC
    quoteId = (
      await op<{ id: string }>('quotes.create', ventes, {
        customerId: customer,
        lines: [{ itemId: itemX, qty: 8, unitPriceCentimes: 10_000, vatRateBp: 2000 }],
      })
    ).id;
    expect(await op('quotes.get', ventes, { quoteId })).toMatchObject({ status: 'draft', htCentimes: 80_000, vatCentimes: 16_000, ttcCentimes: 96_000 });
    const sent = await op<{ number: number }>('quotes.send', ventes, { quoteId });
    expect(sent.number).toBe(1);
    orderId = (await op<{ orderId: string }>('quotes.accept', ventes, { quoteId })).orderId;
    const order = await op<{ status: string; ttcCentimes: number; number?: number | null; lines: { orderLineId: string }[] }>('orders.get', ventes, { orderId });
    expect(order).toMatchObject({ status: 'open', ttcCentimes: 96_000 });
    expect(await op('quotes.get', ventes, { quoteId })).toMatchObject({ status: 'accepted' });

    dnId = (
      await op<{ id: string }>('deliveries.create', ventes, {
        clientEventId: ev(),
        customerId: customer,
        salesOrderId: orderId,
        locationId: storeA,
        lines: [{ itemId: itemX, qty: 8, salesOrderLineId: order.lines[0]!.orderLineId }],
      })
    ).id;
    const dn = await op<{ number: number }>('deliveries.post', ventes, { clientEventId: ev(), deliveryNoteId: dnId });
    expect(dn.number).toBe(1);
    expect(await op('deliveries.get', ventes, { deliveryNoteId: dnId })).toMatchObject({ status: 'posted' });
    // FEFO in store A: all 6 of LOT-X-EARLY (2030-03-31) first, then 2 of LOT-X-LATE. Store B untouched.
    expect(await stockMap(itemX)).toEqual({
      [`${storeA}|${lotLate}`]: '8.000',
      [`${storeB}|${lotEarly}`]: '4.000',
    });
    const value = await op<{ locationId: string; valueCentimes: number }[]>('stock.by_location', owner, { itemIds: [itemX] });
    expect(Object.fromEntries(value.map((v) => [v.locationId, v.valueCentimes]))).toEqual({ [storeA]: 40_000, [storeB]: 20_000 });
    // Ledger: goods out at CMUP 8 x 50,00 = 400,00: Dr 6114 / Cr 3111.
    const { net } = await ledgerStep();
    expect(net).toEqual({ '3111': -40_000, '6114': 40_000 });
  });

  it('step 4: OFFICIAL invoice with the customer ICE missing is hard-blocked (no number used, no ledger entry)', async () => {
    const ventes = tok('ventes');
    invoiceId = (await op<{ id: string }>('invoices.create_from_deliveries', ventes, { clientEventId: ev(), deliveryNoteIds: [dnId] })).id;
    const { checkId } = await op<{ checkId: string }>('invoices.request_check', ventes, { invoiceId });
    await op('checks.decide', tok('checker'), { checkId, approve: true });
    const inv0 = await op<{ lines: { lineId: string }[] }>('invoices.get', ventes, { invoiceId });
    invoiceLineId = inv0.lines[0]!.lineId;
    // What the screen shows before posting: the buyer ICE is the missing mention.
    const { missing } = await op<{ missing: string[] }>('invoices.missing_mentions', ventes, { invoiceId });
    expect(missing).toEqual(['buyer.ice']);
    const blocked = await call('invoices.post', ventes, { invoiceId });
    // Hard block: refused by the database inside the post (0773:255), not a warning.
    expect(blocked).toEqual({ status: 400, body: { code: 'missing_mentions' } });
    const inv = await op<{ status: string; displayNumber: string | null; ttcCentimes: number }>('invoices.get', ventes, { invoiceId });
    expect(inv).toMatchObject({ status: 'draft', displayNumber: null, ttcCentimes: 96_000 });
    expect(inv).toMatchObject({ deliveryNotes: [{ id: dnId, displayNumber: `BL-${year}-0001` }], ledgerEntries: null });
    expect(await op('invoices.get', tok('finance'), { invoiceId })).toMatchObject({ ledgerEntries: [] });
    // No invoice counter consumed.
    expect(await sql(`SELECT 1 FROM document_counters WHERE company_id = $1 AND doc_type = 'sales_invoice'`, [C.co.companyId])).toEqual([]);
    const { entries } = await ledgerStep();
    expect(entries).toEqual([]);
  });

  it('step 5: ICE added and approved -> the official invoice posts as FA-YYYY-0001', async () => {
    const owner = tok('owner');
    const ventes = tok('ventes');
    await op('customers.update', owner, { customerId: customer, fields: { ice: '001234567000089' } });
    const { checkId: custCheck } = await op<{ checkId: string }>('customers.request_check', owner, { customerId: customer });
    await op('checks.decide', tok('checker'), { checkId: custCheck, approve: true });
    expect((await op<{ missing: string[] }>('invoices.missing_mentions', ventes, { invoiceId })).missing).toEqual([]);
    const [dump] = await sql<{ at: string }>("SELECT date_trunc('second', clock_timestamp())::text AS at");
    const [published] = await sql<{ register: object }>('SELECT app.numbering_register_snapshot() AS register');
    await restoreTarget(dump!.at);
    expect(await op('me.company', owner)).toMatchObject({ recoveryNumberingHold: true });
    expect(await op('me.company', ventes)).not.toHaveProperty('recoveryNumberingHold');
    expect(await call('invoices.post', ventes, { invoiceId })).toEqual({ status: 409, body: { code: 'recovery_numbering_hold' } });
    expect(await sql("SELECT 1 FROM document_counters WHERE company_id = $1 AND doc_type = 'sales_invoice'", [C.co.companyId])).toEqual([]);
    expect((await ledgerStep()).entries).toEqual([]);
    await sql('SELECT app.numbering_register_resume($1::jsonb, NULL)', [JSON.stringify(published!.register)]);
    await op('invoices.post', ventes, { invoiceId });
    const inv = await op<{ status: string; displayNumber: string; htCentimes: number; vatCentimes: number; ttcCentimes: number; openCentimes: number }>(
      'invoices.get',
      tok('finance'),
      { invoiceId },
    );
    expect(inv).toMatchObject({ status: 'posted', displayNumber: `FA-${year}-0001`, htCentimes: 80_000, vatCentimes: 16_000, ttcCentimes: 96_000, openCentimes: 96_000 });
    // Ledger (CGNC): Dr 3421 clients 96 000 / Cr 7111 ventes 80 000 / Cr 4455 TVA facturée 16 000. Stock: no second
    // movement (the goods left with the delivery note).
    const { net, entries } = await ledgerStep();
    expect(net).toEqual({ '3421': 96_000, '7111': -80_000, '4455': -16_000 });
    expect(inv).toMatchObject({
      deliveryNotes: [{ id: dnId, displayNumber: `BL-${year}-0001` }],
      ledgerEntries: [{ id: entries[0]!.id, journal: 'VT', date: today, seq: entries[0]!.seq, number: null }],
    });
    expect(await op('invoices.get', ventes, { invoiceId })).toMatchObject({ ledgerEntries: null });
    expect(await op('ledger.entry_get', tok('finance'), { id: entries[0]!.id })).toMatchObject({ sourceId: invoiceId, sourceType: 'invoice' });
    expect(await stockMap(itemX)).toEqual({ [`${storeA}|${lotLate}`]: '8.000', [`${storeB}|${lotEarly}`]: '4.000' });
  });

  it('step 6: LCN received -> deposit slip -> bank statement imported and matched (cashing)', async () => {
    const finance = tok('finance');
    const owner = tok('owner');
    bankAccountId = (
      await op<{ id: string }>('bank_accounts.add', owner, { clientEventId: ev(), label: 'Compte fictif', bankName: 'Banque Fictive', rib: '000000000000000000031234' })
    ).id;
    // Partial payment: LCN 600,00 due today, allocated to the invoice.
    lcnId = (
      await op<{ id: string }>('payments.record', finance, {
        clientEventId: ev(),
        customerId: customer,
        method: 'lcn',
        amountCentimes: 60_000,
        paidOn: today,
        instrument: { instrumentNumber: 'LCN-FICT-0001', bankName: 'Banque Client Fictive', drawerName: 'Client Sans ICE SARL', dueDate: today },
        allocations: [{ documentId: invoiceId, amountCentimes: 60_000 }],
      })
    ).id;
    expect(await op('payments.get', finance, { paymentId: lcnId })).toMatchObject({ status: 'recorded' });
    expect(await op('invoices.get', finance, { invoiceId })).toMatchObject({ openCentimes: 36_000, paymentState: 'partial' });
    const recv = await ledgerStep();
    // Dr 3425 effets à recevoir 60 000 / Cr 3421 clients 60 000
    expect(recv.net).toEqual({ '3425': 60_000, '3421': -60_000 });

    slipId = (await op<{ id: string }>('bank_deposits.save', finance, { paymentIds: [lcnId], bankName: 'Banque Fictive' })).id;
    await op('bank_deposits.done', finance, { clientEventId: ev(), id: slipId, depositedOn: today });
    expect(await op('bank_deposits.get', finance, { id: slipId })).toMatchObject({ status: 'done', displayNumber: `REM-${year}-0001` });
    expect(await op('payments.get', finance, { paymentId: lcnId })).toMatchObject({ status: 'deposited' });
    // Deposit: Dr 51132 effets à l'encaissement / Cr 3425 effets à recevoir.
    const dep = await ledgerStep();
    expect(dep.net).toEqual({ '3425': -60_000, '51132': 60_000 });

    // Bank statement: CSV preview -> grid (opening 0, +600,00, closing 600,00).
    const csv = Buffer.from(`Date;Libellé;Montant;Solde\n${today.slice(8, 10)}/${today.slice(5, 7)}/${year};REMISE LCN-FICT-0001;+600,00;600,00\n`, 'utf8');
    const prev = await app.inject({
      method: 'POST',
      url: '/v1/bank/statements/preview',
      headers: { ...bearer(finance), 'content-type': 'application/octet-stream' },
      payload: csv,
    });
    expect(prev.statusCode).toBe(200);
    const preview = prev.json() as { fileSha256: string; rows: (string | null)[][] };
    expect(preview.rows).toEqual([[today, 'REMISE LCN-FICT-0001', '60000', '60000']]);
    const { id: statementId } = await op<{ id: string }>('bank_statements.grid', finance, {
      clientEventId: ev(),
      accountId: bankAccountId,
      start: `${today.slice(0, 7)}-01`,
      end: today,
      opening: '0',
      closing: '60000',
      fileSha256: preview.fileSha256,
      rows: preview.rows,
    });
    expect((await op<{ id: string; status: string }[]>('bank_statements.list', finance)).find((s) => s.id === statementId)).toMatchObject({ status: 'balanced' });
    const [line] = await op<{ id: string; amount: string }[]>('bank_statements.lines', finance, { statementId });
    const proposals = await op<{ kind: string; id: string; amount: string; action: string }[]>('bank_statements.proposals', finance, { lineId: line!.id });
    // Both the LCN and its deposit slip are proposed; the cashing is matched on the slip (REM-), as the bank line is.
    expect(proposals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'payment', id: lcnId, amount: '60000', action: 'clear' }),
        expect.objectContaining({ kind: 'deposit', id: slipId, amount: '60000', action: 'clear', reference: `REM-${year}-0001` }),
      ]),
    );
    const pick = proposals.find((p) => p.kind === 'deposit' && p.id === slipId);
    await op('bank_statements.confirm', finance, { clientEventId: ev(), lineId: line!.id, items: [{ kind: pick!.kind, id: pick!.id, amount: '60000', action: 'clear' }] });
    expect(await op('payments.get', finance, { paymentId: lcnId })).toMatchObject({ status: 'cleared' });
    expect(await op('invoices.get', finance, { invoiceId })).toMatchObject({ openCentimes: 36_000, paymentState: 'partial' });
    // Cashing: Dr 5141 banque / Cr 51132.
    const clr = await ledgerStep();
    expect(clr.net).toEqual({ '5141': 60_000, '51132': -60_000 });
    expect(await op('bank_statements.matches', finance, { lineId: line!.id })).toEqual([
      // The slip is matched through the payment(s) it carries.
      expect.objectContaining({ kind: 'payment', id: lcnId, action: 'clear', amount: '60000' }),
    ]);
  });

  it('step 7: PARTIAL credit note (2 of 8 units, back to stock)', async () => {
    const ventes = tok('ventes');
    const returnLots = await op<{ invoiceLineId: string; lots: { batchId: string; deliveredQtyBase: string | null }[] }[]>('credit_notes.return_lots', ventes, {
      invoiceId,
    });
    // The lots this invoice line delivered: 2 of LOT-X-LATE, 6 of LOT-X-EARLY.
    expect(returnLots).toEqual([
      {
        invoiceLineId,
        itemId: itemX,
        lots: expect.arrayContaining([
          expect.objectContaining({ batchId: lotLate, deliveredQtyBase: '2.000' }),
          expect.objectContaining({ batchId: lotEarly, deliveredQtyBase: '6.000' }),
        ]),
      },
    ]);
    creditNoteId = (
      await op<{ id: string }>('credit_notes.create', ventes, {
        clientEventId: ev(),
        invoiceId,
        lines: [{ invoiceLineId, qty: 2, returnTo: 'stock' }],
      })
    ).id;
    await op('credit_notes.post', ventes, { clientEventId: ev(), creditNoteId });
    const cn = await op<{ kind: string; status: string; displayNumber: string; htCentimes: number; vatCentimes: number; ttcCentimes: number }>('invoices.get', tok('finance'), {
      invoiceId: creditNoteId,
    });
    // Credit notes carry positive amounts with kind 'credit_note'.
    expect(cn).toMatchObject({ kind: 'credit_note', status: 'posted', htCentimes: 20_000, vatCentimes: 4_000, ttcCentimes: 24_000 });
    expect(cn.displayNumber).toMatch(new RegExp(`^AV-${year}-0001$`));
    // Open = 96 000 - 60 000 paid - 24 000 credited = 12 000
    expect(await op('invoices.get', tok('finance'), { invoiceId })).toMatchObject({ openCentimes: 12_000, paymentState: 'partial' });
    // The 2 units go back into store A, into the lot the line delivered last (LOT-X-LATE); store B untouched.
    expect(await stockMap(itemX)).toEqual({ [`${storeA}|${lotLate}`]: '10.000', [`${storeB}|${lotEarly}`]: '4.000' });
    const value = await op<{ locationId: string; valueCentimes: number }[]>('stock.by_location', tok('owner'), { itemIds: [itemX] });
    expect(Object.fromEntries(value.map((v) => [v.locationId, v.valueCentimes]))).toEqual({ [storeA]: 50_000, [storeB]: 20_000 });
    // Ledger: Dr 7111 20 000 + Dr 4455 4 000 / Cr 3421 24 000; stock back at CMUP: Dr 3111 10 000 / Cr 6114.
    const { net } = await ledgerStep();
    expect(net).toEqual({ '3111': 10_000, '3421': -24_000, '4455': 4_000, '6114': -10_000, '7111': 20_000 });
  });

  it('step 8a: gapless document numbers per type', async () => {
    const counters = await sql<{ doc_type: string; year: number; last_number: number }>(
      `SELECT doc_type, year, last_number FROM document_counters WHERE company_id = $1 ORDER BY doc_type`,
      [C.co.companyId],
    );
    expect(counters.map((c) => c.doc_type)).toEqual([
      'bank_deposit',
      'delivery_note',
      'payment_in',
      'purchase_order',
      'quote',
      'receipt',
      'sales_credit_note',
      'sales_invoice',
      'sales_order',
    ]);
    const numbers = async (table: string, extra = '') =>
      (await sql<{ n: number }>(`SELECT number AS n FROM ${table} WHERE company_id = $1 AND number IS NOT NULL ${extra} ORDER BY number`, [C.co.companyId])).map(
        (r) => Number(r.n),
      );
    expect(await numbers('purchase_orders')).toEqual([1]);
    expect(await numbers('receipts')).toEqual([1]);
    expect(await numbers('quotes')).toEqual([1]);
    expect(await numbers('delivery_notes')).toEqual([1]);
    expect(await numbers('invoices', `AND kind = 'invoice'`)).toEqual([1]);
    expect(await numbers('invoices', `AND kind = 'credit_note'`)).toEqual([1]);
    expect(await numbers('bank_deposits')).toEqual([1]);
    expect(await numbers('sales_orders')).toEqual([1]);
    expect(await numbers('payments')).toEqual([1]);
    // Every counter equals the highest number of its documents: no number was taken and lost (the blocked post).
    for (const c of counters) expect(c.last_number, c.doc_type).toBe(1);
  });

  it('step 8b: customer aging = exact remainder (12 000), statement closes on it', async () => {
    const finance = tok('finance');
    const aging = await op<{ partnerId: string; totalOpenCentimes: number; pendingInstrumentsCentimes: number; creditCentimes: number }[]>('receivables.aging', finance, {
      asOf: today,
    });
    expect(aging.find((r) => r.partnerId === customer)).toMatchObject({ totalOpenCentimes: 12_000, pendingInstrumentsCentimes: 0, creditCentimes: 0 });
    // Partner balance in the ledger: 3421 for this customer = 12 000.
    const bal = await sql<{ net: string }>(
      `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS net FROM ledger_lines l
         JOIN ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
        WHERE l.company_id = $1 AND l.customer_id = $2 AND a.code LIKE '3421%'`,
      [C.co.companyId, customer],
    );
    expect(Number(bal[0]!.net)).toBe(12_000);
  });

  it('step 8c: stock HT value exact (14 units x 50,00 = 700,00 HT) and ledger stock account agrees', async () => {
    const value = await op<{ locationId: string; valueCentimes: number; qtyBase: string }[]>('stock.by_location', tok('owner'), { itemIds: [itemX] });
    expect(value.reduce((s, v) => s + v.valueCentimes, 0)).toBe(70_000);
    expect(value.reduce((s, v) => s + Number(v.qtyBase), 0)).toBe(14);
    const st = await sql<{ net: string }>(
      `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS net FROM ledger_lines l
         JOIN ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id WHERE l.company_id = $1 AND a.code = '3111'`,
      [C.co.companyId],
    );
    expect(Number(st[0]!.net)).toBe(70_000);
  });

  it('step 8d: VAT declaration exact in encaissement (payment) and debit (invoice) modes', async () => {
    const finance = tok('finance');
    type VatReturnLine = { side: string; line: string; vatRateBp: number | null; baseCentimes: string; vatCentimes: string };
    const tot = (rows: VatReturnLine[], line: string) => Number(rows.find((r) => r.side === 'total' && r.line === line)?.vatCentimes ?? '0');
    const coll = (rows: VatReturnLine[]) =>
      rows.filter((r) => r.side === 'collected').reduce((a, r) => ({ base: a.base + Number(r.baseCentimes), vat: a.vat + Number(r.vatCentimes) }), { base: 0, vat: 0 });

    // vat.summary: lines = debit basis, settled = cash basis.
    const summary = await op<{ lines: { side: string; source: string; vatRateBp: number | null; baseHtCentimes: number; vatCentimes: number }[]; settled: { side: string; vatCentimes: number }[] }>(
      'vat.summary',
      finance,
      { year, month },
    );
    expect(summary.lines).toEqual([
      { side: 'collected', source: 'credit_note', vatRateBp: 2000, baseHtCentimes: -20_000, vatCentimes: -4_000 },
      { side: 'collected', source: 'invoice', vatRateBp: 2000, baseHtCentimes: 80_000, vatCentimes: 16_000 },
    ]);
    // Cash basis: 60 000 cashed on an invoice whose net is 72 000 TTC / 12 000 VAT -> 10 000 VAT.
    expect(summary.settled).toEqual([{ side: 'collected', vatCentimes: 10_000 }]);

    // ledger.vat_return, encaissement (the default regime).
    const enc = await op<VatReturnLine[]>('ledger.vat_return', finance, { year, period: month });
    expect(coll(enc)).toEqual({ base: 50_000, vat: 10_000 });
    expect(tot(enc, 'collected')).toBe(10_000);
    expect(tot(enc, 'deductible')).toBe(0);
    expect(tot(enc, 'due')).toBe(10_000);

    // Same data, debit regime.
    await op('ledger.settings_save', tok('owner'), { fields: { vatRegime: 'debit' } });
    expect(await op('ledger.settings', finance)).toMatchObject({ vatRegime: 'debit' });
    const deb = await op<VatReturnLine[]>('ledger.vat_return', finance, { year, period: month });
    expect(coll(deb)).toEqual({ base: 60_000, vat: 12_000 });
    expect(tot(deb, 'collected')).toBe(12_000);
    expect(tot(deb, 'due')).toBe(12_000);
    await op('ledger.settings_save', tok('owner'), { fields: { vatRegime: 'encaissement' } });

    // The VAT account in the ledger: 4455 = 16 000 - 4 000 = 12 000 credit.
    const v = await sql<{ net: string }>(
      `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS net FROM ledger_lines l
         JOIN ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id WHERE l.company_id = $1 AND a.code LIKE '4455%'`,
      [C.co.companyId],
    );
    expect(Number(v[0]!.net)).toBe(-12_000);
  });

  it('step 8e: accountant export reconciles to 0.00 MAD and the trial balance nets to 0', async () => {
    const finance = tok('finance');
    const from = `${year}-01-01`;
    const res = await app.inject({ method: 'POST', url: '/v1/export/accountant', headers: bearer(finance), payload: { from, to: today, lang: 'fr' } });
    expect(res.statusCode).toBe(200);
    const sheetSum = async (sheet: string, col: string, keep: (row: unknown[], head: string[]) => boolean = () => true) => {
      const rows = await readSheet(res.rawPayload, sheet);
      const head = rows[0]!.map(String);
      const i = head.indexOf(col);
      expect(i, `${sheet} has column ${col}`).toBeGreaterThanOrEqual(0);
      return Math.round(rows.slice(1).filter((r) => keep(r as unknown[], head) && typeof r[i] === 'number').reduce((s, r) => s + (r[i] as number) * 100, 0));
    };
    const invoicesTtc = await sheetSum('Factures clients', 'Total TTC');
    const creditsTtc = await sheetSum('Avoirs clients', 'Total TTC');
    const paid = await sheetSum('Paiements clients', 'Montant');
    const agedOpen = await sheetSum('Balance âgée clients', 'Total dû');
    expect(invoicesTtc).toBe(96_000);
    expect(creditsTtc).toBe(24_000);
    expect(paid).toBe(60_000);
    expect(agedOpen).toBe(12_000);
    // invoices - credit notes - payments - aged open receivable = 0,00 MAD
    expect(invoicesTtc - creditsTtc - paid - agedOpen).toBe(0);

    const trial = await op<{ accountCode: string; closingDebit: string; closingCredit: string }[]>('ledger.trial_balance', finance, { from, to: today });
    const d = trial.reduce((s, r) => s + Number(r.closingDebit), 0);
    const c = trial.reduce((s, r) => s + Number(r.closingCredit), 0);
    expect(d - c).toBe(0);
    const checks = await op<{ code: string; diffCentimes: string; blocking: boolean }[]>('ledger.checks', tok('owner'), { asOf: today });
    // Every ledger-vs-documents check is at 0 difference (receivables 12 000, stock:3111 70 000, VAT 12 000, ...).
    expect(checks.filter((k) => Number(k.diffCentimes) !== 0)).toEqual([]);
    expect(checks.find((k) => k.code === 'receivables')).toMatchObject({ actualCentimes: '12000', diffCentimes: '0' });
    expect(checks.find((k) => k.code === 'stock:3111')).toMatchObject({ actualCentimes: '70000', diffCentimes: '0' });
    await ledgerStep();
  });

  it('step 9: the next posted invoice follows the dump, off-site register and checked lead counter', async () => {
    const sales = tok('ventes');
    const { id } = await op<{ id: string }>('invoices.create', sales, {
      clientEventId: ev(), customerId: customer, invoiceDate: today,
      lines: [{ description: 'Prestation de test', qty: 1, unitPriceCentimes: 10_000, vatRateBp: 2000 }],
    });
    const { checkId } = await op<{ checkId: string }>('invoices.request_check', sales, { invoiceId: id });
    await op('checks.decide', tok('checker'), { checkId, approve: true });
    const [dump] = await sql<{ at: string }>("SELECT date_trunc('second', clock_timestamp())::text AS at");
    // Capture the source register after issuance, then return to the earlier dump's business rows.
    let register: object;
    await t.db.exec('BEGIN');
    try {
      const numbers = await t.db.query<{ n: number }>(
        "SELECT app.next_document_number($1,'sales_invoice',$2) AS n FROM generate_series(1,2)", [C.co.companyId, year]);
      expect(numbers.map(row => row.n)).toEqual([2, 3]);
      const [row] = await t.db.query<{ register: object }>('SELECT app.numbering_register_snapshot() AS register');
      register = row!.register;
    } finally {
      await t.db.exec('ROLLBACK');
    }
    const target = await restoreTarget(dump!.at);
    const counters = {
      version: 2, target, checkedIssuedDocuments: true, checkedPhysicalBooks: true,
      series: { documents: [{ company_id: C.co.companyId, doc_type: 'sales_invoice', year, number: 7 }],
        contracts: [], ledger: [], physical: [] },
    };
    expect(await call('invoices.post', sales, { invoiceId: id })).toEqual({ status: 409, body: { code: 'recovery_numbering_hold' } });
    await sql('SELECT app.numbering_register_resume($1::jsonb,$2::jsonb)', [JSON.stringify(register), JSON.stringify(counters)]);
    const audit = await sql(`SELECT dump_floor::int, restart_floor::int, gap::int, reason
      FROM numbering_register.recovery_audit
      WHERE target=($1::jsonb->>'target')::uuid AND company_id=$2 AND family='documents'
        AND scope->>'doc_type'='sales_invoice' AND (scope->>'year')::int=$3`, [JSON.stringify(target), C.co.companyId, year]);
    expect(audit).toEqual([{ dump_floor: 1, restart_floor: 7, gap: 6, reason: 'reprise après restauration' }]);
    expect(await op('invoices.post', sales, { invoiceId: id })).toMatchObject({ number: 8 });
    expect(await op('invoices.get', tok('finance'), { invoiceId: id })).toMatchObject({ status: 'posted', displayNumber: `FA-${year}-0008` });
    expect(await op('accounting.invoice_gaps', tok('owner'))).toEqual([{
      kind: 'invoice', year, beforeId: invoiceId, beforeRef: `FA-${year}-0001`,
      afterId: id, afterRef: `FA-${year}-0008`, first: 2, last: 7,
    }]);
    expect(await op('accounting.invoice_gaps', tok('owner'), { offset: 1 })).toEqual([]);
    expect((await call('accounting.invoice_gaps', sales)).status).toBe(403);
    expect((await ledgerStep()).net).toEqual({ '3421': 12_000, '7124': -10_000, '4455': -2_000 });
  });

  it('step 10: a source heartbeat three hours after publication keeps the next quote held until reconciliation', async () => {
    const sales = tok('ventes');
    const { id } = await op<{ id: string }>('quotes.create', sales, {
      customerId: customer, lines: [{ itemId: itemX, qty: 1, unitPriceCentimes: 10_000, vatRateBp: 2000 }],
    });
    const dumpAt = '2026-01-12T08:00:00.000Z';
    const publishedAt = '2026-01-12T08:05:00.000Z';
    const lastAliveAt = '2026-01-12T11:05:00.000Z';
    const [row] = await sql<{ snapshot: { series: Record<string, unknown> } }>(
      'SELECT app.numbering_register_snapshot() AS snapshot');
    const register = { ...row!.snapshot, observedAt: publishedAt };
    const target = await restoreTarget(dumpAt);
    const resume = (counters: object | null) => sql(
      'SELECT app.numbering_register_resume($1::jsonb,$2::jsonb,false,$3::timestamptz)',
      [JSON.stringify(register), counters && JSON.stringify(counters), lastAliveAt]);
    await expect(resume(null)).rejects.toThrow('numbering_register_checked_counters_required');
    expect(await call('quotes.send', sales, { quoteId: id })).toEqual({ status: 409, body: { code: 'recovery_numbering_hold' } });

    const checked = countersTemplate(target, register.series);
    const quote = checked.series.documents!.find(scope =>
      scope.company_id === C.co.companyId && scope.doc_type === 'quote' && scope.year === year);
    expect(quote?.number).toBe(1);
    // The lead verifies two more issued quotes during the publication outage.
    const documents = checked.series.documents!.map(scope => scope === quote ? { ...scope, number: 3 } : scope);
    await resume({ ...checked, checkedIssuedDocuments: true, checkedPhysicalBooks: true, series: { ...checked.series, documents } });
    expect(await op('quotes.send', sales, { quoteId: id })).toMatchObject({ number: 4 });
    const audit = await sql(`SELECT gap::int, reason,
      register_published_at = $3::timestamptz AS publish_time_matches,
      source_last_alive_at = $4::timestamptz AS last_alive_matches
      FROM numbering_register.recovery_audit WHERE target=$1 AND company_id=$2 AND family='documents'
        AND scope->>'doc_type'='quote' AND (scope->>'year')::int=$5`, [target.target, C.co.companyId, publishedAt, lastAliveAt, year]);
    expect(audit).toEqual([{ gap: 2, reason: 'reprise après restauration', publish_time_matches: true, last_alive_matches: true }]);
  });

  it('step 11: a 30 % deposit invoice (4421) then the final invoice deducts it: revenue once, 4421 back to 0, VAT once', async () => {
    const sales = tok('ventes');
    const finance = tok('finance');
    type VatReturnLine = { side: string; line: string; vatRateBp: number | null; baseCentimes: string; vatCentimes: string };
    const collected = async () => {
      const rows = await op<VatReturnLine[]>('ledger.vat_return', finance, { year, period: month });
      return rows.filter((r) => r.side === 'collected').reduce((a, r) => ({ base: a.base + Number(r.baseCentimes), vat: a.vat + Number(r.vatCentimes) }), { base: 0, vat: 0 });
    };
    const checked = async (invoiceId: string) => {
      const missing = await op<{ firstInvoice: boolean }>('invoices.missing_checks', sales, { invoiceId });
      if (missing.firstInvoice) {
        const { checkId } = await op<{ checkId: string }>('invoices.request_check', sales, { invoiceId });
        await op('checks.decide', tok('checker'), { checkId, approve: true });
      }
    };
    await op('ledger.settings_save', tok('owner'), { fields: { vatRegime: 'debit' } });
    const vatBefore = await collected();
    await op('ledger.settings_save', tok('owner'), { fields: { vatRegime: 'encaissement' } });
    const encBefore = await collected();
    await ledgerStep();

    // 1 000,00 HT service @ 20 % = 1 200,00 TTC
    const { id: q } = await op<{ id: string }>('quotes.create', sales, {
      customerId: customer, lines: [{ description: 'Installation (fictive)', qty: 1, unitPriceCentimes: 100_000, vatRateBp: 2000 }],
    });
    await op('quotes.send', sales, { quoteId: q });
    const order = (await op<{ orderId: string }>('quotes.accept', sales, { quoteId: q })).orderId;

    // Deposit 30 % = 360,00 TTC = 300,00 HT + 60,00 TVA, posted with the next invoice number (same series).
    const { invoiceId: dep } = await op<{ invoiceId: string }>('invoices.create_deposit', sales, {
      clientEventId: ev(), salesOrderId: order, mode: 'percent', percentBp: 3000, invoiceDate: null,
    });
    expect(await op('invoices.get', sales, { invoiceId: dep })).toMatchObject({ isDeposit: true, status: 'draft', htCentimes: 30_000, vatCentimes: 6_000, ttcCentimes: 36_000 });
    await checked(dep);
    expect(await op('invoices.post', sales, { invoiceId: dep })).toMatchObject({ number: 9 });
    const deposit = await op<{ displayNumber: string; invoiceDate: string }>('invoices.get', sales, { invoiceId: dep });
    expect(deposit.displayNumber).toBe(`FA-${year}-0009`);
    // Ledger: Dr 3421 customer 360,00 / Cr 4421 advances 300,00 / Cr 4455 VAT 60,00 (no revenue yet).
    expect((await ledgerStep()).net).toEqual({ '3421': 36_000, '4421': -30_000, '4455': -6_000 });
    const o1 = await op<{ depositsAvailableCentimes: number; invoices: { id: string; isDeposit: boolean }[]; lines: { orderLineId: string }[] }>('orders.get', sales, { orderId: order });
    expect(o1.depositsAvailableCentimes).toBe(36_000);
    expect(o1.invoices).toEqual([expect.objectContaining({ id: dep, isDeposit: true })]);

    // Final invoice of the whole order: 1 200,00 TTC minus the 360,00 deposit = 840,00 to pay.
    const { id: fin } = await op<{ id: string }>('invoices.create', sales, {
      clientEventId: ev(), customerId: customer, salesOrderId: order,
      lines: [{ description: 'Installation (fictive)', qty: 1, unitPriceCentimes: 100_000, vatRateBp: 2000, salesOrderLineId: o1.lines[0]!.orderLineId }],
    });
    const draft = await op<{ ttcCentimes: number; deductions: { invoiceId: string; ttcCentimes: number }[] }>('invoices.get', sales, { invoiceId: fin });
    expect(draft).toMatchObject({ ttcCentimes: 84_000, deductions: [{ invoiceId: dep, ttcCentimes: -36_000 }] });
    await checked(fin);
    expect(await op('invoices.post', sales, { invoiceId: fin })).toMatchObject({ number: 10 });
    // Ledger: Dr 3421 840,00 + Dr 4421 300,00 / Cr 7124 1 000,00 (the full HT, once) / Cr 4455 140,00.
    expect((await ledgerStep()).net).toEqual({ '3421': 84_000, '4421': 30_000, '7124': -100_000, '4455': -14_000 });
    const [adv] = await sql<{ net: string }>(
      `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS net FROM ledger_lines l
         JOIN ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id WHERE l.company_id = $1 AND a.code LIKE '4421%'`,
      [C.co.companyId],
    );
    expect(Number(adv!.net)).toBe(0);
    expect((await op<{ depositsAvailableCentimes: number }>('orders.get', sales, { orderId: order })).depositsAvailableCentimes).toBe(0);

    // VAT: debit regime collects the order VAT once (60,00 + 140,00); nothing paid yet -> encaissement unchanged.
    expect(await collected()).toEqual(encBefore);
    await op('ledger.settings_save', tok('owner'), { fields: { vatRegime: 'debit' } });
    const vatAfter = await collected();
    await op('ledger.settings_save', tok('owner'), { fields: { vatRegime: 'encaissement' } });
    expect({ base: vatAfter.base - vatBefore.base, vat: vatAfter.vat - vatBefore.vat }).toEqual({ base: 100_000, vat: 20_000 });

    // Every ledger-vs-documents check stays at 0 difference (sales HT, VAT, receivables).
    const checks = await op<{ code: string; diffCentimes: string }[]>('ledger.checks', tok('owner'), { asOf: today });
    expect(checks.filter((k) => Number(k.diffCentimes) !== 0)).toEqual([]);

    // The PDFs say it; the e-invoice is refused for both (lead decision 2).
    const text = async (id: string) => {
      const r = await app.inject({ method: 'POST', url: `/v1/documents/invoice/${id}/pdf`, headers: bearer(sales) });
      expect(r.statusCode, r.body).toBe(200);
      const f = await app.inject({ method: 'GET', url: `/v1/files/${(r.json() as { fileId: string }).fileId}`, headers: bearer(sales) });
      return pdfTextLayer(f.rawPayload);
    };
    expect(await text(dep)).toContain(`Facture d'acompte FA-${year}-0009`);
    const finText = await text(fin);
    expect(finText).toContain(`Acompte FA-${year}-0009 du ${deposit.invoiceDate.split('-').reverse().join('/')}`);
    expect(finText).toContain('Net à payer');
    expect(finText).toContain('840,00 DH');
    for (const id of [dep, fin]) {
      const r = await app.inject({ method: 'GET', url: `/v1/invoices/${id}/ubl`, headers: bearer(sales) });
      expect(r.statusCode).toBe(422);
      expect(r.json()).toEqual({ code: 'einvoice_deposit_unsupported' });
    }
  });
});
