// W3-A1 review S1 (0718): the UBL e-invoice of a discounted line stays arithmetically honest after GA-09.
// HT document: the line carries an allowance (gross price x qty - allowance = line HT, checked by the renderer).
// TTC document (lead decision): no allowance; PriceAmount = the HT unit price with up to 4 decimals = line HT / qty.
// Both go through GET /v1/invoices/:id/ubl (renderer checks + OASIS UBL 2.1 XSD) -> VALIDATED_LOCAL.
// Amounts are test values only.
import { randomUUID } from 'node:crypto';
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { invoiceToUbl, EinvoiceError, type EinvoiceInput } from '../src/einvoice/index.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let HT: InvoicingCo;
let TTC: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};

beforeAll(async () => {
  t = await createTestDb();
  HT = await seedInvoicing(t, 'Grossiste UBL HT');
  TTC = await seedInvoicing(t, 'Grossiste UBL TTC');
  await t.asUser(HT.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  await t.asUser(TTC.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(true)'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

const json = (x: unknown) => JSON.stringify(x);
const disc = (c: InvoicingCo, qty: number, list: number, bp: number) => ({
  item_id: c.chair, qty, unit_price_centimes: Math.round((list * (10000 - bp)) / 10000), list_price_centimes: list,
  discount_bp: bp, price_source: 'manual', vat_rate_bp: 2000,
});

/** A posted invoice typed from a new discounted order (same price and unit: the discount is kept, 0717). */
async function postedDiscounted(c: InvoicingCo, lines: ReturnType<typeof disc>[]): Promise<string> {
  const owner = c.as('owner');
  const order = (await t.asUser(owner, (q) => q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, json(lines)])))[0]!.v;
  const ols = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [order]));
  const inv = (await t.asUser(owner, (q) =>
    q<{ v: string }>('SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [
      c.p.customer,
      json(lines.map((l, i) => ({ item_id: l.item_id, qty: l.qty, unit_price_centimes: l.unit_price_centimes, vat_rate_bp: 2000, sales_order_line_id: ols[i]!.id }))),
      order,
    ]),
  ))[0]!.v;
  await approveInvoiceText(t, c, inv);
  await postInvoice(t, owner, inv);
  return inv;
}
const ubl = (c: InvoicingCo, id: string) => app.inject({ method: 'GET', url: `/v1/invoices/${id}/ubl`, headers: bearer(tok(c, 'ventes')) });
const blocks = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]!);
const first = (xml: string, tag: string) => blocks(xml, tag)[0] ?? null;

