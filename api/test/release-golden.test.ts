// Release bar R3: 21 hand-computed golden money & VAT reference cases (docs/launch/golden-cases.md).
// Every case runs end-to-end through the real Fastify HTTP API (/v1/op/...) against PostgreSQL 16
// (createTestDb + poolFor + buildServer) and asserts every line, header total, per-rate VAT breakdown,
// allocation, open balance, customer statement, and VAT report cell to the exact centime.
// Synthetic companies, partners, references, and amounts only.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const ctx = contexts.get(token);
  return ctx ? { ...ctx, pinVerifiedAt: new Date() } : null;
};

function tok(c: InvoicingCo, role: Role): string {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
}

type OpBody = { data?: unknown; code?: string };

async function callOp(name: string, token: string, payload: object = {}): Promise<{ status: number; body: OpBody }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as OpBody };
}

async function op<T = Record<string, unknown>>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await callOp(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

async function freshCompany(
  name: string,
  opts: { includeVat?: boolean; costBasis?: 'ht' | 'ttc'; oldRates?: boolean; publicBuyer?: boolean } = {},
): Promise<InvoicingCo> {
  const c = await seedInvoicing(t, name, { live: true, oldRates: opts.oldRates ?? false });
  await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat($1)', [opts.includeVat ?? false]));
  if (opts.costBasis) {
    await op('company.set_cost_basis', tok(c, 'owner'), { clientEventId: randomUUID(), basis: opts.costBasis });
  }
  await t.asAdmin((q) => q(`UPDATE suppliers SET tax_id = '12345678' WHERE id = $1`, [c.p.supplier]));
  if (opts.publicBuyer) {
    await t.asAdmin((q) => q(`UPDATE customers SET is_public_buyer = true, buyer_type = 'etat' WHERE id = $1`, [c.p.customer]));
  }
  return c;
}

async function registerDocFile(c: InvoicingCo): Promise<string> {
  const id = randomUUID();
  await t.asUser(c.as('owner'), (q) =>
    q(`SELECT app.register_file($1, 'document', 'application/pdf', 1000, $2)`, [id, createHash('sha256').update(id).digest('hex')]),
  );
  return id;
}

type InvoiceDetail = {
  id: string;
  kind: string;
  status: string;
  displayNumber: string | null;
  openingRef: string | null;
  pricesIncludeVat: boolean;
  htCentimes: number;
  vatCentimes: number;
  ttcCentimes: number;
  openCentimes: number | null;
  paymentState: string | null;
  vatBreakdown?: { vatRateBp: number; htCentimes: number; vatCentimes: number }[];
  lines: {
    lineId: string;
    position: number;
    vatRateBp: number;
    unitPriceCentimes: number;
    listPriceCentimes?: number | null;
    discountBp?: number | null;
    htCentimes: number;
    vatCentimes: number;
    ttcCentimes: number;
  }[];
};

async function createAndPostInvoice(
  c: InvoicingCo,
  lines: object[],
  opts: {
    invoiceDate?: string | null;
    dueDate?: string | null;
    salesOrderId?: string | null;
    deliverLocationId?: string | null;
    zeroRateRef?: string;
    fiscalOperation?: 'GOODS' | 'EQUIPMENT_WORKS' | 'LISTED_SERVICE';
  } = {},
): Promise<InvoiceDetail> {
  const ventes = tok(c, 'ventes');
  const { id } = await op<{ id: string }>('invoices.create', ventes, {
    clientEventId: randomUUID(),
    customerId: c.p.customer,
    lines,
    invoiceDate: opts.invoiceDate ?? null,
    dueDate: opts.dueDate ?? null,
    salesOrderId: opts.salesOrderId ?? null,
  });
  const draft = await op<InvoiceDetail>('invoices.get', ventes, { invoiceId: id });
  const zeroLines = draft.lines.filter((l) => l.vatRateBp === 0);
  if (zeroLines.length > 0) {
    await op('invoices.update', ventes, {
      invoiceId: id,
      vatExemptions: zeroLines.map((l) => ({
        lineId: l.lineId,
        article: '92',
        reference: opts.zeroRateRef ?? 'EXP-TEST-ART92',
      })),
    });
  }
  if (opts.fiscalOperation) {
    await op('fiscal.set_sale_operation', ventes, { id, operation: opts.fiscalOperation });
  }
  const { checkId } = await op<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
  await op('checks.decide', tok(c, 'checker'), { checkId, approve: true });
  await op('invoices.post', ventes, { invoiceId: id, deliverLocationId: opts.deliverLocationId ?? null });
  return op<InvoiceDetail>('invoices.get', tok(c, 'finance'), { invoiceId: id });
}

type VatSummaryResp = {
  lines: { side: string; source: string; vatRateBp: number | null; baseHtCentimes: number; vatCentimes: number }[];
  settled: { side: string; vatCentimes: number }[];
  openingSettled: { side: string; count: number; totalCentimes: number }[];
};

type VatReturnLine = {
  side: string;
  line: string;
  vatRateBp: number | null;
  baseCentimes: string;
  vatCentimes: string;
  flag: string | null;
};

type AgingRow = {
  partnerId: string;
  totalOpenCentimes: number;
  notDueCentimes: number;
  d1To30Centimes: number;
  d31To60Centimes: number;
  d61To90Centimes: number;
  d90PlusCentimes: number;
  pendingInstrumentsCentimes: number;
  unallocatedCentimes: number;
  creditCentimes: number;
};

type StatementResp = {
  openingCentimes: number;
  closingCentimes: number;
  lines: { date: string; kind: string; documentId: string; number: string | null; debitCentimes: number; creditCentimes: number; balanceCentimes: number }[];
};

const vatReturnTotal = (rows: VatReturnLine[], line: string) => Number(rows.find((r) => r.side === 'total' && r.line === line)?.vatCentimes ?? '0');
const vatReturnLine = (rows: VatReturnLine[], side: string, line: string, rateBp?: number) =>
  rows
    .filter((r) => r.side === side && r.line === line && (rateBp === undefined || r.vatRateBp === rateBp))
    .reduce((sum, r) => sum + Number(r.vatCentimes), 0);
const vatReturnBase = (rows: VatReturnLine[], side: string, line: string, rateBp?: number) =>
  rows
    .filter((r) => r.side === side && r.line === line && (rateBp === undefined || r.vatRateBp === rateBp))
    .reduce((sum, r) => sum + Number(r.baseCentimes), 0);

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 240_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('Release Bar R3 — 21 Golden Money & VAT Reference Cases', () => {
  it('G01: legacy-rate arithmetic (7% / 14%) on a five-rate invoice with a 2026 retirement check', async () => {
    const c = await freshCompany('Golden G01 Multi-Rate', { includeVat: false, costBasis: 'ht', oldRates: true });
    const inv = await createAndPostInvoice(
      c,
      [
        { description: 'Travaux 20%', qty: 3, unitPriceCentimes: 12_345, vatRateBp: 2000 },
        { description: 'Transport 14%', qty: 2, unitPriceCentimes: 8_575, vatRateBp: 1400 },
        { description: 'Fourniture 10%', qty: 5, unitPriceCentimes: 3_333, vatRateBp: 1000 },
        { description: 'Produit 7%', qty: 4, unitPriceCentimes: 2_125, vatRateBp: 700 },
        { description: 'Export 0%', qty: 1, unitPriceCentimes: 50_000, vatRateBp: 0 },
      ],
      { invoiceDate: '2025-12-15', dueDate: '2026-01-14', zeroRateRef: 'EXP-2025-G01' },
    );

    expect(inv.lines.map((l) => [l.vatRateBp, l.htCentimes, l.vatCentimes, l.ttcCentimes])).toEqual([
      [2000, 37_035, 7_407, 44_442],
      [1400, 17_150, 2_401, 19_551],
      [1000, 16_665, 1_667, 18_332],
      [700, 8_500, 595, 9_095],
      [0, 50_000, 0, 50_000],
    ]);
    expect([inv.htCentimes, inv.vatCentimes, inv.ttcCentimes]).toEqual([129_350, 12_070, 141_420]);
    expect(inv.vatBreakdown).toEqual([
      { vatRateBp: 0, htCentimes: 50_000, vatCentimes: 0 },
      { vatRateBp: 700, htCentimes: 8_500, vatCentimes: 595 },
      { vatRateBp: 1000, htCentimes: 16_665, vatCentimes: 1_667 },
      { vatRateBp: 1400, htCentimes: 17_150, vatCentimes: 2_401 },
      { vatRateBp: 2000, htCentimes: 37_035, vatCentimes: 7_407 },
    ]);

    // 2026 VAT retirement guard: 14% and 7% refused on dates >= 2026-01-01.
    for (const rate of [1400, 700]) {
      const refused = await callOp('invoices.create', tok(c, 'ventes'), {
        clientEventId: randomUUID(),
        customerId: c.p.customer,
        invoiceDate: '2026-02-01',
        lines: [{ description: 'Retired rate', qty: 1, unitPriceCentimes: 1000, vatRateBp: rate }],
      });
      expect(refused.body.code).toBe('vat_rate_retired');
    }
  });

  it('G02: half-away-from-zero rounding boundaries (.xx5 exact ties, per-rate tie-break, odd bp discounts)', async () => {
    const c = await freshCompany('Golden G02 Rounding', { includeVat: false, costBasis: 'ht' });

    // Part A: exact .5 ties on qty x price and on 10% VAT, plus per-rate tie-break on 20%.
    const invA = await createAndPostInvoice(
      c,
      [
        { description: 'Tie 1.5 x 333', qty: 1.5, unitPriceCentimes: 333, vatRateBp: 1000 },
        { description: 'Tie 2.5 x 111', qty: 2.5, unitPriceCentimes: 111, vatRateBp: 1000 },
        { description: 'Pad 227 -> base 1005', qty: 1, unitPriceCentimes: 227, vatRateBp: 1000 },
        { description: 'Rate20 A', qty: 1, unitPriceCentimes: 1002, vatRateBp: 2000 },
        { description: 'Rate20 B', qty: 1, unitPriceCentimes: 1002, vatRateBp: 2000 },
        { description: 'Rate20 C', qty: 1, unitPriceCentimes: 1002, vatRateBp: 2000 },
      ],
      { invoiceDate: '2026-02-10' },
    );
    expect(invA.lines.map((l) => [l.htCentimes, l.vatCentimes, l.ttcCentimes])).toEqual([
      [500, 50, 550],
      [278, 28, 306],
      [227, 23, 250],
      [1002, 201, 1203],
      [1002, 200, 1202],
      [1002, 200, 1202],
    ]);
    expect([invA.htCentimes, invA.vatCentimes, invA.ttcCentimes]).toEqual([4011, 702, 4713]);
    expect(invA.vatBreakdown).toEqual([
      { vatRateBp: 1000, htCentimes: 1005, vatCentimes: 101 },
      { vatRateBp: 2000, htCentimes: 3006, vatCentimes: 601 },
    ]);

    // Part B: odd basis-point discounts (333 bp = 3.33% and 125 bp = 1.25% exact .5 tie) through Quote -> Order -> Invoice.
    const owner = tok(c, 'owner');
    const { id: qId } = await op<{ id: string }>('quotes.create', owner, {
      customerId: c.p.customer,
      lines: [
        { description: 'Odd 3.33%', qty: 3, listPriceCentimes: 1000, discountBp: 333, unitPriceCentimes: 967, vatRateBp: 2000, priceSource: 'manual' },
        { description: 'Odd 1.25% tie', qty: 1, listPriceCentimes: 200, discountBp: 125, unitPriceCentimes: 198, vatRateBp: 1000, priceSource: 'manual' },
      ],
    });
    const { orderId } = await op<{ orderId: string }>('quotes.confirm', owner, { quoteId: qId });
    const ord = await op<{ htCentimes: number; vatCentimes: number; ttcCentimes: number; lines: { orderLineId: string; unitPriceCentimes: number; vatRateBp: number }[] }>(
      'orders.get',
      owner,
      { orderId },
    );
    expect([ord.htCentimes, ord.vatCentimes, ord.ttcCentimes]).toEqual([3098, 600, 3698]);

    const invB = await createAndPostInvoice(
      c,
      [
        { description: 'Odd 3.33%', qty: 3, unitPriceCentimes: 967, vatRateBp: 2000, salesOrderLineId: ord.lines[0]!.orderLineId },
        { description: 'Odd 1.25% tie', qty: 1, unitPriceCentimes: 198, vatRateBp: 1000, salesOrderLineId: ord.lines[1]!.orderLineId },
      ],
      { invoiceDate: '2026-02-10', salesOrderId: orderId },
    );
    expect(invB.lines.map((l) => [l.htCentimes, l.vatCentimes, l.ttcCentimes, l.listPriceCentimes, l.discountBp])).toEqual([
      [2900, 580, 3480, 1000, 333],
      [198, 20, 218, 200, 125],
    ]);
    expect([invB.htCentimes, invB.vatCentimes, invB.ttcCentimes]).toEqual([3098, 600, 3698]);
  });

  it('G03: line discounts rounded once per line (GA-09) — eliminates 2.00 DH wholesale drift', async () => {
    const c = await freshCompany('Golden G03 Line Discounts', { includeVat: false, costBasis: 'ht' });
    const owner = tok(c, 'owner');
    const { id: qId } = await op<{ id: string }>('quotes.create', owner, {
      customerId: c.p.customer,
      lines: [
        { description: 'Lot A 4x4.20 -6%', qty: 4, listPriceCentimes: 420, discountBp: 600, unitPriceCentimes: 395, vatRateBp: 2000, priceSource: 'manual' },
        { description: 'Lot B 2.5x3.33 -6%', qty: 2.5, listPriceCentimes: 333, discountBp: 600, unitPriceCentimes: 313, vatRateBp: 2000, priceSource: 'manual' },
        { description: 'Lot C 1000x4.20 -6%', qty: 1000, listPriceCentimes: 420, discountBp: 600, unitPriceCentimes: 395, vatRateBp: 2000, priceSource: 'manual' },
      ],
    });
    const { orderId } = await op<{ orderId: string }>('quotes.confirm', owner, { quoteId: qId });
    const ord = await op<{ htCentimes: number; vatCentimes: number; ttcCentimes: number; lines: { orderLineId: string }[] }>('orders.get', owner, { orderId });
    expect([ord.htCentimes, ord.vatCentimes, ord.ttcCentimes]).toEqual([397_162, 79_432, 476_594]);

    const inv = await createAndPostInvoice(
      c,
      [
        { description: 'Lot A 4x4.20 -6%', qty: 4, unitPriceCentimes: 395, vatRateBp: 2000, salesOrderLineId: ord.lines[0]!.orderLineId },
        { description: 'Lot B 2.5x3.33 -6%', qty: 2.5, unitPriceCentimes: 313, vatRateBp: 2000, salesOrderLineId: ord.lines[1]!.orderLineId },
        { description: 'Lot C 1000x4.20 -6%', qty: 1000, unitPriceCentimes: 395, vatRateBp: 2000, salesOrderLineId: ord.lines[2]!.orderLineId },
      ],
      { invoiceDate: '2026-02-11', salesOrderId: orderId },
    );
    expect(inv.lines.map((l) => [l.htCentimes, l.vatCentimes, l.ttcCentimes])).toEqual([
      [1_579, 316, 1_895],
      [783, 157, 940],
      [394_800, 78_959, 473_759],
    ]);
    expect([inv.htCentimes, inv.vatCentimes, inv.ttcCentimes]).toEqual([397_162, 79_432, 476_594]);
    expect(inv.vatBreakdown).toEqual([{ vatRateBp: 2000, htCentimes: 397_162, vatCentimes: 79_432 }]);
  });

  it('G04: document-wide (global) 10% discount across multiple VAT rates (20%, 10%, 0%) via every-item price list rule', async () => {
    const c = await freshCompany('Golden G04 Global Discount', { includeVat: false, costBasis: 'ht' });
    const owner = tok(c, 'owner');
    const itemA = (await op<{ id: string }>('items.save', owner, { name: 'Article A 20%', baseUnitId: c.cat.piece, salePriceCentimes: 1234, saleVatRateBp: 2000 })).id;
    const itemB = (await op<{ id: string }>('items.save', owner, { name: 'Article B 10%', baseUnitId: c.cat.piece, salePriceCentimes: 755, saleVatRateBp: 1000 })).id;
    const itemC = (await op<{ id: string }>('items.save', owner, { name: 'Article C 0%', baseUnitId: c.cat.piece, salePriceCentimes: 2500, saleVatRateBp: 0 })).id;

    const { id: plId } = await op<{ id: string }>('price_lists.save', owner, { name: 'Remise globale 10%' });
    const { id: globalRuleId } = await op<{ id: string }>('price_list_rules.save', owner, { priceListId: plId, itemId: null, discountBp: 1000 });
    await op('customers.set_price_list', owner, { customerId: c.p.customer, priceListId: plId });

    const proposal = await op<{ lines: { priceCentimes: number; listPriceCentimes: number; discountBp: number; priceRuleId: string }[] }>('prices.for_line', owner, {
      customerId: c.p.customer,
      lines: [
        { itemId: itemA, qty: 3 },
        { itemId: itemB, qty: 5 },
        { itemId: itemC, qty: 2 },
      ],
    });
    expect(proposal.lines.map((l) => [l.listPriceCentimes, l.discountBp, l.priceCentimes, l.priceRuleId])).toEqual([
      [1234, 1000, 1111, globalRuleId],
      [755, 1000, 680, globalRuleId],
      [2500, 1000, 2250, globalRuleId],
    ]);

    const { id: qId } = await op<{ id: string }>('quotes.create', owner, {
      customerId: c.p.customer,
      lines: [
        { itemId: itemA, qty: 3, unitPriceCentimes: 1111, listPriceCentimes: 1234, discountBp: 1000, priceRuleId: globalRuleId, priceSource: 'rule', vatRateBp: 2000 },
        { itemId: itemB, qty: 5, unitPriceCentimes: 680, listPriceCentimes: 755, discountBp: 1000, priceRuleId: globalRuleId, priceSource: 'rule', vatRateBp: 1000 },
        { itemId: itemC, qty: 2, unitPriceCentimes: 2250, listPriceCentimes: 2500, discountBp: 1000, priceRuleId: globalRuleId, priceSource: 'rule', vatRateBp: 0 },
      ],
    });
    const { orderId } = await op<{ orderId: string }>('quotes.confirm', owner, { quoteId: qId });
    const ord = await op<{ lines: { orderLineId: string }[] }>('orders.get', owner, { orderId });

    const inv = await createAndPostInvoice(
      c,
      [
        { itemId: itemA, qty: 3, unitPriceCentimes: 1111, vatRateBp: 2000, salesOrderLineId: ord.lines[0]!.orderLineId },
        { itemId: itemB, qty: 5, unitPriceCentimes: 680, vatRateBp: 1000, salesOrderLineId: ord.lines[1]!.orderLineId },
        { itemId: itemC, qty: 2, unitPriceCentimes: 2250, vatRateBp: 0, salesOrderLineId: ord.lines[2]!.orderLineId },
      ],
      { invoiceDate: '2026-02-12', salesOrderId: orderId, zeroRateRef: 'EXP-2026-G04' },
    );
    expect(inv.lines.map((l) => [l.vatRateBp, l.htCentimes, l.vatCentimes, l.ttcCentimes, l.discountBp])).toEqual([
      [2000, 3_332, 666, 3_998, 1000],
      [1000, 3_398, 340, 3_738, 1000],
      [0, 4_500, 0, 4_500, 1000],
    ]);
    expect([inv.htCentimes, inv.vatCentimes, inv.ttcCentimes]).toEqual([11_230, 1_006, 12_236]);
    expect(inv.vatBreakdown).toEqual([
      { vatRateBp: 0, htCentimes: 4_500, vatCentimes: 0 },
      { vatRateBp: 1000, htCentimes: 3_398, vatCentimes: 340 },
      { vatRateBp: 2000, htCentimes: 3_332, vatCentimes: 666 },
    ]);
  });

  it('G05: combined line + document-wide discounts + stacked manual discount limit across 20% and 10% rates', async () => {
    const c = await freshCompany('Golden G05 Combined Discounts', { includeVat: false, costBasis: 'ht' });
    const owner = tok(c, 'owner');
    const ventes = tok(c, 'ventes');

    const itemA = (await op<{ id: string }>('items.save', owner, { name: 'Item A 20%', baseUnitId: c.cat.piece, salePriceCentimes: 1012, saleVatRateBp: 2000 })).id;
    const itemC = (await op<{ id: string }>('items.save', owner, { name: 'Item C 20%', baseUnitId: c.cat.piece, salePriceCentimes: 507, saleVatRateBp: 2000 })).id;
    const itemB = (await op<{ id: string }>('items.save', owner, { name: 'Item B 10%', baseUnitId: c.cat.piece, salePriceCentimes: 2000, saleVatRateBp: 1000 })).id;

    const { id: plId } = await op<{ id: string }>('price_lists.save', owner, { name: 'Global 5% + Item A 12%' });
    const { id: globalRule } = await op<{ id: string }>('price_list_rules.save', owner, { priceListId: plId, itemId: null, discountBp: 500 });
    const { id: itemRule } = await op<{ id: string }>('price_list_rules.save', owner, { priceListId: plId, itemId: itemA, discountBp: 1200 });
    await op('customers.set_price_list', owner, { customerId: c.p.customer, priceListId: plId });
    await op('discount_limits.set', owner, { roleId: c.co.roleIds.ventes, maxDiscountBp: 1000 });

    // Exceeding stacked limit by 1 centime (1709 < 1710) is refused.
    const over = await callOp('quotes.create', ventes, {
      customerId: c.p.customer,
      lines: [{ itemId: itemB, qty: 5, listPriceCentimes: 2000, discountBp: 1455, unitPriceCentimes: 1709, priceSource: 'manual', vatRateBp: 1000 }],
    });
    expect(over).toMatchObject({ status: 400, body: { code: 'discount_over_limit' } });

    const { id: qId } = await op<{ id: string }>('quotes.create', ventes, {
      customerId: c.p.customer,
      lines: [
        { itemId: itemA, qty: 3, listPriceCentimes: 1012, discountBp: 1200, unitPriceCentimes: 891, priceRuleId: itemRule, priceSource: 'rule', vatRateBp: 2000 },
        { itemId: itemC, qty: 4, listPriceCentimes: 507, discountBp: 500, unitPriceCentimes: 482, priceRuleId: globalRule, priceSource: 'rule', vatRateBp: 2000 },
        { itemId: itemB, qty: 5, listPriceCentimes: 2000, discountBp: 1450, unitPriceCentimes: 1710, priceSource: 'manual', vatRateBp: 1000 },
      ],
    });
    const { orderId } = await op<{ orderId: string }>('quotes.confirm', ventes, { quoteId: qId });
    const ord = await op<{ lines: { orderLineId: string }[] }>('orders.get', ventes, { orderId });

    const inv = await createAndPostInvoice(
      c,
      [
        { itemId: itemA, qty: 3, unitPriceCentimes: 891, vatRateBp: 2000, salesOrderLineId: ord.lines[0]!.orderLineId },
        { itemId: itemC, qty: 4, unitPriceCentimes: 482, vatRateBp: 2000, salesOrderLineId: ord.lines[1]!.orderLineId },
        { itemId: itemB, qty: 5, unitPriceCentimes: 1710, vatRateBp: 1000, salesOrderLineId: ord.lines[2]!.orderLineId },
      ],
      { invoiceDate: '2026-02-13', salesOrderId: orderId },
    );
    expect(inv.lines.map((l) => [l.htCentimes, l.vatCentimes, l.ttcCentimes, l.discountBp])).toEqual([
      [2_672, 535, 3_207, 1200],
      [1_927, 385, 2_312, 500],
      [8_550, 855, 9_405, 1450],
    ]);
    expect([inv.htCentimes, inv.vatCentimes, inv.ttcCentimes]).toEqual([13_149, 1_775, 14_924]);
    expect(inv.vatBreakdown).toEqual([
      { vatRateBp: 1000, htCentimes: 8_550, vatCentimes: 855 },
      { vatRateBp: 2000, htCentimes: 4_599, vatCentimes: 920 },
    ]);
  });

  it('G06: HT company vs TTC (prices-include-VAT) company equivalence, TTC per-rate allocation & discounted TTC line', async () => {
    const coHt = await freshCompany('Golden G06 HT', { includeVat: false, costBasis: 'ht' });
    const coTtc = await freshCompany('Golden G06 TTC', { includeVat: true, costBasis: 'ttc' });

    // Sub-case A: equivalent economic totals across 20% and 10%.
    const invHt = await createAndPostInvoice(
      coHt,
      [
        { description: 'Service 20%', qty: 2, unitPriceCentimes: 5_000, vatRateBp: 2000 },
        { description: 'Service 10%', qty: 1, unitPriceCentimes: 5_000, vatRateBp: 1000 },
      ],
      { invoiceDate: '2026-02-14' },
    );
    const invTtc = await createAndPostInvoice(
      coTtc,
      [
        { description: 'Service 20%', qty: 2, unitPriceCentimes: 6_000, vatRateBp: 2000 },
        { description: 'Service 10%', qty: 1, unitPriceCentimes: 5_500, vatRateBp: 1000 },
      ],
      { invoiceDate: '2026-02-14' },
    );
    expect(invHt.pricesIncludeVat).toBe(false);
    expect(invTtc.pricesIncludeVat).toBe(true);
    expect([invHt.htCentimes, invHt.vatCentimes, invHt.ttcCentimes]).toEqual([15_000, 2_500, 17_500]);
    expect([invTtc.htCentimes, invTtc.vatCentimes, invTtc.ttcCentimes]).toEqual([15_000, 2_500, 17_500]);

    // Sub-case B: TTC per-rate allocation 3 x 0.03 TTC @ 20% -> HT 7, VAT 2, TTC 9.
    const smallTtc = await createAndPostInvoice(
      coTtc,
      [1, 2, 3].map((k) => ({ description: `Micro ${k}`, qty: 1, unitPriceCentimes: 3, vatRateBp: 2000 })),
      { invoiceDate: '2026-02-15' },
    );
    expect(smallTtc.lines.map((l) => [l.htCentimes, l.vatCentimes, l.ttcCentimes])).toEqual([
      [3, 0, 3],
      [2, 1, 3],
      [2, 1, 3],
    ]);
    expect([smallTtc.htCentimes, smallTtc.vatCentimes, smallTtc.ttcCentimes]).toEqual([7, 2, 9]);

    // Sub-case C: discounted TTC line 3 x 4.20 TTC at 7% -> TTC 1172, VAT 195, HT 977.
    const owner = tok(coTtc, 'owner');
    const { id: qId } = await op<{ id: string }>('quotes.create', owner, {
      customerId: coTtc.p.customer,
      lines: [{ description: 'TTC disc', qty: 3, listPriceCentimes: 420, discountBp: 700, unitPriceCentimes: 391, priceSource: 'manual', vatRateBp: 2000 }],
    });
    const { orderId } = await op<{ orderId: string }>('quotes.confirm', owner, { quoteId: qId });
    const ord = await op<{ lines: { orderLineId: string }[] }>('orders.get', owner, { orderId });
    const discTtc = await createAndPostInvoice(
      coTtc,
      [{ description: 'TTC disc', qty: 3, unitPriceCentimes: 391, vatRateBp: 2000, salesOrderLineId: ord.lines[0]!.orderLineId }],
      { invoiceDate: '2026-02-16', salesOrderId: orderId },
    );
    expect([discTtc.htCentimes, discTtc.vatCentimes, discTtc.ttcCentimes]).toEqual([977, 195, 1_172]);
  });

  it('G07: partial payments and multi-invoice payment allocation reconcile open balances, aging, and statement', async () => {
    const c = await freshCompany('Golden G07 Allocations', { includeVat: false, costBasis: 'ht' });
    const fin = tok(c, 'finance');

    const fa1 = await createAndPostInvoice(c, [{ description: 'Prestation 1', qty: 1, unitPriceCentimes: 100_000, vatRateBp: 2000 }], {
      invoiceDate: '2026-02-05',
      dueDate: '2026-03-07',
    });
    const fa2 = await createAndPostInvoice(c, [{ description: 'Prestation 2', qty: 1, unitPriceCentimes: 80_000, vatRateBp: 1000 }], {
      invoiceDate: '2026-02-10',
      dueDate: '2026-03-12',
    });
    expect([fa1.ttcCentimes, fa2.ttcCentimes]).toEqual([120_000, 88_000]);

    await op('payments.record', fin, {
      clientEventId: randomUUID(),
      customerId: c.p.customer,
      method: 'transfer',
      amountCentimes: 33_333,
      paidOn: '2026-02-15',
      allocations: [{ documentId: fa1.id, amountCentimes: 33_333 }],
    });
    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: fa1.id })).toMatchObject({ openCentimes: 86_667, paymentState: 'partial' });
    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: fa2.id })).toMatchObject({ openCentimes: 88_000, paymentState: 'not_paid' });

    const { id: p2Id } = await op<{ id: string }>('payments.record', fin, {
      clientEventId: randomUUID(),
      customerId: c.p.customer,
      method: 'transfer',
      amountCentimes: 120_000,
      paidOn: '2026-02-20',
      allocations: [
        { documentId: fa1.id, amountCentimes: 86_667 },
        { documentId: fa2.id, amountCentimes: 33_333 },
      ],
    });
    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: fa1.id })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: fa2.id })).toMatchObject({ openCentimes: 54_667, paymentState: 'partial' });
    expect(await op('payments.get', fin, { paymentId: p2Id })).toMatchObject({ amountCentimes: 120_000, allocatedCentimes: 120_000 });

    const aging = await op<AgingRow[]>('receivables.aging', fin, { asOf: '2026-02-28' });
    expect(aging.find((r) => r.partnerId === c.p.customer)).toMatchObject({
      totalOpenCentimes: 54_667, unallocatedCentimes: 0,
      notDueCentimes: 54_667, d1To30Centimes: 0, d31To60Centimes: 0, d61To90Centimes: 0, d90PlusCentimes: 0,
    });

    const stmt = await op<StatementResp>('customers.statement', fin, { customerId: c.p.customer, from: '2026-02-01', to: '2026-02-28' });
    expect(stmt.openingCentimes).toBe(0);
    expect(stmt.lines.map((l) => l.balanceCentimes)).toEqual([120_000, 208_000, 174_667, 54_667]);
    expect(stmt.closingCentimes).toBe(54_667);
  });

  describe('G08: unallocated customer advance (acompte), later allocation, release, and partial re-allocation', () => {
    let c: InvoicingCo;
    let payId = '';
    let faId = '';
    let historical: [number, number];

    beforeAll(async () => {
      c = await freshCompany('Golden G08 Advance', { includeVat: false, costBasis: 'ht' });
      const fin = tok(c, 'finance');

      payId = (
        await op<{ id: string }>('payments.record', fin, {
          clientEventId: randomUUID(),
          customerId: c.p.customer,
          method: 'transfer',
          amountCentimes: 50_000,
          paidOn: '2026-02-02',
        })
      ).id;
      expect(await op('payments.get', fin, { paymentId: payId })).toMatchObject({ amountCentimes: 50_000, allocatedCentimes: 0 });
      expect((await op<AgingRow[]>('receivables.aging', fin, { asOf: '2026-02-05' })).find((r) => r.partnerId === c.p.customer)).toMatchObject({
        totalOpenCentimes: 0,
        unallocatedCentimes: 50_000,
      });
      expect(await op('customers.exposure', fin, { customerId: c.p.customer })).toMatchObject({
        invoicesOpenCentimes: 0,
        onAccountCentimes: 50_000,
      });
      expect((await op<StatementResp>('customers.statement', fin, { customerId: c.p.customer, from: '2026-02-01', to: '2026-02-28' })).closingCentimes).toBe(-50_000);

      const fa = await createAndPostInvoice(c, [{ description: 'Chantier phase 1', qty: 1, unitPriceCentimes: 100_000, vatRateBp: 2000 }], {
        invoiceDate: '2026-02-10',
      });
      faId = fa.id;
      expect(fa.openCentimes).toBe(120_000);

      const { id: alloc1 } = await op<{ id: string }>('payments.allocate', fin, {
        clientEventId: randomUUID(),
        paymentId: payId,
        documentId: faId,
        amountCentimes: 50_000,
      });
      expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: faId })).toMatchObject({ openCentimes: 70_000, paymentState: 'partial' });
      expect((await op<AgingRow[]>('receivables.aging', fin, { asOf: '2026-02-28' })).find((r) => r.partnerId === c.p.customer)).toMatchObject({
        totalOpenCentimes: 70_000,
        unallocatedCentimes: 0,
      });

      await op('payments.release_allocation', fin, { clientEventId: randomUUID(), allocationId: alloc1 });
      expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: faId })).toMatchObject({ openCentimes: 120_000, paymentState: 'not_paid' });

      await op('payments.allocate', fin, {
        clientEventId: randomUUID(),
        paymentId: payId,
        documentId: faId,
        amountCentimes: 40_000,
      });

      const rows = await op<AgingRow[]>('receivables.aging', fin, { asOf: '2026-02-28' });
      const customer = rows.filter((row) => row.partnerId === c.p.customer);
      expect(customer).toHaveLength(1);
      historical = [customer[0]!.totalOpenCentimes, customer[0]!.unallocatedCentimes];
    });

    it('G08a: current open balance, payment allocation, today aging, and statement reconcile to the centime', async () => {
      const fin = tok(c, 'finance');
      expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: faId })).toMatchObject({ openCentimes: 80_000, paymentState: 'partial' });
      expect(await op('payments.get', fin, { paymentId: payId })).toMatchObject({ amountCentimes: 50_000, allocatedCentimes: 40_000 });
      expect((await op<AgingRow[]>('receivables.aging', fin, { asOf: null })).find((r) => r.partnerId === c.p.customer)).toMatchObject({
        totalOpenCentimes: 80_000,
        unallocatedCentimes: 10_000,
      });
      expect((await op<StatementResp>('customers.statement', fin, { customerId: c.p.customer, from: '2026-02-01', to: '2026-02-28' })).closingCentimes).toBe(70_000);
    });

    it('G08b (#127): historical aging on 28 February counts the original 50 000 allocation once', () => {
      expect(historical).toEqual([70_000, 0]);
    });
  });

  it('G09: credit note WITH return to stock — 3 partial credit notes restore stock & net invoice VAT to exact zero', async () => {
    const c = await freshCompany('Golden G09 CN Stock Return', { includeVat: false, costBasis: 'ht' });
    const owner = tok(c, 'owner');
    const ventes = tok(c, 'ventes');
    const fin = tok(c, 'finance');

    await op('stock.post', owner, {
      clientEventId: randomUUID(),
      itemId: c.chair,
      locationId: c.cat.warehouse,
      type: 'opening',
      qtyBase: 10,
      totalValueCentimes: 10_000,
    });
    const stockQty = async () => {
      const page = await op<{ rows: { itemId: string; locationId: string; qtyBase: string }[] }>('stock.on_hand', owner, { locationId: c.cat.warehouse });
      return Number(page.rows.find((r) => r.itemId === c.chair)?.qtyBase ?? '0');
    };
    expect(await stockQty()).toBe(10);

    const inv = await createAndPostInvoice(
      c,
      [1, 2, 3].map((k) => ({ itemId: c.chair, description: `Chaise ${k}`, qty: 1, unitPriceCentimes: 1002, vatRateBp: 2000 })),
      { invoiceDate: '2026-02-10', deliverLocationId: c.cat.warehouse },
    );
    expect([inv.htCentimes, inv.vatCentimes, inv.ttcCentimes]).toEqual([3006, 601, 3607]);
    expect(await stockQty()).toBe(7);

    const expectedCns: [string, number, number, number, number, number][] = [
      ['2026-02-12', 1002, 200, 1202, 8, 2405],
      ['2026-02-14', 1002, 201, 1203, 9, 1202],
      ['2026-02-16', 1002, 200, 1202, 10, 0],
    ];
    for (let idx = 0; idx < 3; idx++) {
      const [date, ht, vat, ttc, expectedStock, expectedOpen] = expectedCns[idx]!;
      const { id: cnId } = await op<{ id: string }>('credit_notes.create', ventes, {
        clientEventId: randomUUID(),
        invoiceId: inv.id,
        date,
        lines: [{ invoiceLineId: inv.lines[idx]!.lineId, qty: 1, returnTo: 'stock' }],
      });
      await op('credit_notes.post', ventes, { clientEventId: randomUUID(), creditNoteId: cnId });
      const cn = await op<InvoiceDetail>('invoices.get', fin, { invoiceId: cnId });
      expect([cn.htCentimes, cn.vatCentimes, cn.ttcCentimes]).toEqual([ht, vat, ttc]);
      expect(await stockQty()).toBe(expectedStock);
      expect((await op<InvoiceDetail>('invoices.get', fin, { invoiceId: inv.id })).openCentimes).toBe(expectedOpen);
    }

    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: inv.id })).toMatchObject({ openCentimes: 0, paymentState: 'credited' });
    const vat = await op<VatSummaryResp>('vat.summary', fin, { year: 2026, month: 2 });
    const netCollectedVat = vat.lines.filter((l) => l.side === 'collected').reduce((s, l) => s + l.vatCentimes, 0);
    expect(netCollectedVat).toBe(0);
  });

  it('G10: credit note WITHOUT return to stock — stock untouched, balance & VAT reduced exactly', async () => {
    const c = await freshCompany('Golden G10 CN No Return', { includeVat: false, costBasis: 'ht' });
    const owner = tok(c, 'owner');
    const ventes = tok(c, 'ventes');
    const fin = tok(c, 'finance');

    await op('stock.post', owner, {
      clientEventId: randomUUID(),
      itemId: c.chair,
      locationId: c.cat.warehouse,
      type: 'opening',
      qtyBase: 10,
      totalValueCentimes: 200_000,
    });
    const stockQty = async () => {
      const page = await op<{ rows: { itemId: string; qtyBase: string }[] }>('stock.on_hand', owner, { locationId: c.cat.warehouse });
      return Number(page.rows.find((r) => r.itemId === c.chair)?.qtyBase ?? '0');
    };

    const inv = await createAndPostInvoice(c, [{ itemId: c.chair, qty: 2, unitPriceCentimes: 50_000, vatRateBp: 2000 }], {
      invoiceDate: '2026-02-10',
      deliverLocationId: c.cat.warehouse,
    });
    expect([inv.htCentimes, inv.vatCentimes, inv.ttcCentimes]).toEqual([100_000, 20_000, 120_000]);
    expect(await stockQty()).toBe(8);

    const { id: cnId } = await op<{ id: string }>('credit_notes.create', ventes, {
      clientEventId: randomUUID(),
      invoiceId: inv.id,
      date: '2026-02-15',
      lines: [{ invoiceLineId: inv.lines[0]!.lineId, qty: 1 }],
    });
    await op('credit_notes.post', ventes, { clientEventId: randomUUID(), creditNoteId: cnId });

    const cn = await op<InvoiceDetail>('invoices.get', fin, { invoiceId: cnId });
    expect([cn.htCentimes, cn.vatCentimes, cn.ttcCentimes]).toEqual([50_000, 10_000, 60_000]);
    expect(await stockQty()).toBe(8);
    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: inv.id })).toMatchObject({ openCentimes: 60_000, paymentState: 'partial' });
    expect((await op<StatementResp>('customers.statement', fin, { customerId: c.p.customer, from: '2026-02-01', to: '2026-02-28' })).closingCentimes).toBe(60_000);

    const vat = await op<VatSummaryResp>('vat.summary', fin, { year: 2026, month: 2 });
    expect(vat.lines).toEqual([
      { side: 'collected', source: 'credit_note', vatRateBp: 2000, baseHtCentimes: -50_000, vatCentimes: -10_000 },
      { side: 'collected', source: 'invoice', vatRateBp: 2000, baseHtCentimes: 100_000, vatCentimes: 20_000 },
    ]);
  });

  it('G11: opening customer invoice & opening supplier bill (kind=opening) — 0 VAT on issue and settlement', async () => {
    const c = await freshCompany('Golden G11 Openings', { includeVat: false, costBasis: 'ht' });
    const ventes = tok(c, 'ventes');
    const achats = tok(c, 'achats');
    const fin = tok(c, 'finance');

    await createAndPostInvoice(c, [{ description: 'Vente réelle', qty: 1, unitPriceCentimes: 100_000, vatRateBp: 2000 }], {
      invoiceDate: '2026-02-05', dueDate: '2026-03-07',
    });

    const { id: openCust } = await op<{ id: string }>('customer_open_items.add', ventes, {
      clientEventId: randomUUID(),
      customerId: c.p.customer,
      reference: 'OLD-FA-2025-001',
      amountCentimes: 250_000,
      date: '2026-02-01',
      dueDate: '2026-02-20',
    });
    const { id: openSupp } = await op<{ id: string }>('supplier_open_items.add', achats, {
      clientEventId: randomUUID(),
      supplierId: c.p.supplier,
      reference: 'OLD-FF-2025-001',
      supplierRef: 'FOURN-OLD-1',
      amountCentimes: 180_000,
      date: '2026-02-01',
      dueDate: '2026-02-25',
    });

    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: openCust })).toMatchObject({
      kind: 'opening',
      status: 'posted',
      vatCentimes: 0,
      ttcCentimes: 250_000,
      openCentimes: 250_000,
      displayNumber: null,
      openingRef: 'OLD-FA-2025-001',
    });
    expect(await op('bills.get', fin, { billId: openSupp })).toMatchObject({
      kind: 'opening',
      totalCentimes: 180_000,
      vatCentimes: 0,
      openCentimes: 180_000,
    });

    const vatBefore = await op<VatSummaryResp>('vat.summary', fin, { year: 2026, month: 2 });
    expect(vatBefore).toEqual({
      lines: [{ side: 'collected', source: 'invoice', vatRateBp: 2000, baseHtCentimes: 100_000, vatCentimes: 20_000 }],
      settled: [],
      openingSettled: [],
    });
    expect(await op<{ totals: { htCentimes: number; ttcCentimes: number } }>('invoices.aggregate', ventes, { rows: 'status' })).toMatchObject({
      totals: { htCentimes: 100_000, ttcCentimes: 120_000 },
    });

    const supplierBefore = await op<AgingRow[]>('payables.aging', fin, { asOf: '2026-02-15' });
    expect(supplierBefore.find((row) => row.partnerId === c.p.supplier)).toMatchObject({
      totalOpenCentimes: 180_000,
      notDueCentimes: 180_000, d1To30Centimes: 0, d31To60Centimes: 0, d61To90Centimes: 0, d90PlusCentimes: 0,
    });

    // Settle customer opening (partial 100 000) and supplier opening (full 180 000).
    await op('payments.record', fin, {
      clientEventId: randomUUID(),
      customerId: c.p.customer,
      method: 'transfer',
      amountCentimes: 100_000,
      paidOn: '2026-02-15',
      allocations: [{ documentId: openCust, amountCentimes: 100_000 }],
    });
    await op('supplier_payments.record', fin, {
      clientEventId: randomUUID(),
      supplierId: c.p.supplier,
      method: 'transfer',
      amountCentimes: 180_000,
      paidOn: '2026-02-16',
      allocations: [{ documentId: openSupp, amountCentimes: 180_000 }],
    });

    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: openCust })).toMatchObject({ openCentimes: 150_000, paymentState: 'partial' });
    expect(await op('bills.get', fin, { billId: openSupp })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
    const customerAfter = await op<AgingRow[]>('receivables.aging', fin, { asOf: '2026-02-28' });
    expect(customerAfter.find((row) => row.partnerId === c.p.customer)).toMatchObject({
      totalOpenCentimes: 270_000,
      notDueCentimes: 120_000, d1To30Centimes: 150_000, d31To60Centimes: 0, d61To90Centimes: 0, d90PlusCentimes: 0,
    });
    const supplierAfter = await op<AgingRow[]>('payables.aging', fin, { asOf: '2026-02-28' });
    expect(supplierAfter.filter((row) => row.partnerId === c.p.supplier)).toEqual([]);
    // Settled VAT stays empty (0 VAT on opening settlements), while openingSettled tracks the cleared opening totals (0781).
    expect(await op<VatSummaryResp>('vat.summary', fin, { year: 2026, month: 2 })).toEqual({
      lines: vatBefore.lines,
      settled: [],
      openingSettled: [
        { side: 'collected', count: 1, totalCentimes: 100_000 },
        { side: 'deductible', count: 1, totalCentimes: 180_000 },
      ],
    });
    expect((await op<StatementResp>('customers.statement', fin, { customerId: c.p.customer, from: '2026-02-01', to: '2026-02-28' })).closingCentimes).toBe(270_000);
  });

  it('G12: cheque & LCN portfolio — received -> deposit slip -> cleared vs bounced (impayé)', async () => {
    const c = await freshCompany('Golden G12 Portfolio', { includeVat: false, costBasis: 'ht' });
    const fin = tok(c, 'finance');

    const fa1 = await createAndPostInvoice(c, [{ description: 'Lot 1', qty: 1, unitPriceCentimes: 125_000, vatRateBp: 2000 }], { invoiceDate: '2026-02-01' });
    const fa2 = await createAndPostInvoice(c, [{ description: 'Lot 2', qty: 1, unitPriceCentimes: 212_500, vatRateBp: 2000 }], { invoiceDate: '2026-02-02' });
    expect([fa1.ttcCentimes, fa2.ttcCentimes]).toEqual([150_000, 255_000]);

    const { id: chqId } = await op<{ id: string }>('payments.record', fin, {
      clientEventId: randomUUID(),
      customerId: c.p.customer,
      method: 'cheque',
      amountCentimes: 150_000,
      paidOn: '2026-02-05',
      instrument: { instrumentNumber: 'CHQ-G12', bankName: 'Banque Atlas Test', drawerName: 'Client Test' },
      allocations: [{ documentId: fa1.id, amountCentimes: 150_000 }],
    });
    const { id: lcnId } = await op<{ id: string }>('payments.record', fin, {
      clientEventId: randomUUID(),
      customerId: c.p.customer,
      method: 'lcn',
      amountCentimes: 255_000,
      paidOn: '2026-02-05',
      instrument: { instrumentNumber: 'LCN-G12', bankName: 'Banque Atlas Test', drawerName: 'Client Test', dueDate: '2026-03-05' },
      allocations: [{ documentId: fa2.id, amountCentimes: 255_000 }],
    });

    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: fa1.id })).toMatchObject({ openCentimes: 0, paymentState: 'in_payment' });
    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: fa2.id })).toMatchObject({ openCentimes: 0, paymentState: 'in_payment' });
    expect((await op<AgingRow[]>('receivables.aging', fin, { asOf: '2026-02-06' })).find((r) => r.partnerId === c.p.customer)).toMatchObject({
      totalOpenCentimes: 0,
      pendingInstrumentsCentimes: 405_000,
    });

    const { id: slipId } = await op<{ id: string }>('bank_deposits.save', fin, { paymentIds: [chqId, lcnId], bankName: 'Banque Atlas Test' });
    expect(await op('bank_deposits.get', fin, { id: slipId })).toMatchObject({ status: 'draft', totalCentimes: 405_000 });
    await op('bank_deposits.done', fin, { clientEventId: randomUUID(), id: slipId, depositedOn: '2026-02-08' });
    expect(await op('bank_deposits.get', fin, { id: slipId })).toMatchObject({ status: 'done', displayNumber: 'REM-2026-0001', totalCentimes: 405_000 });

    // Cheque clears; LCN bounces (impayé).
    await op('payments.set_status', fin, { clientEventId: randomUUID(), paymentId: chqId, status: 'cleared', statusOn: '2026-02-12' });
    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: fa1.id })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
    expect(await op<VatSummaryResp>('vat.summary', fin, { year: 2026, month: 2 })).toMatchObject({
      settled: [{ side: 'collected', vatCentimes: 25_000 }],
    });

    await op('payments.set_status', fin, { clientEventId: randomUUID(), paymentId: lcnId, status: 'bounced', statusOn: '2026-02-18' });
    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: fa2.id })).toMatchObject({ openCentimes: 255_000, paymentState: 'not_paid' });
    expect((await op<AgingRow[]>('receivables.aging', fin, { asOf: '2026-02-28' })).find((r) => r.partnerId === c.p.customer)).toMatchObject({
      totalOpenCentimes: 255_000,
      pendingInstrumentsCentimes: 0,
    });
    expect(await op('customers.exposure', fin, { customerId: c.p.customer })).toMatchObject({
      invoicesOpenCentimes: 255_000,
      bouncedCount: 1,
      bouncedCentimes: 255_000,
      bouncedUnsettled: true,
    });
    const stmt = await op<StatementResp>('customers.statement', fin, { customerId: c.p.customer, from: '2026-02-01', to: '2026-02-28' });
    expect(stmt.lines.some((l) => l.kind === 'payment_bounced' && l.debitCentimes === 255_000)).toBe(true);
    expect(stmt.closingCentimes).toBe(255_000);
    // Settled VAT still only counts the cleared cheque (25 000).
    expect((await op<VatSummaryResp>('vat.summary', fin, { year: 2026, month: 2 })).settled).toEqual([{ side: 'collected', vatCentimes: 25_000 }]);
  });

  it('G13: full month VAT report on DEBIT basis (régime des débits) — vat.summary + ledger.vat_return', async () => {
    const c = await freshCompany('Golden G13 VAT Debit', { includeVat: false, costBasis: 'ht' });
    const owner = tok(c, 'owner');
    const ventes = tok(c, 'ventes');
    const achats = tok(c, 'achats');
    const fin = tok(c, 'finance');

    // Activate ledger on 2026-01-01 and switch to DEBIT regime.
    await op('ledger.activate', owner, { clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: true });
    await op('ledger.settings_save', owner, { fields: { vatRegime: 'debit' } });

    const { id: regId } = await op<{ id: string }>('cash.create_register', owner, { clientEventId: randomUUID(), name: 'Caisse G13' });
    await op('cash.move', owner, { clientEventId: randomUUID(), registerId: regId, kind: 'opening', amountCentimes: 1_000_000, occurredOn: '2026-01-01' });

    const catId = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Télécom G13', 'icons/phone.svg') RETURNING id::text AS id`, [
          c.co.companyId,
        ]),
      )
    )[0]!.id;
    const acc6145 = (
      await op<{ id: string; code: string }[]>('ledger.accounts', owner)
    ).find((a) => a.code === '6145')!.id;
    await op('ledger.rule_save', owner, { key: 'expense_default', scopeType: 'expense_category', scopeId: catId, accountId: acc6145, vatDeductible: true });

    // 1. FA-1 (paid): 20% (100k HT) + 10% (50k HT) + 0% Art. 92 (40k HT) -> TTC 215k.
    const fa1 = await createAndPostInvoice(
      c,
      [
        { description: 'Vente 20%', qty: 1, unitPriceCentimes: 100_000, vatRateBp: 2000 },
        { description: 'Vente 10%', qty: 1, unitPriceCentimes: 50_000, vatRateBp: 1000 },
        { description: 'Export 0%', qty: 1, unitPriceCentimes: 40_000, vatRateBp: 0 },
      ],
      { invoiceDate: '2026-03-04', zeroRateRef: 'EXP-G13' },
    );
    await op('payments.record', fin, {
      clientEventId: randomUUID(),
      customerId: c.p.customer,
      method: 'transfer',
      amountCentimes: 215_000,
      paidOn: '2026-03-10',
      allocations: [{ documentId: fa1.id, amountCentimes: 215_000 }],
    });

    // 2. FA-2 (UNPAID): 60k HT @ 20% = 72k TTC (included under debit basis!).
    const fa2 = await createAndPostInvoice(c, [{ description: 'Vente impayée 20%', qty: 2, unitPriceCentimes: 30_000, vatRateBp: 2000 }], {
      invoiceDate: '2026-03-12',
    });

    // 3. AV-1 against FA-2 (qty 1 -> -30k HT, -6k VAT).
    const { id: cnId } = await op<{ id: string }>('credit_notes.create', ventes, {
      clientEventId: randomUUID(),
      invoiceId: fa2.id,
      date: '2026-03-18',
      lines: [{ invoiceLineId: fa2.lines[0]!.lineId, qty: 1 }],
    });
    await op('credit_notes.post', ventes, { clientEventId: randomUUID(), creditNoteId: cnId });

    // 4. Draft invoice (excluded everywhere).
    await op('invoices.create', ventes, {
      clientEventId: randomUUID(),
      customerId: c.p.customer,
      invoiceDate: '2026-03-20',
      lines: [{ description: 'Brouillon', qty: 1, unitPriceCentimes: 50_000, vatRateBp: 2000 }],
    });

    // 5. Paid supplier bill FF-1 (60k HT, 12k VAT, 72k TTC @ 20%).
    const { id: ff1 } = await op<{ id: string }>('bills.propose', achats, {
      clientEventId: randomUUID(),
      fileId: await registerDocFile(c),
      header: { supplierId: c.p.supplier, supplierRef: 'FF-G13-1', invoiceDate: '2026-03-05', totalCentimes: 72_000, vatCentimes: 12_000 },
      lines: [{ description: 'Fourniture 20%', lineTotalCentimes: 72_000, vatCentimes: 12_000, vatRateBp: 2000 }],
    });
    await op('bills.confirm', achats, { clientEventId: randomUUID(), billId: ff1 });
    await op('supplier_payments.record', fin, {
      clientEventId: randomUUID(),
      supplierId: c.p.supplier,
      method: 'transfer',
      amountCentimes: 72_000,
      paidOn: '2026-03-15',
      allocations: [{ documentId: ff1, amountCentimes: 72_000 }],
    });

    // 6. UNPAID supplier bill FF-2 (50k HT, 5k VAT, 55k TTC @ 10%): in vat.summary.lines, 0 in ledger.vat_return until paid.
    const { id: ff2 } = await op<{ id: string }>('bills.propose', achats, {
      clientEventId: randomUUID(),
      fileId: await registerDocFile(c),
      header: { supplierId: c.p.supplier, supplierRef: 'FF-G13-2', invoiceDate: '2026-03-08', totalCentimes: 55_000, vatCentimes: 5_000 },
      lines: [{ description: 'Fourniture 10%', lineTotalCentimes: 55_000, vatCentimes: 5_000, vatRateBp: 1000 }],
    });
    await op('bills.confirm', achats, { clientEventId: randomUUID(), billId: ff2 });

    // 7. Confirmed cash expense DEP-1 (20k HT, 4k VAT, 24k TTC @ 20%).
    const expId = (
      await t.asUser(c.as('driver'), (q) => q<{ v: string }>(`SELECT app.propose_expense($1, 'test/g13.jpg', NULL, '{}'::jsonb)::text AS v`, [randomUUID()]))
    )[0]!.v;
    await op('expenses.confirm', owner, {
      clientEventId: randomUUID(),
      expenseId: expId,
      fields: {
        totalCentimes: 24_000,
        vatCentimes: 4_000,
        vatRateBp: 2000,
        expenseDate: '2026-03-14',
        paidFrom: 'cash',
        cashRegisterId: regId,
        categoryId: catId,
        supplierId: c.p.supplier,
      },
    });

    const summary = await op<VatSummaryResp>('vat.summary', fin, { year: 2026, month: 3 });
    expect(summary.lines).toEqual([
      { side: 'collected', source: 'credit_note', vatRateBp: 2000, baseHtCentimes: -30_000, vatCentimes: -6_000 },
      { side: 'collected', source: 'invoice', vatRateBp: 0, baseHtCentimes: 40_000, vatCentimes: 0 },
      { side: 'collected', source: 'invoice', vatRateBp: 1000, baseHtCentimes: 50_000, vatCentimes: 5_000 },
      { side: 'collected', source: 'invoice', vatRateBp: 2000, baseHtCentimes: 160_000, vatCentimes: 32_000 },
      { side: 'deductible', source: 'expense', vatRateBp: 2000, baseHtCentimes: 20_000, vatCentimes: 4_000 },
      { side: 'deductible', source: 'supplier_invoice', vatRateBp: 1000, baseHtCentimes: 50_000, vatCentimes: 5_000 },
      { side: 'deductible', source: 'supplier_invoice', vatRateBp: 2000, baseHtCentimes: 60_000, vatCentimes: 12_000 },
    ]);

    const ret = await op<VatReturnLine[]>('ledger.vat_return', fin, { year: 2026, period: 3 });
    expect(vatReturnBase(ret, 'collected', 'sales', 2000)).toBe(130_000);
    expect(vatReturnLine(ret, 'collected', 'sales', 2000)).toBe(26_000);
    expect(vatReturnBase(ret, 'collected', 'sales', 1000)).toBe(50_000);
    expect(vatReturnLine(ret, 'collected', 'sales', 1000)).toBe(5_000);
    expect(vatReturnTotal(ret, 'collected')).toBe(31_000);
    expect(vatReturnTotal(ret, 'deductible')).toBe(16_000);
    expect(vatReturnTotal(ret, 'due')).toBe(15_000);
    expect(vatReturnTotal(ret, 'credit')).toBe(0);
  });

  it('G14: full month VAT report on CASH basis (régime des encaissements) — pro-rata multi-rate, unpaid, portfolio vs cleared cheques', async () => {
    const c = await freshCompany('Golden G14 VAT Cash', { includeVat: false, costBasis: 'ht' });
    const owner = tok(c, 'owner');
    const achats = tok(c, 'achats');
    const fin = tok(c, 'finance');

    await op('ledger.activate', owner, { clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: true });
    // Default regime is 'encaissement'.

    // Post sales invoices in non-decreasing date order (required by _date_guard): FA-4 (Feb 20), FA-1 (Feb 25), FA-2 (Mar 6), FA-3 (Mar 8).
    // 1. FA-4 paid by cheque received in Feb & CLEARED in March (+6 000 settled in March, 0 in Feb).
    const fa4 = await createAndPostInvoice(c, [{ description: 'Chèque encaissé mars', qty: 1, unitPriceCentimes: 30_000, vatRateBp: 2000 }], {
      invoiceDate: '2026-02-20',
    });
    const { id: chqClr } = await op<{ id: string }>('payments.record', fin, {
      clientEventId: randomUUID(),
      customerId: c.p.customer,
      method: 'cheque',
      amountCentimes: 36_000,
      paidOn: '2026-02-26',
      instrument: { instrumentNumber: 'CHQ-CLR-G14', bankName: 'Banque Test' },
      allocations: [{ documentId: fa4.id, amountCentimes: 36_000 }],
    });
    await op('payments.set_status', fin, { clientEventId: randomUUID(), paymentId: chqClr, status: 'deposited', statusOn: '2026-03-02' });
    await op('payments.set_status', fin, { clientEventId: randomUUID(), paymentId: chqClr, status: 'cleared', statusOn: '2026-03-12' });

    // 2. Multi-rate FA-1 (Feb 25): 100k @ 20% + 50k @ 10% -> TTC 175k, VAT 25k.
    const fa1 = await createAndPostInvoice(
      c,
      [
        { description: 'Lot 20%', qty: 1, unitPriceCentimes: 100_000, vatRateBp: 2000 },
        { description: 'Lot 10%', qty: 1, unitPriceCentimes: 50_000, vatRateBp: 1000 },
      ],
      { invoiceDate: '2026-02-25' },
    );
    // Partial payment 100k in March (pro-rata 11 429 @ 20% + 2 857 @ 10% = 14 286), remainder 75k in April (10 714).
    await op('payments.record', fin, {
      clientEventId: randomUUID(),
      customerId: c.p.customer,
      method: 'transfer',
      amountCentimes: 100_000,
      paidOn: '2026-03-05',
      allocations: [{ documentId: fa1.id, amountCentimes: 100_000 }],
    });
    await op('payments.record', fin, {
      clientEventId: randomUUID(),
      customerId: c.p.customer,
      method: 'transfer',
      amountCentimes: 75_000,
      paidOn: '2026-04-05',
      allocations: [{ documentId: fa1.id, amountCentimes: 75_000 }],
    });

    // 3. Unpaid FA-2 in March (60k TTC -> 0 settled).
    await createAndPostInvoice(c, [{ description: 'Impayée', qty: 1, unitPriceCentimes: 50_000, vatRateBp: 2000 }], { invoiceDate: '2026-03-06' });

    // 4. FA-3 paid by cheque still in portfolio (deposited, NOT cleared -> 0 settled).
    const fa3 = await createAndPostInvoice(c, [{ description: 'Chèque portefeuille', qty: 1, unitPriceCentimes: 20_000, vatRateBp: 2000 }], {
      invoiceDate: '2026-03-08',
    });
    const { id: chqPort } = await op<{ id: string }>('payments.record', fin, {
      clientEventId: randomUUID(),
      customerId: c.p.customer,
      method: 'cheque',
      amountCentimes: 24_000,
      paidOn: '2026-03-10',
      instrument: { instrumentNumber: 'CHQ-PORT-G14', bankName: 'Banque Test' },
      allocations: [{ documentId: fa3.id, amountCentimes: 24_000 }],
    });
    await op('payments.set_status', fin, { clientEventId: randomUUID(), paymentId: chqPort, status: 'deposited', statusOn: '2026-03-15' });

    // 5. Partially paid supplier bill FF-1 (120k TTC, 20k VAT, paid 60k in March -> 10k deductible).
    const { id: ff1 } = await op<{ id: string }>('bills.propose', achats, {
      clientEventId: randomUUID(),
      fileId: await registerDocFile(c),
      header: { supplierId: c.p.supplier, supplierRef: 'FF-G14-1', invoiceDate: '2026-03-03', totalCentimes: 120_000, vatCentimes: 20_000 },
      lines: [{ description: 'Achat 20%', lineTotalCentimes: 120_000, vatCentimes: 20_000, vatRateBp: 2000 }],
    });
    await op('bills.confirm', achats, { clientEventId: randomUUID(), billId: ff1 });
    await op('supplier_payments.record', fin, {
      clientEventId: randomUUID(),
      supplierId: c.p.supplier,
      method: 'transfer',
      amountCentimes: 60_000,
      paidOn: '2026-03-18',
      allocations: [{ documentId: ff1, amountCentimes: 60_000 }],
    });

    // 6. Unpaid supplier bill FF-2 (66k TTC, 6k VAT -> 0 deductible).
    const { id: ff2 } = await op<{ id: string }>('bills.propose', achats, {
      clientEventId: randomUUID(),
      fileId: await registerDocFile(c),
      header: { supplierId: c.p.supplier, supplierRef: 'FF-G14-2', invoiceDate: '2026-03-07', totalCentimes: 66_000, vatCentimes: 6_000 },
      lines: [{ description: 'Achat 10% impayé', lineTotalCentimes: 66_000, vatCentimes: 6_000, vatRateBp: 1000 }],
    });
    await op('bills.confirm', achats, { clientEventId: randomUUID(), billId: ff2 });

    // Verify vat.summary.settled across Feb, Mar, Apr.
    expect((await op<VatSummaryResp>('vat.summary', fin, { year: 2026, month: 2 })).settled).toEqual([]);
    expect((await op<VatSummaryResp>('vat.summary', fin, { year: 2026, month: 3 })).settled).toEqual([
      { side: 'collected', vatCentimes: 20_286 },
      { side: 'deductible', vatCentimes: 10_000 },
    ]);
    expect((await op<VatSummaryResp>('vat.summary', fin, { year: 2026, month: 4 })).settled).toEqual([{ side: 'collected', vatCentimes: 10_714 }]);

    // Verify ledger.vat_return (encaissement) for March 2026 to the exact centime per rate.
    const retMar = await op<VatReturnLine[]>('ledger.vat_return', fin, { year: 2026, period: 3 });
    expect(vatReturnLine(retMar, 'collected', 'sales', 2000)).toBe(17_429);
    expect(vatReturnLine(retMar, 'collected', 'sales', 1000)).toBe(2_857);
    expect(vatReturnTotal(retMar, 'collected')).toBe(20_286);
    expect(vatReturnTotal(retMar, 'deductible')).toBe(10_000);
    expect(vatReturnTotal(retMar, 'due')).toBe(10_286);
  });

  it('G15: supplier bills with CGI 2026 RAS withholding (100% & 75%) and 5 000 DH/day cash deduction cap', async () => {
    const c = await freshCompany('Golden G15 Supplier RAS', { includeVat: false, costBasis: 'ht' });
    const owner = tok(c, 'owner');
    const achats = tok(c, 'achats');
    const fin = tok(c, 'finance');

    await op('ledger.activate', owner, { clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: true });
    const { id: regId } = await op<{ id: string }>('cash.create_register', owner, { clientEventId: randomUUID(), name: 'Caisse G15' });
    await op('cash.move', owner, { clientEventId: randomUUID(), registerId: regId, kind: 'opening', amountCentimes: 5_000_000, occurredOn: '2026-01-01' });

    // Second supplier S2: INDIVIDUAL_SUPPLIER with valid ARF issued 2026-06-01 (valid on 2026-09-01).
    const { id: s2Id } = await op<{ id: string }>('suppliers.create', owner, {
      name: 'Prestataire Individuel G15',
      legal: { ice: '000000000015002', taxId: '87654321' },
    });
    await op('fiscal.set_supplier', owner, { id: s2Id, kind: 'INDIVIDUAL_SUPPLIER', arfIssuedOn: '2026-06-01' });

    // Bill A: EQUIPMENT_WORKS, no valid ARF -> 100% VAT RAS (20 000), net transfer 100 000.
    const { id: billA } = await op<{ id: string }>('bills.propose', achats, {
      clientEventId: randomUUID(),
      fileId: await registerDocFile(c),
      header: { supplierId: c.p.supplier, supplierRef: 'FF-RAS-100', invoiceDate: '2026-09-01', totalCentimes: 120_000, vatCentimes: 20_000 },
      lines: [{ description: 'Travaux équipement', lineTotalCentimes: 120_000, vatCentimes: 20_000, vatRateBp: 2000 }],
    });
    await op('fiscal.set_purchase_operation', achats, { id: billA, operation: 'EQUIPMENT_WORKS' });
    await op('bills.confirm', achats, { clientEventId: randomUUID(), billId: billA });

    // Wrong net (gross 120 000 instead of 100 000) is refused.
    expect(
      await callOp('supplier_payments.record', fin, {
        clientEventId: randomUUID(),
        supplierId: c.p.supplier,
        method: 'transfer',
        amountCentimes: 120_000,
        paidOn: '2026-09-01',
        allocations: [{ documentId: billA, amountCentimes: 120_000, fiscal: { grossCentimes: 120_000, certificateRef: 'RAS-SUP-100' } }],
      }),
    ).toMatchObject({ status: 400, body: { code: 'net_settlement_mismatch' } });

    await op('supplier_payments.record', fin, {
      clientEventId: randomUUID(),
      supplierId: c.p.supplier,
      method: 'transfer',
      amountCentimes: 100_000,
      paidOn: '2026-09-01',
      allocations: [{ documentId: billA, amountCentimes: 100_000, fiscal: { grossCentimes: 120_000, certificateRef: 'RAS-SUP-100' } }],
    });
    expect(await op('bills.get', fin, { billId: billA })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });

    const rasAccount = (await op<{ id: string; code: string }[]>('ledger.accounts', fin)).find((account) => account.code === '44581');
    expect(rasAccount).toBeDefined();
    const september = { from: '2026-09-01', to: '2026-09-30' };
    const postedRas = () => op<{ entryId: string; debitCentimes: string; creditCentimes: string }[]>('ledger.account_lines', fin, {
      accountId: rasAccount!.id, ...september,
    });
    const firstPosting = await postedRas();
    expect(firstPosting).toMatchObject([{ debitCentimes: '0', creditCentimes: '20000' }]);

    // Bill B: LISTED_SERVICE from INDIVIDUAL_SUPPLIER with valid ARF -> 75% VAT RAS (75 000), net transfer 525 000.
    const { id: billB } = await op<{ id: string }>('bills.propose', achats, {
      clientEventId: randomUUID(),
      fileId: await registerDocFile(c),
      header: { supplierId: s2Id, supplierRef: 'FF-RAS-75', invoiceDate: '2026-09-01', totalCentimes: 600_000, vatCentimes: 100_000 },
      lines: [{ description: 'Honoraires prestation', lineTotalCentimes: 600_000, vatCentimes: 100_000, vatRateBp: 2000 }],
    });
    await op('fiscal.set_purchase_operation', achats, { id: billB, operation: 'LISTED_SERVICE' });
    await op('bills.confirm', achats, { clientEventId: randomUUID(), billId: billB });
    expect(await callOp('supplier_payments.record', fin, {
      clientEventId: randomUUID(), supplierId: s2Id, method: 'transfer', amountCentimes: 600_000, paidOn: '2026-09-01',
      allocations: [{ documentId: billB, amountCentimes: 600_000, fiscal: { grossCentimes: 600_000, certificateRef: 'RAS-SUP-75' } }],
    })).toMatchObject({ status: 400, body: { code: 'net_settlement_mismatch' } });
    expect(await op('bills.get', fin, { billId: billB })).toMatchObject({ openCentimes: 600_000 });
    await op('supplier_payments.record', fin, {
      clientEventId: randomUUID(),
      supplierId: s2Id,
      method: 'transfer',
      amountCentimes: 525_000,
      paidOn: '2026-09-01',
      allocations: [{ documentId: billB, amountCentimes: 525_000, fiscal: { grossCentimes: 600_000, certificateRef: 'RAS-SUP-75' } }],
    });
    expect(await op('bills.get', fin, { billId: billB })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });

    const postings = await postedRas();
    expect(postings).toHaveLength(2);
    expect(postings.filter((line) => line.entryId !== firstPosting[0]!.entryId)).toMatchObject([{ debitCentimes: '0', creditCentimes: '75000' }]);
    const trial = await op<{ accountCode: string; closingDebit: string; closingCredit: string }[]>('ledger.trial_balance', fin, september);
    expect(trial.find((row) => row.accountCode === '44581')).toMatchObject({ closingDebit: '0', closingCredit: '95000' });

    // Bill C: GOODS 600 000 TTC paid cash -> exceeds 500 000 c/day cap: recovered 83 333, lost 16 667.
    const { id: billC } = await op<{ id: string }>('bills.propose', achats, {
      clientEventId: randomUUID(),
      fileId: await registerDocFile(c),
      header: { supplierId: c.p.supplier, supplierRef: 'FF-CASH-CAP', invoiceDate: '2026-09-01', totalCentimes: 600_000, vatCentimes: 100_000 },
      lines: [{ description: 'Marchandises', lineTotalCentimes: 600_000, vatCentimes: 100_000, vatRateBp: 2000 }],
      // said here: left out, the bill takes the nature of this supplier's last confirmed bill (A: works) (1614)
      fiscalOperation: 'GOODS',
    });
    await op('bills.confirm', achats, { clientEventId: randomUUID(), billId: billC });
    await op('supplier_payments.record', fin, {
      clientEventId: randomUUID(),
      supplierId: c.p.supplier,
      method: 'cash',
      amountCentimes: 600_000,
      paidOn: '2026-09-01',
      cashRegisterId: regId,
      allocations: [{ documentId: billC, amountCentimes: 600_000 }],
    });

    const retSep = await op<VatReturnLine[]>('ledger.vat_return', fin, { year: 2026, period: 9 });
    expect(vatReturnTotal(retSep, 'deductible')).toBe(203_333);
    expect(vatReturnTotal(retSep, 'lost')).toBe(16_667);

    const checks = await op<{ code: string; diffCentimes: string; blocking: boolean }[]>('ledger.checks', owner, { asOf: '2026-09-30' });
    expect(checks.filter((k) => k.blocking && k.diffCentimes !== '0')).toEqual([]);
  });

  describe('G16: customer invoice CGI 2026 RAS withholding & customer statement reconciliation', () => {
    let c: InvoicingCo;
    let invId = '';
    let closingCentimes: number;

    beforeAll(async () => {
      c = await freshCompany('Golden G16 Customer RAS', { includeVat: false, costBasis: 'ht' });
      const owner = tok(c, 'owner');
      const fin = tok(c, 'finance');
      await op('ledger.activate', owner, { clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: true });
      const inv = await createAndPostInvoice(c, [{ description: 'Travaux RAS client', qty: 1, unitPriceCentimes: 1_000_000, vatRateBp: 2000 }], {
        invoiceDate: '2026-09-01',
        fiscalOperation: 'EQUIPMENT_WORKS',
      });
      invId = inv.id;
      await op('payments.record', fin, {
        clientEventId: randomUUID(),
        customerId: c.p.customer,
        method: 'transfer',
        amountCentimes: 1_000_000,
        paidOn: '2026-09-05',
        allocations: [{ documentId: invId, amountCentimes: 1_000_000, fiscal: { grossCentimes: 1_200_000, certificateRef: 'RAS-CLI-2026-01' } }],
      });

      const statement = await op<StatementResp>('customers.statement', tok(c, 'finance'), {
        customerId: c.p.customer, from: '2026-09-01', to: '2026-09-30',
      });
      closingCentimes = statement.closingCentimes;
    });

    it('G16a: open invoice balance, aging, credit exposure, and VAT return all reconcile to 0 due', async () => {
      const fin = tok(c, 'finance');
      expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: invId })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
      expect((await op<AgingRow[]>('receivables.aging', fin, { asOf: '2026-09-30' })).find((r) => r.partnerId === c.p.customer)?.totalOpenCentimes ?? 0).toBe(0);
      expect(await op('customers.exposure', fin, { customerId: c.p.customer })).toMatchObject({ invoicesOpenCentimes: 0, receivableCentimes: 0 });

      const ret = await op<VatReturnLine[]>('ledger.vat_return', fin, { year: 2026, period: 9 });
      expect(vatReturnTotal(ret, 'collected')).toBe(200_000);
      expect(vatReturnTotal(ret, 'withheld')).toBe(200_000);
      expect(vatReturnTotal(ret, 'due')).toBe(0);
    });

    // #95 fixed by PR #173 (migration 0900_customer_statement_ras): the statement adds a 'ras' credit line, so it closes at 0.
    it('G16b (#95): customers.statement reconciles to closingCentimes = 0 after certified RAS withholding', () => {
      expect(closingCentimes).toBe(0);
    });
  });

  describe('G17: BTP décompte with retenue de garantie (10%, 7% cap), held and released', () => {
    let c: InvoicingCo;
    let contractId = '';
    let outstandingCentimes: number;
    let heldAfterRelease: number;

    beforeAll(async () => {
      c = await freshCompany('Golden G17 BTP Retenue', { includeVat: false, costBasis: 'ht', publicBuyer: true });
      const owner = tok(c, 'owner');
      const ventes = tok(c, 'ventes');
      const checker = tok(c, 'checker');
      const fin = tok(c, 'finance');

      contractId = (
        await op<{ id: string }>('contracts.create', ventes, {
          clientEventId: randomUUID(),
          number: 'M-G17',
          object: 'Construction mur soutènement (test)',
          nature: 'travaux',
          clientKind: 'public',
          customerId: c.p.customer,
          approvalNotifiedOn: '2026-01-05',
          executionDays: 90,
          lines: [
            { kind: 'section', designation: 'Lot 1 — Gros œuvre' },
            { kind: 'prix', priceNo: '1', designation: 'Terrassement', unit: 'm3', quantity: 1000, unitPriceCentimes: 5_000, vatRateBp: 2000 },
            { kind: 'prix', priceNo: '2', designation: 'Béton', unit: 'm3', quantity: 200, unitPriceCentimes: 120_000, vatRateBp: 2000 },
          ],
        })
      ).id;

      const { checkId: termsChk } = await op<{ checkId: string }>('contracts.request_terms_check', ventes, { contractId });
      await op('checks.decide', checker, { checkId: termsChk, approve: true });

      const lines = await op<{ id: string; priceNo: string | null }[]>('contract_lines.list', ventes, { contractId });
      const l1 = lines.find((l) => l.priceNo === '1')!.id;
      const l2 = lines.find((l) => l.priceNo === '2')!.id;

      // Décompte n°1: L1 400, L2 50 -> HT 8 000 000, VAT 1 600 000, TTC 9 600 000, retenue 960 000, net 8 640 000.
      const { id: d1Id } = await op<{ id: string }>('decomptes.create', ventes, {
        clientEventId: randomUUID(),
        contractId,
        kind: 'provisoire',
        periodTo: '2026-02-28',
      });
      await op('decomptes.save', ventes, {
        decompteId: d1Id,
        fields: { penaltyDaysOurs: 0 },
        lines: [
          { priceLineId: l1, qtyCumOurs: 400 },
          { priceLineId: l2, qtyCumOurs: 50 },
        ],
      });
      await op('decomptes.propose', ventes, { decompteId: d1Id });
      await op('decomptes.record_approved', ventes, { decompteId: d1Id, approvedOn: '2026-03-10', buyerNetCumCentimes: 8_640_000 });
      const { checkId: d1Chk } = await op<{ checkId: string }>('decomptes.request_check', ventes, { decompteId: d1Id });
      await op('checks.decide', checker, { checkId: d1Chk, approve: true });
      const { invoiceId: inv1Id } = await op<{ invoiceId: string }>('decomptes.create_invoice', owner, {
        clientEventId: randomUUID(),
        decompteId: d1Id,
        invoiceDate: '2026-03-15',
      });
      const { checkId: inv1Chk } = await op<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: inv1Id });
      await op('checks.decide', checker, { checkId: inv1Chk, approve: true });
      await op('invoices.post', ventes, { invoiceId: inv1Id });

      // Pay D1 net (8 640 000 c).
      await op('payments.record', fin, {
        clientEventId: randomUUID(),
        customerId: c.p.customer,
        method: 'transfer',
        amountCentimes: 8_640_000,
        paidOn: '2026-04-01',
        allocations: [{ documentId: inv1Id, amountCentimes: 8_640_000 }],
      });

      // Décompte n°2: L1 1000, L2 150 -> cum TTC 27 600 000, retenue CAPPED at 7% = 2 436 000 (period 1 476 000), period net 16 524 000.
      const { id: d2Id } = await op<{ id: string }>('decomptes.create', ventes, {
        clientEventId: randomUUID(),
        contractId,
        kind: 'provisoire',
        periodTo: '2026-03-31',
      });
      await op('decomptes.save', ventes, {
        decompteId: d2Id,
        fields: { penaltyDaysOurs: 0 },
        lines: [
          { priceLineId: l1, qtyCumOurs: 1000 },
          { priceLineId: l2, qtyCumOurs: 150 },
        ],
      });
      await op('decomptes.propose', ventes, { decompteId: d2Id });
      const d2View = await op<{ retenueCapReached: boolean; ours: { cumulative: { retenue: number; net: number }; period: { retenue: number; net: number } } }>(
        'decomptes.get',
        ventes,
        { decompteId: d2Id },
      );
      expect(d2View.retenueCapReached).toBe(true);
      expect([d2View.ours.cumulative.retenue, d2View.ours.cumulative.net, d2View.ours.period.retenue, d2View.ours.period.net]).toEqual([
        2_436_000, 25_164_000, 1_476_000, 16_524_000,
      ]);

      await op('decomptes.record_approved', ventes, { decompteId: d2Id, approvedOn: '2026-04-10', buyerNetCumCentimes: 25_164_000 });
      const { checkId: d2Chk } = await op<{ checkId: string }>('decomptes.request_check', ventes, { decompteId: d2Id });
      await op('checks.decide', checker, { checkId: d2Chk, approve: true });
      const { invoiceId: inv2Id } = await op<{ invoiceId: string }>('decomptes.create_invoice', owner, {
        clientEventId: randomUUID(),
        decompteId: d2Id,
        invoiceDate: '2026-04-15',
      });
      await op('invoices.post', ventes, { invoiceId: inv2Id });

      const beforeHb = await op<{ rows: { id: string; decompteNumber: number; amountCentimes: number; releasedOn: string | null }[]; openCentimes: number }>(
        'holdbacks.list',
        owner,
        { contractId, state: 'open' },
      );
      expect(beforeHb.openCentimes).toBe(2_436_000);
      const hb1Id = beforeHb.rows.find((r) => r.decompteNumber === 1)!.id;

      const beforeDossier = await op<{
        billing: { billedHtCentimes: number; billedTtcCentimes: number; paidCentimes: number; outstandingCentimes: number };
        blocked: { retenueHeldCentimes: number };
      }>('contracts.dossier', owner, { contractId });
      expect(beforeDossier.billing).toMatchObject({
        billedHtCentimes: 23_000_000,
        billedTtcCentimes: 27_600_000,
        paidCentimes: 8_640_000,
        outstandingCentimes: 16_524_000,
      });
      expect(beforeDossier.blocked.retenueHeldCentimes).toBe(2_436_000);

      // Release D1 retenue (960 000 c).
      await op('contracts.holdback_release', owner, { clientEventId: randomUUID(), holdbackId: hb1Id, releasedOn: '2026-04-20' });

      const afterOpen = await op<{ rows: { decompteNumber: number; amountCentimes: number }[]; openCentimes: number }>('holdbacks.list', owner, {
        contractId,
        state: 'open',
      });
      expect(afterOpen.openCentimes).toBe(1_476_000);
      expect(afterOpen.rows.map((r) => [r.decompteNumber, r.amountCentimes])).toEqual([[2, 1_476_000]]);

      const released = await op<{ rows: { id: string; releasedOn: string | null; amountCentimes: number }[] }>('holdbacks.list', owner, {
        contractId,
        state: 'released',
      });
      expect(released.rows).toEqual([expect.objectContaining({ id: hb1Id, amountCentimes: 960_000, releasedOn: '2026-04-20' })]);

      const afterDossier = await op<{
        billing: { outstandingCentimes: number }; blocked: { retenueHeldCentimes: number };
      }>('contracts.dossier', owner, { contractId });
      heldAfterRelease = afterDossier.blocked.retenueHeldCentimes;
      outstandingCentimes = afterDossier.billing.outstandingCentimes;
    });

    it('G17a: releasing D1 leaves exactly 1 476 000 c held from the 2 436 000 c cap', () => {
      expect(heldAfterRelease).toBe(1_476_000);
    });

    // #103 fixed by PR #265 (migrations 1140/1141): app.contract_dossier subtracts only retenue still held, so the released unpaid 960 000 c stays owed.
    it('G17b (#103): contracts.dossier includes released unpaid retenue (960 000 c) in billing.outstandingCentimes', () => {
      expect(outstandingCentimes).toBe(17_484_000);
    });
  });

  it('G18: penny-stress multi-line invoices — 30-line HT (+5c / -6c shifts) and 15-line TTC (-7c shift)', async () => {
    const coHt = await freshCompany('Golden G18 Stress HT', { includeVat: false, costBasis: 'ht' });
    const coTtc = await freshCompany('Golden G18 Stress TTC', { includeVat: true, costBasis: 'ttc' });

    const lines30 = [
      ...Array.from({ length: 12 }, (_, i) => ({ description: `R20-${i + 1}`, qty: 1, unitPriceCentimes: 1002, vatRateBp: 2000 })),
      ...Array.from({ length: 12 }, (_, i) => ({ description: `R10-${i + 1}`, qty: 1, unitPriceCentimes: 105, vatRateBp: 1000 })),
      ...Array.from({ length: 6 }, (_, i) => ({ description: `R0-${i + 1}`, qty: 1, unitPriceCentimes: 333, vatRateBp: 0 })),
    ];
    const invHt = await createAndPostInvoice(coHt, lines30, { invoiceDate: '2026-02-20', zeroRateRef: 'EXP-G18' });

    expect(invHt.lines).toHaveLength(30);
    expect([invHt.htCentimes, invHt.vatCentimes, invHt.ttcCentimes]).toEqual([15_282, 2_531, 17_813]);
    expect(invHt.lines.reduce((s, l) => s + l.htCentimes, 0)).toBe(invHt.htCentimes);
    expect(invHt.lines.reduce((s, l) => s + l.vatCentimes, 0)).toBe(invHt.vatCentimes);
    expect(invHt.lines.reduce((s, l) => s + l.ttcCentimes, 0)).toBe(invHt.ttcCentimes);
    // Exact distribution of +5 c across 20% lines 1..5 and -6 c across 10% lines 13..18.
    expect(invHt.lines.slice(0, 12).map((l) => l.vatCentimes)).toEqual([201, 201, 201, 201, 201, 200, 200, 200, 200, 200, 200, 200]);
    expect(invHt.lines.slice(12, 24).map((l) => l.vatCentimes)).toEqual([10, 10, 10, 10, 10, 10, 11, 11, 11, 11, 11, 11]);
    expect(invHt.lines.slice(24, 30).map((l) => l.vatCentimes)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(invHt.vatBreakdown).toEqual([
      { vatRateBp: 0, htCentimes: 1_998, vatCentimes: 0 },
      { vatRateBp: 1000, htCentimes: 1_260, vatCentimes: 126 },
      { vatRateBp: 2000, htCentimes: 12_024, vatCentimes: 2_405 },
    ]);

    // 15-line TTC penny-stress invoice: 15 x 0.03 TTC @ 20% -> HT 37, VAT 8, TTC 45.
    const lines15 = Array.from({ length: 15 }, (_, i) => ({ description: `T-${i + 1}`, qty: 1, unitPriceCentimes: 3, vatRateBp: 2000 }));
    const invTtc = await createAndPostInvoice(coTtc, lines15, { invoiceDate: '2026-02-20' });
    expect([invTtc.htCentimes, invTtc.vatCentimes, invTtc.ttcCentimes]).toEqual([37, 8, 45]);
    expect(invTtc.lines.map((l) => l.vatCentimes)).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect(invTtc.lines.map((l) => l.htCentimes)).toEqual([3, 3, 3, 3, 3, 3, 3, 2, 2, 2, 2, 2, 2, 2, 2]);
  });

  it('G19: cash VAT eligibility accumulates per supplier over a day and a month', async () => {
    const c = await freshCompany('Golden G19 Cash Caps', { includeVat: false, costBasis: 'ht' });
    const owner = tok(c, 'owner');
    const achats = tok(c, 'achats');
    const fin = tok(c, 'finance');
    await op('ledger.activate', owner, { clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: true });
    const { id: registerId } = await op<{ id: string }>('cash.create_register', owner, { clientEventId: randomUUID(), name: 'Caisse G19' });
    await op('cash.move', owner, { clientEventId: randomUUID(), registerId, kind: 'opening', amountCentimes: 7_000_000, occurredOn: '2026-01-01' });

    async function payCashBill(ref: string, date: string, gross: number, vat: number) {
      const { id: billId } = await op<{ id: string }>('bills.propose', achats, {
        clientEventId: randomUUID(), fileId: await registerDocFile(c),
        header: { supplierId: c.p.supplier, supplierRef: ref, invoiceDate: date, totalCentimes: gross, vatCentimes: vat },
        lines: [{ description: 'Marchandises', lineTotalCentimes: gross, vatCentimes: vat, vatRateBp: 2000 }],
      });
      await op('bills.confirm', achats, { clientEventId: randomUUID(), billId });
      await op('supplier_payments.record', fin, {
        clientEventId: randomUUID(), supplierId: c.p.supplier, method: 'cash', paidOn: date,
        amountCentimes: gross, cashRegisterId: registerId, allocations: [{ documentId: billId, amountCentimes: gross }],
      });
    }

    async function vatTotals(period: number) {
      const rows = await op<VatReturnLine[]>('ledger.vat_return', fin, { year: 2026, period });
      return { deductible: vatReturnTotal(rows, 'deductible'), lost: vatReturnTotal(rows, 'lost') };
    }

    await payCashBill('G19-F1', '2026-02-05', 300_000, 50_000);
    expect(await vatTotals(2)).toEqual({ deductible: 50_000, lost: 0 });
    await payCashBill('G19-F2', '2026-02-05', 300_000, 50_000);
    expect(await vatTotals(2)).toEqual({ deductible: 83_333, lost: 16_667 });

    for (let day = 1; day <= 10; day++) {
      await payCashBill('G19-M' + day, '2026-03-' + String(day).padStart(2, '0'), 480_000, 80_000);
    }
    expect(await vatTotals(3)).toEqual({ deductible: 800_000, lost: 0 });
    await payCashBill('G19-M11', '2026-03-11', 300_000, 50_000);
    expect(await vatTotals(3)).toEqual({ deductible: 833_333, lost: 16_667 });
    await payCashBill('G19-M12', '2026-03-12', 60_000, 10_000);
    expect(await vatTotals(3)).toEqual({ deductible: 833_333, lost: 26_667 });
    await payCashBill('G19-A1', '2026-04-01', 60_000, 10_000);
    expect(await vatTotals(4)).toEqual({ deductible: 10_000, lost: 0 });
  });

  it('G20: a later credit note on a paid invoice creates customer credit and reverses collected cash-basis VAT; the refund takes the credit back to zero', async () => {
    const c = await freshCompany('Golden G20 Paid Invoice Credit', { includeVat: false, costBasis: 'ht' });
    const owner = tok(c, 'owner');
    const fin = tok(c, 'finance');
    const ventes = tok(c, 'ventes');
    await op('ledger.activate', owner, { clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: true });
    expect(await op('ledger.settings', fin)).toMatchObject({ vatRegime: 'encaissement', vatPeriod: 'monthly' });
    const invoice = await createAndPostInvoice(c, [{ description: 'Prestation', qty: 2, unitPriceCentimes: 50_000, vatRateBp: 2000 }], {
      invoiceDate: '2026-01-10',
    });
    expect([invoice.htCentimes, invoice.vatCentimes, invoice.ttcCentimes]).toEqual([100_000, 20_000, 120_000]);
    const beforePayment = await op<VatReturnLine[]>('ledger.vat_return', fin, { year: 2026, period: 1 });
    expect(vatReturnTotal(beforePayment, 'collected')).toBe(0);
    await op('payments.record', fin, {
      clientEventId: randomUUID(), customerId: c.p.customer, method: 'transfer', paidOn: '2026-01-15',
      amountCentimes: 120_000, allocations: [{ documentId: invoice.id, amountCentimes: 120_000 }],
    });
    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: invoice.id })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });

    const { id: creditNoteId } = await op<{ id: string }>('credit_notes.create', ventes, {
      clientEventId: randomUUID(), invoiceId: invoice.id, date: '2026-02-05', lines: [{ invoiceLineId: invoice.lines[0]!.lineId, qty: 1 }],
    });
    await op('credit_notes.post', ventes, { clientEventId: randomUUID(), creditNoteId });
    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: creditNoteId })).toMatchObject({
      kind: 'credit_note', status: 'posted', htCentimes: 50_000, vatCentimes: 10_000, ttcCentimes: 60_000,
    });
    const aging = await op<AgingRow[]>('receivables.aging', fin, { asOf: '2026-02-28' });
    expect(aging.find((row) => row.partnerId === c.p.customer)).toMatchObject({ totalOpenCentimes: 0, unallocatedCentimes: 0, creditCentimes: 60_000 });
    const statement = await op<StatementResp>('customers.statement', fin, { customerId: c.p.customer, from: '2026-02-01', to: '2026-02-28' });
    expect(statement).toMatchObject({ openingCentimes: 0, closingCentimes: -60_000, lines: [{ documentId: creditNoteId, creditCentimes: 60_000 }] });

    const jan = await op<VatReturnLine[]>('ledger.vat_return', fin, { year: 2026, period: 1 });
    const feb = await op<VatReturnLine[]>('ledger.vat_return', fin, { year: 2026, period: 2 });
    expect(vatReturnTotal(jan, 'collected')).toBe(20_000);
    const febSummary = await op<VatSummaryResp>('vat.summary', fin, { year: 2026, month: 2 });
    expect(febSummary.lines).toEqual([{ side: 'collected', source: 'credit_note', vatRateBp: 2000, baseHtCentimes: -50_000, vatCentimes: -10_000 }]);
    expect(febSummary.settled).toEqual([{ side: 'collected', vatCentimes: -10_000 }]);
    expect(vatReturnTotal(feb, 'collected')).toBe(-10_000);

    // 1601: that credit is given back on February 10, by bank transfer: nothing left owed to the customer, no VAT figure moves
    const refund = (amountCentimes: number) => callOp('customer_refunds.record', fin, {
      clientEventId: randomUUID(), customerId: c.p.customer, creditNoteId, method: 'transfer', amountCentimes, refundedOn: '2026-02-10',
    });
    expect((await refund(60_000)).status).toBe(200);
    expect((await refund(1)).body.code).toBe('refund_above_credit');
    expect((await op<AgingRow[]>('receivables.aging', fin, { asOf: '2026-02-28' })).find((row) => row.partnerId === c.p.customer)).toBeUndefined();
    expect(await op<StatementResp>('customers.statement', fin, { customerId: c.p.customer, from: '2026-02-01', to: '2026-02-28' })).toMatchObject({
      openingCentimes: 0, closingCentimes: 0, lines: [{ documentId: creditNoteId, creditCentimes: 60_000 }, { kind: 'refund', debitCentimes: 60_000 }],
    });
    expect(vatReturnTotal(await op<VatReturnLine[]>('ledger.vat_return', fin, { year: 2026, period: 1 }), 'collected')).toBe(20_000);
    expect(vatReturnTotal(await op<VatReturnLine[]>('ledger.vat_return', fin, { year: 2026, period: 2 }), 'collected')).toBe(-10_000);
    expect((await op<VatSummaryResp>('vat.summary', fin, { year: 2026, month: 2 })).settled).toEqual([{ side: 'collected', vatCentimes: -10_000 }]);
  });

  it('G21: overdue receivables use each due date and only the unpaid balance at every bucket boundary', async () => {
    const c = await freshCompany('Golden G21 Aging Boundaries', { includeVat: false, costBasis: 'ht' });
    const fin = tok(c, 'finance');
    const dueDatesAndPrices = [
      { dueDate: '2026-06-30', ht: 10_000 }, { dueDate: '2026-05-31', ht: 20_000 }, { dueDate: '2026-05-01', ht: 30_000 },
      { dueDate: '2026-04-01', ht: 40_000 }, { dueDate: '2026-03-31', ht: 50_000 },
    ];
    const invoices: InvoiceDetail[] = [];
    for (const { dueDate, ht } of dueDatesAndPrices) {
      invoices.push(await createAndPostInvoice(c, [{ description: 'Prestation', qty: 1, unitPriceCentimes: ht, vatRateBp: 2000 }], {
        invoiceDate: '2026-02-15', dueDate,
      }));
    }
    expect(invoices.map((invoice) => invoice.ttcCentimes)).toEqual([12_000, 24_000, 36_000, 48_000, 60_000]);
    const partial = invoices[2]!;
    await op('payments.record', fin, {
      clientEventId: randomUUID(), customerId: c.p.customer, method: 'transfer', paidOn: '2026-06-20',
      amountCentimes: 6_000, allocations: [{ documentId: partial.id, amountCentimes: 6_000 }],
    });
    expect(await op<InvoiceDetail>('invoices.get', fin, { invoiceId: partial.id })).toMatchObject({ openCentimes: 30_000, paymentState: 'partial' });

    const june = await op<AgingRow[]>('receivables.aging', fin, { asOf: '2026-06-30' });
    expect(june.find((row) => row.partnerId === c.p.customer)).toMatchObject({
      notDueCentimes: 12_000, d1To30Centimes: 24_000, d31To60Centimes: 30_000, d61To90Centimes: 48_000, d90PlusCentimes: 60_000, totalOpenCentimes: 174_000,
    });
    const july = await op<AgingRow[]>('receivables.aging', fin, { asOf: '2026-07-01' });
    expect(july.find((row) => row.partnerId === c.p.customer)).toMatchObject({
      notDueCentimes: 0, d1To30Centimes: 12_000, d31To60Centimes: 24_000, d61To90Centimes: 30_000, d90PlusCentimes: 108_000, totalOpenCentimes: 174_000,
    });
  });
});
