// Web connection audit (package B): B1 a bill's lines are never rewritten when the person did not touch them
// (bills.update lines: null keeps the item and the receipt match), L6 bill -> payments, payment -> partner and
// its documents, L7 supplier "Achats", L4 purchase order -> several bills.
import { describe, expect, it } from 'vitest';
import type { ApiClient } from '../../../api/client';
import { parseViewState } from '../../../views/url-state';
import { ApiFailure } from '../../../api/errors';
import { createEvent, poDraft, savePo, poSmartButtons, type PurchaseOrder } from '../../achats/commandes.form';
import { paymentSmartButtons, type Payment } from '../clients';
import { proposeEvent, BILL_FORM, billDraft, billLinesUnchanged, BillLinesLockedError, saveBill, supplierSmartButtons, type Bill, type Supplier } from '../fournisseurs';

const facet = (to: string | undefined) => parseViewState(to!.split('?')[1] ?? '');

const BILL = '60000000-0000-4000-8000-000000000001';
const SUPPLIER = '70000000-0000-4000-8000-000000000002';
const ITEM = '80000000-0000-4000-8000-000000000003';
const P1 = '50000000-0000-4000-8000-000000000007';
const P2 = '50000000-0000-4000-8000-000000000008';

function bill(lines: Partial<Bill['lines'][number]>[], patch: Partial<Bill> = {}): Bill {
  return {
    id: BILL,
    kind: 'invoice',
    status: 'proposed',
    supplierId: SUPPLIER,
    supplierName: 'Bois du Souss',
    supplierRef: 'F-77',
    invoiceDate: '2026-11-18',
    dueDate: null,
    totalCentimes: 360_000,
    vatCentimes: 60_000,
    payments: [],
    lines: lines.map((l, i) => ({ position: i + 1, itemId: null, description: 'Planche', qty: '10.000', lineTotalCentimes: 120_000, vatCentimes: 20_000, vatRateBp: 2000, ...l })),
    ...patch,
  } as Bill;
}

/** A client that records what is sent (no network). */
function recorder() {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const client = {
    callOp: (op: { name: string }, input: Record<string, unknown>) => {
      calls.push({ op: op.name, input });
      return Promise.resolve({ ok: true });
    },
  } as unknown as ApiClient;
  return { client, calls };
}

describe('B1 editing a bill made from a purchase order', () => {
  const fromOrder = bill([{ itemId: ITEM }, { itemId: ITEM, description: 'Chevron', lineTotalCentimes: 240_000, vatCentimes: 40_000 }]);

  it('header edited, lines untouched: bills.update gets lines null (the server keeps item and receipt match)', async () => {
    const { client, calls } = recorder();
    const d = { ...billDraft(fromOrder), supplierRef: 'F-78', dueDate: '2026-12-18' };
    await saveBill(client, d, fromOrder);
    expect(calls).toEqual([
      { op: 'bills.update', input: { billId: BILL, header: { supplierId: SUPPLIER, supplierRef: 'F-78', invoiceDate: '2026-11-18', dueDate: '2026-12-18', totalCentimes: 360_000, vatCentimes: 60_000 }, lines: null, clientEventId: expect.any(String) } },
    ]);
  });

  it('nothing edited at all: still lines null', async () => {
    const { client, calls } = recorder();
    await saveBill(client, billDraft(fromOrder), fromOrder);
    expect(calls[0]!.input.lines).toBeNull();
  });

  it('lines changed on such a bill: refused before sending (no rewrite without the receipt match)', async () => {
    const { client, calls } = recorder();
    const d = billDraft(fromOrder);
    const edited = { ...d, lines: d.lines.slice(1) };
    expect(billLinesUnchanged(edited.lines, fromOrder)).toBe(false);
    await expect(saveBill(client, edited, fromOrder)).rejects.toBeInstanceOf(BillLinesLockedError);
    expect(calls).toEqual([]);
    expect(BILL_FORM.saveErrorText!(new BillLinesLockedError())).toMatch(/réception/);
  });

  it('item lines are read only on the form', () => {
    const d = billDraft(fromOrder);
    expect(d.lines.every((l) => BILL_FORM.lines!.lineReadOnly!(l))).toBe(true);
    expect(BILL_FORM.lines!.lineReadOnly!(BILL_FORM.lines!.newLine())).toBe(false);
  });

  it('a mixed bill (item line + typed line): every line is read only, a typed-only bill stays editable', () => {
    const mixed = bill([{ itemId: ITEM }, {}]);
    expect(billDraft(mixed).lines.every((l) => BILL_FORM.lines!.lineReadOnly!(l))).toBe(true);
    expect(billDraft(bill([{}])).lines.some((l) => BILL_FORM.lines!.lineReadOnly!(l))).toBe(false);
  });

  it('a bill of typed lines only: untouched = null, edited = the typed lines', async () => {
    const typed = bill([{}]);
    const { client, calls } = recorder();
    await saveBill(client, billDraft(typed), typed);
    const d = billDraft(typed);
    await saveBill(client, { ...d, lines: [{ ...d.lines[0]!, description: 'Planche pin' }] }, typed);
    expect(calls.map((c) => c.input.lines)).toEqual([null, [{ description: 'Planche pin', qty: 10, lineTotalCentimes: 120_000, vatCentimes: 20_000, vatRateBp: 2000 }]]);
  });
});

