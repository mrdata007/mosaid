import { randomUUID } from 'node:crypto';
import { invoicesCreate, ordersGet } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { prepareLines } from '../src/agent/tools/erp/lines.js';
import type { ReadOp } from '../src/agent/tools/erp/shared.js';

function line(unitPriceCentimes: number, vatRateBp = 2000) {
  return {
    orderLineId: randomUUID(), itemId: randomUUID(), unitId: randomUUID(), description: 'Article',
    unitPriceCentimes, vatRateBp, qty: '1.000', factorToBase: '1.000',
    toInvoiceLineQty: '1.000', toInvoiceQty: '1.000', invoicedLineQty: '0.000',
  };
}

async function draft(lines: ReturnType<typeof line>[], pricesIncludeVat = false) {
  const orderId = randomUUID();
  const read = (async (op, input) => {
    expect(op).toBe(ordersGet);
    expect(input).toEqual({ orderId });
    return {
      id: orderId, displayNumber: 'BC-2026-0001', status: 'open', customerId: randomUUID(),
      customerName: 'Atelier', pricesIncludeVat, lines,
    };
  }) as ReadOp;
  return prepareLines(read, 'fr', { kind: 'draftInvoice', input: { orderId } });
}

describe('invoice preparation from order lines', () => {
  it('bills six packs of twelve as six line units, not 72 base units', async () => {
    const packs = {
      ...line(1250), description: 'Lot de 12', qty: '8.000', factorToBase: '12.000',
      invoicedLineQty: '2.000', toInvoiceQty: '72.000', toInvoiceLineQty: '6.000',
    };
    const { payload, preview } = await draft([packs]);
    expect(payload).not.toHaveProperty('clientEventId');
    const invoice = invoicesCreate.input.parse({ ...payload, clientEventId: randomUUID() });
    expect(invoice.lines).toEqual([{
      salesOrderLineId: packs.orderLineId, itemId: packs.itemId, unitId: packs.unitId, description: 'Lot de 12',
      qty: 6, unitPriceCentimes: 1250, vatRateBp: 2000,
    }]);
    expect(preview.diff[0]?.after).toContain('× 6 ');
    expect(preview.amounts.map(a => a.centimes)).toEqual([7500, 1500, 9000]);
  });

  it.each([
    // Two 2-centime lines at 20% together contribute one centime of VAT.
    // The 10% line contributes another centime, including the HT half-centime tie.
    { inclusive: false, other: 5, totals: [9, 2, 11] },
    { inclusive: true, other: 6, totals: [8, 2, 10] },
  ])('rounds VAT once per rate with pricesIncludeVat=$inclusive', async ({ inclusive, other, totals }) => {
    const { preview } = await draft([line(2), line(other, 1000), line(2)], inclusive);
    expect(preview.amounts.map(a => a.centimes)).toEqual(totals);
  });

  it('rounds the discounted extended amount once even when the unit net is rounded', async () => {
    const discounted = {
      ...line(51), qty: '3.000', toInvoiceLineQty: '3.000', toInvoiceQty: '3.000',
      listPriceCentimes: 101, discountBp: 5000,
    };
    const { preview, payload } = await draft([discounted]);
    // 3 x 101 at 50% rounds to 152. Multiplying the rounded unit price would give 153.
    expect(preview.amounts.map(a => a.centimes)).toEqual([152, 30, 182]);
    expect(invoicesCreate.input.parse({ ...payload, clientEventId: randomUUID() }).lines[0]?.unitPriceCentimes).toBe(51);
  });

  it('accepts 40 billable lines and refuses 41 instead of hiding a line from approval', async () => {
    const forty = Array.from({ length: 40 }, () => line(100));
    const billed = { ...line(9999), toInvoiceLineQty: '0.000', toInvoiceQty: '0.000', invoicedLineQty: '1.000' };
    const { preview } = await draft([...forty, billed]);
    expect(preview.diff).toHaveLength(40);
    expect(preview.amounts.map(a => a.centimes)).toEqual([4000, 800, 4800]);
    await expect(draft([...forty, line(100)])).rejects.toMatchObject({ code: 'preview_too_large' });
  });
});

it.each(['customer', 'rule', 'item'])('requires catalogue provenance even at the same price (%s)', async source => {
  const customerId = randomUUID();
  const itemId = randomUUID();
  const unitId = randomUUID();
  const read = (async op => {
    switch (op.name) {
      case 'customers.get': return { id: customerId, active: true, name: 'Atlas' };
      case 'me.company': return { pricesIncludeVat: false };
      case 'items.list': return [{ id: itemId, code: 'S2', name: 'Table', active: true, baseUnitId: unitId }];
      case 'prices.for_line': return { lines: [{ itemId, unitId, qty: 2, priceCentimes: 6700, vatRateBp: 2000,
        source, listPriceCentimes: 6700, discountBp: null, priceRuleId: null }] };
      default: throw new Error(op.name);
    }
  }) as ReadOp;
  const result = prepareLines(read, 'fr', { kind: 'createQuote',
    input: { customerId, catalogueOnly: true, lines: [{ item: 'S2', quantity: 2 }] } });
  if (source === 'item') expect((await result).preview.summary).toContain('Prix du catalogue');
  else await expect(result).rejects.toThrow('price_required');
});
