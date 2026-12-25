// The totals of the confirmation window before a draft is saved, held to the figures the database really saved for the same edits:
// contract/test/invoice-draft-totals.json, made and checked by db/test/invoice-draft-totals.test.ts.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { invoicesGet, OpOutput } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { moneyInput, qtyInput } from '../../../views/form/parse';
import { editedTotals, typedLinesOf, type TypedLine } from '../factures.draft';

type Invoice = NonNullable<OpOutput<typeof invoicesGet>>;
type SavedLine = [string, number, number, 0 | 1, 0 | 1, number | null, number | null];
interface Case { kind: string; ttc: boolean; order: boolean; before: { totals: number[]; lines: SavedLine[] }; edit: [string, number, number, 0 | 1][]; saved: number[] }

const CASES = JSON.parse(readFileSync(join(process.cwd(), '..', 'contract', 'test', 'invoice-draft-totals.json'), 'utf8')) as Case[];
const TYPED = { qty: qtyInput, price: moneyInput };
const ID = '00000000-0000-4000-8000-000000000001';

const recOf = (c: Case): Invoice => ({
  kind: 'invoice', status: 'draft', salesOrderId: c.order ? ID : null, pricesIncludeVat: c.ttc, deductions: [],
  htCentimes: c.before.totals[0], vatCentimes: c.before.totals[1], ttcCentimes: c.before.totals[2],
  lines: c.before.lines.map(([qty, unitPriceCentimes, vatRateBp, order, deducts, listPriceCentimes, discountBp]) => ({
    itemId: null, unitId: null, description: 'Pose', qty, unitPriceCentimes, vatRateBp, listPriceCentimes, discountBp,
    salesOrderLineId: order ? ID : null, deliveryNoteLineId: null, deductsInvoiceId: deducts ? ID : null,
  })),
}) as unknown as Invoice;
const typed = (c: Case): TypedLine[] => c.edit.map(([qty, price, rate, order]) => ({
  itemId: null, unitId: null, description: 'Pose', qty: qtyInput(qty), price: moneyInput(price), vatRateBp: String(rate), salesOrderLineId: order ? ID : null,
}));
const shown = (rec: Invoice, now: TypedLine[]) => {
  const r = editedTotals(rec, typedLinesOf(rec, TYPED), now);
  return r && [r.htCentimes, r.vatCentimes, r.ttcCentimes];
};

describe('the totals shown before a draft is saved', () => {
  it('are the ones the database saves, to the centime, or are not shown', () => {
    const count: Record<string, { shown: number; hidden: number }> = {};
    for (const c of CASES) {
      const got = shown(recOf(c), typed(c));
      const n = (count[c.kind] ??= { shown: 0, hidden: 0 });
      n[got ? 'shown' : 'hidden'] += 1;
      if (got) expect(got, JSON.stringify(c)).toEqual(c.saved);
    }
    // nothing is promised on an invoice of an order; a plain draft keeps its new totals
    for (const kind of ['deposit', 'discount', 'order']) expect(count[kind]).toEqual({ shown: 0, hidden: CASES.filter((c) => c.kind === kind).length });
    expect(count.free!.shown).toBeGreaterThan(count.free!.hidden * 2);
    expect(count['by line']!.shown).toBeGreaterThan(0);
  });

  it('are not shown as soon as the database works something out itself, or when a line cannot be saved', () => {
    const c = CASES.find((x) => x.kind === 'free' && shown(recOf(x), typed(x)))!;
    const [rec, now] = [recOf(c), typed(c)];
    const line = (patch: object) => ({ ...rec, lines: [{ ...rec.lines[0]!, ...patch }, ...rec.lines.slice(1)] }) as Invoice;
    for (const other of [
      { ...rec, salesOrderId: ID }, { ...rec, isDeposit: true }, { ...rec, kind: 'credit_note' as const }, { ...rec, status: 'posted' as const },
      { ...rec, deductions: [{ invoiceId: ID }] } as unknown as Invoice, { ...rec, ttcCentimes: rec.ttcCentimes + 1 },
      line({ salesOrderLineId: ID }), line({ deliveryNoteLineId: ID }), line({ discountBp: 500, listPriceCentimes: 1000 }), line({ deductsInvoiceId: ID }),
    ]) expect(shown(other, now)).toBeNull();
    for (const patch of [{ salesOrderLineId: ID }, { description: '' }, { qty: '' }, { price: '12.500' }, { vatRateBp: null }]) {
      expect(shown(rec, [{ ...now[0]!, ...patch }, ...now.slice(1)])).toBeNull();
    }
    expect(shown(rec, [])).toBeNull();
  });
});