describe('L6 bill -> payments; payment -> partner and documents', () => {
  const pay = (paymentId: string, released = false) => ({ allocationId: `${paymentId}-a`, paymentId, number: 1, year: 2026, method: 'cheque' as const, status: 'recorded' as const, paidOn: '2026-11-20', amountCentimes: 100, released });

  it('bill: one payment opens it, several the supplier payments', () => {
    const bs = (p: ReturnType<typeof pay>[]) => BILL_FORM.smartButtons!(bill([], { status: 'confirmed', payments: p }));
    expect(bs([])).toEqual([]);
    expect(bs([pay(P1)])).toEqual([expect.objectContaining({ to: `/a/comptabilite/paiements-fournisseurs/${P1}`, needs: ['supplier_payments.view'] })]);
    expect(facet(bs([pay(P1), pay(P2)])[0]!.to).search).toEqual([{ field: 'partner', text: 'Bois du Souss' }]);
  });

  const payment = (allocations: { documentId: string; released?: boolean }[]): Payment =>
    ({ id: P1, partnerId: SUPPLIER, partnerName: 'Bois du Souss', allocations: allocations.map((a) => ({ displayNumber: null, amountCentimes: 1, released: false, ...a })) }) as unknown as Payment;

  it('customer payment: the customer, and its invoice(s)', () => {
    const one = paymentSmartButtons('in', payment([{ documentId: BILL }]));
    expect(one).toEqual([
      expect.objectContaining({ id: 'partner', to: `/a/comptabilite/clients/${SUPPLIER}`, needs: ['partners.view', 'sales.view'] }),
      expect.objectContaining({ id: 'documents', count: 1, to: `/a/comptabilite/factures/${BILL}` }),
    ]);
    const two = paymentSmartButtons('in', payment([{ documentId: BILL }, { documentId: ITEM }, { documentId: SUPPLIER, released: true }]))[1]!;
    expect(two.count).toBe(2);
    expect(two.inert).toBeUndefined();
    expect(facet(two.to).search).toEqual([{ field: 'customer', text: 'Bois du Souss' }]);
  });

  it('supplier payment: the supplier, and its bills', () => {
    const bs = paymentSmartButtons('out', payment([{ documentId: BILL }, { documentId: ITEM }]));
    expect(bs[0]).toMatchObject({ to: `/a/comptabilite/fournisseurs/${SUPPLIER}`, needs: ['partners.view', 'purchases.view'] });
    expect(bs[1]!.to!.startsWith('/a/comptabilite/factures-fournisseurs?')).toBe(true);
    expect(facet(bs[1]!.to).search).toEqual([{ field: 'supplier', text: 'Bois du Souss' }]);
  });
});

describe('L7 supplier "Achats" and L4 purchase order -> bills', () => {
  it('Achats opens the purchase orders of the supplier (every state)', () => {
    const bs = supplierSmartButtons({ id: SUPPLIER, name: 'Bois du Souss', purchaseOrderCount: 4, billCount: 2 } as Supplier);
    expect(bs[0]).toMatchObject({ id: 'purchases', count: 4 });
    expect(bs[0]!.inert).toBeUndefined();
    expect(bs[0]!.to!.startsWith('/a/achats/demandes?')).toBe(true);
    expect(facet(bs[0]!.to).search).toEqual([{ field: 'supplier', text: 'Bois du Souss' }]);
    expect(facet(bs[1]!.to).search).toEqual([{ field: 'supplier', text: 'Bois du Souss' }]);
  });

  it('several bills open the supplier bills, not only the first', () => {
    const po = (bills: { id: string }[]) => ({ id: 'po', status: 'sent', supplierName: 'Bois du Souss', receipts: [], bills }) as unknown as PurchaseOrder;
    expect(poSmartButtons(po([{ id: BILL }])).find((b) => b.id === 'bills')!.to).toBe(`/a/comptabilite/factures-fournisseurs/${BILL}`);
    const two = poSmartButtons(po([{ id: BILL }, { id: ITEM }])).find((b) => b.id === 'bills')!;
    expect(two.count).toBe(2);
    expect(facet(two.to).search).toEqual([{ field: 'supplier', text: 'Bois du Souss' }]);
  });
});

it('retains ambiguous creation ids and releases each successful order and bill', async () => {
  const { client } = recorder();
  const offline: ApiClient = { ...client, callOp: async () => { throw new ApiFailure(0, 'network'); } };
  const po = { ...poDraft(null), supplier: { value: SUPPLIER, label: 'Bois' } };
  const d = billDraft(bill([{}]));
  for (let i = 0; i < 3; i++) {
    const order = createEvent(po.seed);
    const proposal = proposeEvent(d.seed);
    await expect(savePo(offline, po, null)).rejects.toThrow('network');
    await expect(saveBill(offline, d, null)).rejects.toThrow('network');
    expect(createEvent(po.seed)).toBe(order);
    expect(proposeEvent(d.seed)).toBe(proposal);
    await savePo(client, po, null);
    await saveBill(client, d, null);
    expect(createEvent(po.seed)).not.toBe(order);
    expect(proposeEvent(d.seed)).not.toBe(proposal);
  }
});
