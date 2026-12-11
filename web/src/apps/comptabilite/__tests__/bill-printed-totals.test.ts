// UI sweep B (F010): on a supplier bill the "Total TTC (imprimé)" and "TVA (imprimée)" boxes follow the lines until the
// person types a figure of their own. Before, a total saved from lines without a rate (HT = TTC) stayed at that figure
// when the 20 % rate was chosen next, and the bill was flagged "le total TTC ou la TVA saisis ne correspondent pas".
// All figures are integer centimes (parseMoney / moneyInput / computeLineVat); nothing here uses floats.
import { describe, expect, it } from 'vitest';
import { BILL_FORM, billBanner, billDraft, billHeaderInput, billLinesInput, billLinesUnchanged, billPrintedTotal, billPrintedVat, computeLineVat, type Bill, type BillDraft, type BillLine } from '../fournisseurs';

const SUPPLIER = '70000000-0000-4000-8000-000000000002';

const line = (patch: Partial<BillLine>): BillLine => ({ key: 'k', description: 'Fourniture', qty: '1', total: '3000,00', vatRateBp: null, vat: '', ...patch });

function draft(patch: Partial<BillDraft> = {}): BillDraft {
  return { ...billDraft(null, () => 'seed'), supplier: { value: SUPPLIER, label: 'F' }, invoiceDate: '2026-12-10', ...patch };
}

