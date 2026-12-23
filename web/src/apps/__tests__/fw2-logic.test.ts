// FW2 (UX audit 2026-12-01): the pure rules behind the new messages and screens (new modules: they do not exist on main).
import { describe, expect, it } from 'vitest';
import { i18n } from '../../i18n';
import { treasury } from '../accueil/logic';
import { billLabel, duplicatesOf, sameRef } from '../comptabilite/bill-duplicate';
import { readerStateOf, sentKey } from '../inbox/reader-status';
import { shortLines } from '../inventaire/short-stock';
import { invoiceNeedText } from '../ventes/clients.form';
import { quickCreateProblems } from '../ventes/customer-quick-create';
import { undeliveredLines } from '../ventes/factures.deliver';
import { lineHt } from '../verification/review';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('MOS-UX-007 / 016: duplicate supplier numbers (the server rule: supplier, kind, number, case and spaces ignored)', () => {
  const row = (n: number, p: Partial<Parameters<typeof duplicatesOf>[0][number]>) => ({
    id: ID(n), kind: 'invoice' as const, status: 'confirmed' as const, number: n, year: 2026, supplierId: ID(900), supplierName: 'Alu', supplierRef: 'FA-1',
    invoiceDate: '2026-11-28', dueDate: null, totalCentimes: 120_000, vatCentimes: 20_000, withoutFile: false, openCentimes: null, paymentState: null, overdueDays: null, ...p,
  });

  it('sameRef ignores case and outer spaces, never matches an empty number', () => {
    expect(sameRef(' fa-1 ', 'FA-1')).toBe(true);
    expect(sameRef('FA-1', 'FA-2')).toBe(false);
    expect(sameRef('', '')).toBe(false);
    expect(sameRef(null, 'FA-1')).toBe(false);
  });

  it('duplicatesOf: posted ones block, open drafts are only said; another supplier, kind, or the bill itself never count', () => {
    const rows = [row(1, {}), row(2, { status: 'proposed' }), row(3, { supplierId: ID(901) }), row(4, { kind: 'credit_note' }), row(5, { status: 'rejected' }), row(6, { id: ID(50) })];
    const found = duplicatesOf(rows, { id: ID(50), supplierId: ID(900), supplierRef: 'fa-1', kind: 'invoice' });
    expect(found.posted.map((r) => r.number)).toEqual([1]);
    expect(found.drafts.map((r) => r.number)).toEqual([2]);
  });

  it('billLabel: number, date and amount as the server sent them', () => {
    expect(billLabel(row(2, {}))).toMatch(/^2026\/0002 du 28\/11\/2026, 1\s200,00\sDH$/);
    expect(billLabel(row(2, { invoiceDate: null, totalCentimes: null }))).toBe('2026/0002');
  });
});

describe('MOS-UX-012: HT of a line, shown only, as the server sends it', () => {
  it('the server htCentimes, never TTC minus VAT computed here; absent = empty', () => {
    expect(lineHt({ description: null, qty: '1', unitPriceCentimes: 120_000, vatCentimes: 20_000, vatRateBp: 2000, lineTotalCentimes: 120_000, htCentimes: 100_000 })).toBe(100_000);
    expect(lineHt({ description: null, qty: '1', unitPriceCentimes: 120_000, vatCentimes: 20_000, vatRateBp: 2000, lineTotalCentimes: 120_000 })).toBeNull();
    expect(lineHt({ description: null, qty: '1', unitPriceCentimes: null, vatCentimes: null, vatRateBp: null, lineTotalCentimes: 120_000, htCentimes: null })).toBeNull();
  });
});

describe('MOS-UX-010: Trésorerie = bank + cash boxes', () => {
  it('the headline adds the two server figures; both are shown, the bank with its statement date', () => {
    expect(treasury({ cashCentimes: 20_000, bankCentimes: 15_000_000, bankAsOf: '2026-11-26' })).toEqual({
      big: { kind: 'money', centimes: 15_020_000 },
      lines: [{ key: 'bankAsOf', date: '2026-11-26' }, { key: 'bank', centimes: 15_000_000 }, { key: 'cashRegisters', centimes: 20_000 }],
    });
  });

  it('a bank never entered is said, never a zero; the headline is then the cash boxes', () => {
    expect(treasury({ cashCentimes: 20_000, bankCentimes: null, bankAsOf: null })).toEqual({
      big: { kind: 'money', centimes: 20_000 },
      lines: [{ key: 'bankMissing' }, { key: 'cashRegisters', centimes: 20_000 }],
    });
  });
});