describe('0718 UBL of discounted lines', () => {
  it('HT document: 4 x 4,20 at 6 % -> price 4.20, allowance 1.01, line 15.79 (round(16,80) - 1,01); VALIDATED_LOCAL', async () => {
    // line 2: 2,5 x 3,33 at 6 % -> HT round(782,55) = 783; gross round(2,5 x 333) = round(832,5) = 833; allowance 50
    const inv = await postedDiscounted(HT, [disc(HT, 4, 420, 600), disc(HT, 2.5, 333, 600)]);
    const source = (await t.asUser(HT.as('ventes'), (q) => q<{ v: EinvoiceInput }>('SELECT app.invoice_ubl_source($1) AS v', [inv])))[0]!.v;
    expect(source.lines.map((l) => [l.htCentimes, l.lineDiscount, l.netUnitPriceHt])).toEqual([
      [1579, { grossUnitPriceCentimes: 420, amountCentimes: 101 }, null],
      [783, { grossUnitPriceCentimes: 333, amountCentimes: 50 }, null],
    ]);
    const r = await ubl(HT, inv);
    expect(r.statusCode).toBe(200);
    expect(r.headers['x-clearance-status']).toBe('VALIDATED_LOCAL');
    const lines = blocks(r.body, 'cac:InvoiceLine');
    expect(lines.map((l) => [first(l, 'cbc:LineExtensionAmount'), first(first(l, 'cac:AllowanceCharge') ?? '', 'cbc:Amount'), first(l, 'cbc:PriceAmount')])).toEqual([
      ['15.79', '1.01', '4.20'],
      ['7.83', '0.50', '3.33'],
    ]);
  });

  it('TTC document: no allowance; PriceAmount = line HT / qty with 4 decimals (3 x 4,20 TTC at 7 %: HT 9,77 -> 3.2567); VALIDATED_LOCAL', async () => {
    // TTC round(3 x 420 x 0,93) = round(1171,8) = 1172; VAT round(1172 x 2000 / 12000) = round(195,33) = 195; HT 977
    const inv = await postedDiscounted(TTC, [disc(TTC, 3, 420, 700)]);
    const source = (await t.asUser(TTC.as('ventes'), (q) => q<{ v: EinvoiceInput }>('SELECT app.invoice_ubl_source($1) AS v', [inv])))[0]!.v;
    expect(source.lines.map((l) => [l.htCentimes, l.ttcCentimes, l.lineDiscount, l.netUnitPriceHt])).toEqual([[977, 1172, null, '3.2567']]);
    const r = await ubl(TTC, inv);
    expect(r.statusCode).toBe(200);
    expect(r.headers['x-clearance-status']).toBe('VALIDATED_LOCAL');
    const [l] = blocks(r.body, 'cac:InvoiceLine');
    expect(first(l!, 'cbc:LineExtensionAmount')).toBe('9.77');
    expect(first(l!, 'cbc:PriceAmount')).toBe('3.2567');
    expect(first(l!, 'cac:AllowanceCharge')).toBeNull();
  });

  it('the renderer refuses a TTC net price that is not exactly round(line HT / qty, 4), and one combined with an allowance', async () => {
    const inv = await postedDiscounted(TTC, [disc(TTC, 3, 420, 700)]);
    const source = (await t.asUser(TTC.as('ventes'), (q) => q<{ v: EinvoiceInput }>('SELECT app.invoice_ubl_source($1) AS v', [inv])))[0]!.v;
    expect(() => invoiceToUbl(source)).not.toThrow();
    const withPrice = (p: string, extra: object = {}) => ({ ...source, lines: [{ ...source.lines[0]!, netUnitPriceHt: p, ...extra }] });
    for (const bad of ['3.2566', '3.2568', '3.25667', '3,2567', '-3.2567']) {
      expect(() => invoiceToUbl(withPrice(bad)), bad).toThrow(EinvoiceError);
    }
    expect(() => invoiceToUbl(withPrice('3.2567', { lineDiscount: { grossUnitPriceCentimes: 420, amountCentimes: 1 } }))).toThrow(EinvoiceError);
    expect(() => invoiceToUbl(withPrice('3.2567'))).not.toThrow();
  });

  it('an HT line without a discount reads as before (no allowance, no net price); a fresh invoice id is unknown -> 404', async () => {
    const owner = HT.as('owner');
    const inv = (await t.asUser(owner, (q) =>
      q<{ v: string }>('SELECT app.create_invoice($1, $2::jsonb)::text AS v', [HT.p.customer, json([{ description: 'Pose', qty: 2, unit_price_centimes: 333, vat_rate_bp: 2000 }])]),
    ))[0]!.v;
    await approveInvoiceText(t, HT, inv);
    await postInvoice(t, owner, inv);
    const r = await ubl(HT, inv);
    expect(r.statusCode).toBe(200);
    const [l] = blocks(r.body, 'cac:InvoiceLine');
    expect([first(l!, 'cbc:LineExtensionAmount'), first(l!, 'cbc:PriceAmount'), first(l!, 'cac:AllowanceCharge')]).toEqual(['6.66', '3.33', null]);
    expect((await ubl(HT, randomUUID())).statusCode).toBe(404);
  });
});