describe('F010 printed total follows the lines', () => {
  it('a new bill: HT typed, then the 20 % rate chosen: the total goes from 3000,00 to 3600,00 and the VAT to 600,00', () => {
    const noRate = draft({ lines: [line({})] });
    expect(billPrintedTotal(noRate)).toBe('3000,00');
    expect(billPrintedVat(noRate)).toBe('');
    // what the rate column's setter makes of the line: vat = computeLineVat(HT, rate)
    const withRate = draft({ lines: [line({ vatRateBp: '2000', vat: '600,00' })] });
    expect(billPrintedTotal(withRate)).toBe('3600,00');
    expect(billPrintedVat(withRate)).toBe('600,00');
    expect(billHeaderInput(withRate)).toMatchObject({ totalCentimes: 360_000, vatCentimes: 60_000 });
  });

  it('the rate column setter and the box agree, through the real form definition', () => {
    const rate = BILL_FORM.lines!.columns.find((c) => c.id === 'rate')!;
    const changed = (rate.set as (l: BillLine, v: unknown) => BillLine)(line({}), '2000');
    expect(changed).toMatchObject({ vatRateBp: '2000', vat: '600,00' });
    const d = draft({ lines: [changed] });
    const total = BILL_FORM.right.find((f) => f.id === 'total')!;
    const vat = BILL_FORM.right.find((f) => f.id === 'vat')!;
    expect(total.get(d, null)).toBe('3600,00');
    expect(vat.get(d, null)).toBe('600,00');
  });

  it('a bill saved from lines without a rate, reopened, then given the rate: the boxes follow (the reported case)', () => {
    const saved = {
      id: 'b1', kind: 'invoice', status: 'needs_check', supplierId: SUPPLIER, supplierName: 'F', supplierRef: 'R1', invoiceDate: '2026-12-10', dueDate: null,
      totalCentimes: 300_000, vatCentimes: null, payments: [],
      lines: [{ position: 1, itemId: null, description: 'Fourniture', qty: '1.000', lineTotalCentimes: 300_000, vatCentimes: null, vatRateBp: null }],
    } as unknown as Bill;
    const d = billDraft(saved);
    expect(d.totalAuto).toBe(true);
    // the line comes back in "Hors taxes" (HT + 0), not as a TTC-only line with an empty HT box
    expect(d.lines[0]).toMatchObject({ total: '3000,00', vat: '', vatRateBp: null });
    expect(d.lines[0]!.historicalTtc).toBeUndefined();
    expect(billPrintedTotal(d)).toBe('3000,00');
    const rate = BILL_FORM.lines!.columns.find((c) => c.id === 'rate')!;
    const after = { ...d, lines: [(rate.set as (l: BillLine, v: unknown) => BillLine)(d.lines[0]!, '2000')] };
    expect(after.lines[0]).toMatchObject({ vatRateBp: '2000', vat: '600,00' });
    expect(billPrintedTotal(after)).toBe('3600,00');
    expect(billPrintedVat(after)).toBe('600,00');
    expect(billHeaderInput(after)).toMatchObject({ totalCentimes: 360_000, vatCentimes: 60_000 });
    expect(billLinesInput(after.lines)).toEqual([{ description: 'Fourniture', qty: 1, lineTotalCentimes: 360_000, vatCentimes: 60_000, vatRateBp: 2000 }]);
  });

  it('reopened with no change: the lines go back to the server as they were (HT + 0), so nothing is rewritten', () => {
    const saved = {
      id: 'b1', kind: 'invoice', status: 'proposed', supplierId: SUPPLIER, supplierName: 'F', supplierRef: 'R1', invoiceDate: '2026-12-10', dueDate: null,
      totalCentimes: 300_000, vatCentimes: null, payments: [],
      lines: [{ position: 1, itemId: null, description: 'Fourniture', qty: '1.000', lineTotalCentimes: 300_000, vatCentimes: null, vatRateBp: null }],
    } as unknown as Bill;
    expect(billLinesUnchanged(billDraft(saved).lines, saved)).toBe(true);
    expect(billLinesInput(billDraft(saved).lines)).toEqual([{ description: 'Fourniture', qty: 1, lineTotalCentimes: 300_000 }]);
    // a confirmed bill keeps the old rule: a total with no VAT split stays an inclusive amount
    const confirmed = { ...saved, status: 'confirmed' } as Bill;
    expect(billDraft(confirmed).lines[0]).toMatchObject({ total: '', historicalTtc: 300_000 });
  });

  it('a figure the person typed is kept, whatever the lines say (a real mismatch is still reported by the server)', () => {
    const total = BILL_FORM.right.find((f) => f.id === 'total')!;
    const vat = BILL_FORM.right.find((f) => f.id === 'vat')!;
    let d = draft({ lines: [line({ vatRateBp: '2000', vat: '600,00' })] });
    d = (total.set as (d: BillDraft, v: unknown) => BillDraft)(d, '3500,00');
    d = (vat.set as (d: BillDraft, v: unknown) => BillDraft)(d, '500,00');
    expect(d).toMatchObject({ totalAuto: false, vatAuto: false });
    expect(billPrintedTotal(d)).toBe('3500,00');
    expect(billHeaderInput(d)).toMatchObject({ totalCentimes: 350_000, vatCentimes: 50_000 });
    // clearing the box gives it back to the lines
    d = (total.set as (d: BillDraft, v: unknown) => BillDraft)(d, '');
    expect(d.totalAuto).toBe(true);
    expect(billHeaderInput(d).totalCentimes).toBe(360_000);
  });

  it('a stored total that differs from the lines was typed: it stays typed after reopening', () => {
    const stored = {
      id: 'b2', kind: 'invoice', status: 'needs_check', supplierId: SUPPLIER, supplierName: 'F', supplierRef: 'R2', invoiceDate: '2026-12-10', dueDate: null,
      totalCentimes: 350_000, vatCentimes: 50_000, payments: [],
      lines: [{ position: 1, itemId: null, description: 'Fourniture', qty: '1.000', lineTotalCentimes: 360_000, vatCentimes: 60_000, vatRateBp: 2000 }],
    } as unknown as Bill;
    const d = billDraft(stored);
    expect(d).toMatchObject({ totalAuto: false, vatAuto: false });
    expect(billHeaderInput(d)).toMatchObject({ totalCentimes: 350_000, vatCentimes: 50_000 });
  });

  it('exact centimes: no float drift on several lines, VAT rounded per line as the rate column does', () => {
    expect(computeLineVat(3333, 2000)).toBe(667);
    const d = draft({
      lines: [
        line({ key: 'a', total: '33,33', vatRateBp: '2000', vat: '6,67' }),
        line({ key: 'b', total: '33,33', vatRateBp: '2000', vat: '6,67' }),
        line({ key: 'c', total: '33,33', vatRateBp: '2000', vat: '6,67' }),
      ],
    });
    expect(billPrintedTotal(d)).toBe('120,00');
    expect(billPrintedVat(d)).toBe('20,01');
    const tiny = draft({ lines: [line({ key: 'a', total: '0,10' }), line({ key: 'b', total: '0,20' })] });
    expect(billPrintedTotal(tiny)).toBe('0,30');
    expect(billHeaderInput(tiny).totalCentimes).toBe(30);
  });
});

describe('F009 a missing invoice date is not repeated in a banner', () => {
  const needsCheck = (patch: Partial<Bill>) =>
    ({ id: 'b3', kind: 'invoice', status: 'needs_check', checkReason: 'invalid_date', withoutFile: false, madeWithoutFile: false, fileCheck: null, payments: [], lines: [], ...patch }) as unknown as Bill;

  it('no date: no banner (the date field and the refused request already say it)', () => {
    expect(billBanner(needsCheck({ invoiceDate: null }))).toBeNull();
  });

  it('a date in the future is still explained by the banner (the field has a date, so it says nothing)', () => {
    expect(billBanner(needsCheck({ invoiceDate: '2099-01-01' }))).toMatchObject({ tone: 'warning' });
  });
});
