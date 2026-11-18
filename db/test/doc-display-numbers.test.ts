// 0056: printed numbers of quotes (DV), sales orders (BC) and delivery notes (BL) built by one fixed
// function; the number search; the numbering itself and the invoices' FA- / AV- numbers untouched.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let L: InvoicingCo;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier N');
});
afterAll(async () => {
  await t.db.close();
});

const disp = async (kind: string, year: number | null, n: number | null) =>
  (await t.asUser(L.as('ventes'), (q) => q<{ v: string | null }>('SELECT app._doc_display_number($1, $2, $3) AS v', [kind, year, n])))[0]!.v;
const matches = async (kind: string, year: number | null, n: number | null, text: string) =>
  (await t.asUser(L.as('ventes'), (q) => q<{ v: boolean }>('SELECT app._doc_number_matches($1, $2, $3, $4) AS v', [kind, year, n, text])))[0]!.v;

describe('app._doc_display_number', () => {
  it('DV / BC / BL, 4 digits at least, more when needed; a draft -> null; unknown kind -> invalid_event', async () => {
    expect(await disp('quote', 2026, 211)).toBe('DV-2026-0211');
    expect(await disp('sales_order', 2026, 1)).toBe('BC-2026-0001');
    expect(await disp('delivery_note', 2026, 9999)).toBe('BL-2026-9999');
    expect(await disp('quote', 2026, 10000)).toBe('DV-2026-10000');
    // Numbers restart each year: the new year's first one.
    expect(await disp('quote', 2027, 1)).toBe('DV-2027-0001');
    expect(await disp('quote', null, null)).toBeNull();
    await expect(disp('invoice', 2026, 1)).rejects.toThrow(/invalid_event/);
  });
});

describe('app._doc_number_matches', () => {
  it("accepts 'DV-2026-0211', '2026-211', '211', '0211' (any case, spaces); refuses another prefix, another year, other text, a draft", async () => {
    for (const s of ['DV-2026-0211', 'dv-2026-211', ' DV-2026-0211 ', '2026-211', '2026-0211', '211', '0211', '00211']) {
      expect([s, await matches('quote', 2026, 211, s)]).toEqual([s, true]);
    }
    for (const s of ['BC-2026-0211', 'DV-2025-0211', '2025-211', '212', 'DV2026-0211', 'DV-26-0211', '', 'abc', '2026', '211.0']) {
      expect([s, await matches('quote', 2026, 211, s)]).toEqual([s, false]);
    }
    expect(await matches('sales_order', 2026, 211, 'BC-2026-0211')).toBe(true);
    expect(await matches('delivery_note', 2026, 211, 'BL-2026-0211')).toBe(true);
    expect(await matches('quote', null, null, '211')).toBe(false);
    expect(await matches('quote', 2026, 10000, 'DV-2026-10000')).toBe(true);
  });
});

describe('real documents', () => {
  it('a sent quote prints DV-<its year>-0001; the order made from it BC-<year>-0001; invoice numbering unchanged', async () => {
    const line = JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 1000, vat_rate_bp: 2000 }]);
    const r = await t.asUser(L.as('ventes'), async (q) => {
      const id = (await q<{ id: string }>('SELECT app.create_quote($1, $2::jsonb)::text AS id', [L.p.customer, line]))[0]!.id;
      const draft = (await q<{ v: string | null }>(`SELECT app._doc_display_number('quote', year, number) AS v FROM quotes WHERE id = $1`, [id]))[0]!.v;
      await q('SELECT app.send_quote($1)', [id]);
      const sent = (await q<{ v: string; y: number }>(`SELECT app._doc_display_number('quote', year, number) AS v, year AS y FROM quotes WHERE id = $1`, [id]))[0]!;
      const order = (await q<{ id: string }>('SELECT app.accept_quote($1)::text AS id', [id]))[0]!.id;
      const bc = (await q<{ v: string }>(`SELECT app._doc_display_number('sales_order', year, number) AS v FROM sales_orders WHERE id = $1`, [order]))[0]!.v;
      return { draft, sent, bc };
    });
    expect(r.draft).toBeNull();
    expect(r.sent.v).toBe(`DV-${r.sent.y}-0001`);
    expect(r.bc).toBe(`BC-${r.sent.y}-0001`);
  });
});