describe('MOS-UX-009: the reader state from the server flag and the item status', () => {
  it('upload screen: on / off / unknown', () => {
    expect(readerStateOf(true)).toBe('on');
    expect(readerStateOf(false)).toBe('off');
    expect(readerStateOf(null)).toBe('unknown');
  });

  it('one item: waiting, reading, failed; off when the reader will never read it', () => {
    expect(readerStateOf(true, 'received')).toBe('waiting');
    expect(readerStateOf(true, 'reading')).toBe('reading');
    expect(readerStateOf(true, 'failed')).toBe('failed');
    expect(readerStateOf(false, 'not_read')).toBe('failed');
    expect(readerStateOf(false, 'received')).toBe('off');
    expect(readerStateOf(null, 'received')).toBe('unknown');
  });

  it('the toast says "it will be read" only when the reader is on', () => {
    expect(sentKey(true)).toBe('upload.sent');
    expect(sentKey(false)).toBe('reader.sentOff');
    expect(sentKey(null)).toBe('reader.sentUnknown');
  });
});

describe('MOS-UX-015: the lines a store cannot cover', () => {
  it('per item, the whole quantity asked against that store only', () => {
    const lines = [
      { itemId: ID(1), description: 'AK FIX', unitId: ID(9), qty: '4.000' },
      { itemId: ID(2), description: 'Vis', unitId: ID(9), qty: '2.000' },
      { itemId: ID(2), description: 'Vis', unitId: ID(9), qty: '2.000' },
    ];
    const stock = [
      { itemId: ID(1), locationId: ID(70), qtyBase: '9.000' },
      { itemId: ID(2), locationId: ID(71), qtyBase: '3.000' },
      { itemId: ID(2), locationId: ID(72), qtyBase: '100.000' },
    ];
    expect(shortLines(lines, stock, ID(71))).toEqual([
      { line: lines[0], asked: 4, available: 0 },
      { line: lines[1], asked: 4, available: 3 },
    ]);
    expect(shortLines(lines, stock, ID(72))).toEqual([{ line: lines[0], asked: 4, available: 0 }]);
  });

  it('F18 (1604): a service on the note is never named as missing', () => {
    const lines = [
      { itemId: ID(3), description: 'Pose', unitId: ID(9), qty: '1.000', isService: true },
      { itemId: ID(2), description: 'Vis', unitId: ID(9), qty: '4.000' },
    ];
    expect(shortLines(lines, [], ID(71))).toEqual([{ line: lines[1], asked: 4, available: 0 }]);
    expect(shortLines(lines.slice(0, 1), [], ID(71))).toEqual([]);
  });
});

describe('MOS-UX-006: the lines an invoice must deliver', () => {
  it('an item line from neither an order nor a delivery note', () => {
    const l = (n: number, p: object) => ({ lineId: ID(n), position: n, itemId: ID(100 + n), description: 'x', unitId: null, qty: '1', unitPriceCentimes: 1, vatRateBp: 2000, htCentimes: 1, vatCentimes: 0, ttcCentimes: 1, deliveryNoteLineId: null, salesOrderLineId: null, ...p });
    const lines = [l(1, {}), l(2, { salesOrderLineId: ID(5) }), l(3, { deliveryNoteLineId: ID(6) }), l(4, { itemId: null })];
    expect(undeliveredLines({ lines } as never).map((x) => x.position)).toEqual([1]);
    // F18 (1604): a service is invoiced without a delivery
    expect(undeliveredLines({ lines: [l(1, {}), l(5, { isService: true })] } as never).map((x) => x.position)).toEqual([1]);
  });
});

describe('MOS-UX-005 / 011: the short client card', () => {
  const card = (p: object) => ({ isNew: true, kind: 'company' as const, name: 'Atlas Audit UX', legalName: '', ice: '', taxId: '', tradeRegister: '', tradeRegisterCity: '', professionalTax: '', address: '', city: '', phone: '', paymentTermsDays: '', ...p });

  it('refuses what the full card refuses: no name, a wrong ICE, a delay that is not a number', () => {
    expect(quickCreateProblems(card({}))).toEqual([]);
    expect(quickCreateProblems(card({ name: ' ' }))).toEqual(['name']);
    expect(quickCreateProblems(card({ ice: '12' }))).toEqual(['ice']);
    expect(quickCreateProblems(card({ paymentTermsDays: '30j' }))).toEqual(['paymentTermsDays']);
  });

  it('says what an invoice will need: the address always, the ICE of a company', () => {
    void i18n.changeLanguage('fr');
    expect(invoiceNeedText(card({}), 'address')).toBe('Nécessaire pour confirmer une facture.');
    expect(invoiceNeedText(card({ address: '12 rue Atlas' }), 'address')).toBeNull();
    expect(invoiceNeedText(card({}), 'ice')).toBe('Nécessaire pour confirmer une facture à une société.');
    expect(invoiceNeedText(card({ kind: 'individual' }), 'ice')).toBeNull();
  });
});
