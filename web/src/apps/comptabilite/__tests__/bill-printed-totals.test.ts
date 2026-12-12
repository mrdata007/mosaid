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
  it.each(['12,3,4', '1,234', 'abc', '-1'])('rejects invalid manual VAT %s even on historical rows', vat => {
    for (const historicalTtc of [null, 360000]) {
      const row = line({ vat, vatManual: true, vatRateBp: '2000', ...(historicalTtc ? { historicalTtc } : {}) });
      expect(BILL_FORM.validate(draft({ lines: [row] }), null)).toMatchObject({ lines: 'invalidAmount' });
      expect(billPrintedTotal(draft({ lines: [row] }))).toBe('');
    }
  });

  it.each([['', 60000], ['0', 0], ['15,03', 1503]] as const)('distinguishes blank and explicit VAT %s', (vat, expected) => {
    const row = line({ vat, vatRateBp: '2000' });
    expect(billLinesInput([row])[0]?.vatCentimes).toBe(expected);
  });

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

  const stored = (patch: Partial<Bill>, lines: unknown[]) =>
    ({ id: 'b1', kind: 'invoice', status: 'needs_check', supplierId: SUPPLIER, supplierName: 'F', supplierRef: 'R1', invoiceDate: '2026-12-10', dueDate: null, payments: [], totalCentimes: null, vatCentimes: null, lines, ...patch }) as unknown as Bill;
  const tl = (position: number, lineTotalCentimes: number, vatCentimes: number | null, vatRateBp: number | null) => ({ position, itemId: null, description: 'L' + position, qty: '1.000', lineTotalCentimes, vatCentimes, vatRateBp });
  it('preserves a service project through a description-only edit', () => {
    const projectId = '70000000-0000-4000-8000-000000000003';
    const bill = stored({}, [{ ...tl(1, 12000, 2000, 2000), projectId }]);
    const rows = billDraft(bill).lines.map(l => ({ ...l, description: 'Travaux' }));
    expect(billLinesInput(rows)).toEqual([{ description: 'Travaux', projectId, qty: 1, lineTotalCentimes: 12000, vatCentimes: 2000, vatRateBp: 2000 }]);
  });
  const rateCol = () => BILL_FORM.lines!.columns.find((c) => c.id === 'rate')!.set as (l: BillLine, v: unknown) => BillLine;

  it('an assistant-drafted TTC line (stored 3600, no VAT, no rate) stays inclusive when 20 % is picked: HT 3000, VAT 600, total 3600', () => {
    const d = billDraft(stored({ totalCentimes: 360_000 }, [tl(1, 360_000, null, null)]));
    expect(d.lines[0]).toMatchObject({ total: '', historicalTtc: 360_000 }); // loads as TTC, exactly like main
    const after = { ...d, lines: [rateCol()(d.lines[0]!, '2000')] };
    expect(after.lines[0]).toMatchObject({ total: '3000,00', vat: '600,00', vatRateBp: '2000' });
    expect(after.lines[0]!.historicalTtc).toBeUndefined();
    expect(billLinesInput(after.lines)).toEqual([{ description: 'L1', qty: 1, lineTotalCentimes: 360_000, vatCentimes: 60_000, vatRateBp: 2000 }]);
    expect(billHeaderInput(after)).toMatchObject({ totalCentimes: 360_000, vatCentimes: 60_000 });
  });

  it('a second rate change re-splits the same TTC (3600: 20 % then 10 % gives 3272,73 + 327,27), until the HT is edited', () => {
    const d = billDraft(stored({ totalCentimes: 360_000 }, [tl(1, 360_000, null, null)]));
    const l20 = rateCol()(d.lines[0]!, '2000');
    const l10 = rateCol()(l20, '1000');
    expect(l10).toMatchObject({ total: '3272,73', vat: '327,27', vatRateBp: '1000' });
    expect(billLinesInput([l10])[0]).toMatchObject({ lineTotalCentimes: 360_000, vatCentimes: 32_727 });
    expect(billLinesInput([rateCol()(l10, '2000')])[0]).toMatchObject({ lineTotalCentimes: 360_000, vatCentimes: 60_000 });
    // editing the HT itself ends the inclusive base: the next rate applies to that HT
    const totalCol = BILL_FORM.lines!.columns.find((c) => c.id === 'total')!.set as (l: BillLine, v: unknown) => BillLine;
    const edited = totalCol(l10, '3000,00');
    expect(rateCol()(edited, '2000')).toMatchObject({ total: '3000,00', vat: '600,00' });
  });

  it('exact split of an odd TTC: HT + VAT always equals the TTC', () => {
    const d = billDraft(stored({}, [tl(1, 100_001, null, null)]));
    const l = rateCol()(d.lines[0]!, '2000');
    expect(l).toMatchObject({ total: '833,34', vat: '166,67' });
    expect(billLinesInput([l])[0]!.lineTotalCentimes).toBe(100_001);
  });

  it('a stored total keeps guarding after reopening, even when it equals the lines (old behaviour)', () => {
    const d = billDraft(stored({ totalCentimes: 360_000, vatCentimes: 60_000 }, [tl(1, 360_000, 60_000, 2000)]));
    expect(d).toMatchObject({ totalAuto: false, vatAuto: false });
    expect(billHeaderInput(d)).toMatchObject({ totalCentimes: 360_000, vatCentimes: 60_000 });
    expect(billDraft(stored({}, [tl(1, 360_000, 60_000, 2000)]))).toMatchObject({ totalAuto: true, vatAuto: true });
  });

  it('untouched re-save sends the same HEADER as stored, mixed lines included (lines with and without VAT)', () => {
    const mixed = stored({ totalCentimes: 480_000, vatCentimes: 60_000 }, [tl(1, 360_000, 60_000, 2000), tl(2, 120_000, null, null)]);
    expect(billHeaderInput(billDraft(mixed))).toMatchObject({ totalCentimes: 480_000, vatCentimes: 60_000 });
    const noVatStored = stored({ totalCentimes: 480_000, vatCentimes: null }, [tl(1, 360_000, 60_000, 2000), tl(2, 120_000, null, null)]);
    expect(billHeaderInput(billDraft(noVatStored))).toMatchObject({ totalCentimes: 480_000, vatCentimes: null });
    expect(billLinesUnchanged(billDraft(mixed).lines, mixed)).toBe(true);
  });

  it('what the boxes show is what is sent: rate cleared, and all lines removed', () => {
    const withRate = draft({ lines: [line({ vatRateBp: '2000', vat: '600,00' })] });
    expect(billPrintedTotal(withRate)).toBe('3600,00');
    const cleared = draft({ lines: [{ ...withRate.lines[0]!, vatRateBp: null, vat: '' }] });
    expect(billPrintedTotal(cleared)).toBe('3000,00');
    expect(billPrintedVat(cleared)).toBe('');
    expect(billHeaderInput(cleared)).toMatchObject({ totalCentimes: 300_000, vatCentimes: null });
    const none = draft({ lines: [] });
    expect(billPrintedTotal(none)).toBe('');
    expect(billPrintedVat(none)).toBe('');
    expect(billHeaderInput(none)).toMatchObject({ totalCentimes: null, vatCentimes: null });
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
    // emptying the box is not a switch back on every keystroke (no "3600,003"): the box stays as typed, and it follows the
    // lines again once a line is edited (no blur hook in the shared widget)
    d = (total.set as (d: BillDraft, v: unknown) => BillDraft)(d, '');
    expect(d).toMatchObject({ totalAuto: false, total: '' });
    expect(billPrintedTotal(d)).toBe('');
    d = BILL_FORM.lines!.set(d, d.lines);
    expect(d.totalAuto).toBe(true);
    expect(billHeaderInput(d).totalCentimes).toBe(360_000);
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

it('keeps a blank service quantity optional and rejects nonblank quantities rounding to zero', () => {
  expect(BILL_FORM.validate(draft({ lines: [line({ qty: '0.0004' })] }), null)).toMatchObject({ lines: 'invalidNumber' });
  expect(BILL_FORM.validate(draft({ lines: [line({ qty: '' })] }), null)).toEqual({});
  expect(billLinesInput([line({ qty: '١٫٢٣٤٥' })])[0]?.qty).toBe(1.235);
});
