// Web connection audit, Wave 1 (package B): the sales records open each other (L2 order -> delivery notes,
// L3 quote <-> order, L4 order -> invoices and the 'over' refusal's link, L5 to-invoice delivery rows, L6 invoice
// -> payments, L7 customer buttons, L14 credit note under Notes de crédit), and a link the person may not follow
// is drawn without it (linkAllowed).
import { describe, expect, it } from 'vitest';
import { parseViewState } from '../../../views/url-state';
import { linkAllowed } from '../../permissions';
import { LIVRAISON_FORM } from '../../inventaire/livraisons';
import { LIVRAISONS_A_FACTURER_LIST } from '../afacturer';
import { customerSmartButtons, type Customer } from '../clients.form';
import { orderSmartButtons, type Order } from '../commandes.form';
import { quoteSmartButtons, type Quote } from '../devis.form';
import { creditNotePath } from '../factures.avoir';
import { invoiceSmartButtons, type Invoice } from '../factures.form';
import { invoicesLink } from '../factures.logic';
import { SCREENS } from '../screens';

const ORDER = '10000000-0000-4000-8000-000000000001';
const QUOTE = '20000000-0000-4000-8000-000000000002';
const D1 = '30000000-0000-4000-8000-000000000003';
const D2 = '30000000-0000-4000-8000-000000000004';
const I1 = '40000000-0000-4000-8000-000000000005';
const I2 = '40000000-0000-4000-8000-000000000006';
const P1 = '50000000-0000-4000-8000-000000000007';
const P2 = '50000000-0000-4000-8000-000000000008';

/** The search facet a link opens its list with (as the list reads it from the address). */
const facet = (to: string | undefined) => parseViewState(to!.split('?')[1] ?? '');

const order = (patch: Partial<Order> = {}): Order =>
  ({ id: ORDER, displayNumber: 'BC-2026-0001', customerId: 'c', customerName: 'Atelier Atlas & Fils', quoteId: null, deliveries: [], invoices: [], ...patch }) as Order;
const delivery = (id: string) => ({ id, displayNumber: null, status: 'posted' as const });
const invoice = (id: string, kind: 'invoice' | 'credit_note' = 'invoice') => ({ id, kind, displayNumber: null, status: 'posted' as const });

describe('L2 order -> its delivery notes', () => {
  it('one note opens it (Inventaire › Livraisons); several open the deliveries of the customer', () => {
    const one = orderSmartButtons(order({ deliveries: [delivery(D1)] })).find((b) => b.id === 'deliveries')!;
    expect(one).toMatchObject({ count: 1, to: `/a/inventaire/livraisons/${D1}` });
    expect(one.inert).toBeUndefined();
    const two = orderSmartButtons(order({ deliveries: [delivery(D1), delivery(D2)] })).find((b) => b.id === 'deliveries')!;
    expect(two.count).toBe(2);
    expect(two.to!.startsWith('/a/inventaire/livraisons?')).toBe(true);
    expect(facet(two.to).search).toEqual([{ field: 'customer', text: 'Atelier Atlas & Fils' }]);
  });

  it('the Inventaire screen needs its app right: without stock.view_movements the button has no link', () => {
    const b = orderSmartButtons(order({ deliveries: [delivery(D1)] })).find((x) => x.id === 'deliveries')!;
    expect(linkAllowed(b, new Set(['sales.view']))).toMatchObject({ inert: true, count: 1 });
    expect(linkAllowed(b, new Set(['sales.view'])).to).toBeUndefined();
    expect(linkAllowed(b, new Set(['sales.view', 'stock.view_movements'])).to).toBe(`/a/inventaire/livraisons/${D1}`);
  });
});

describe('L3 quote <-> order', () => {
  it('the order opens its quote; the quote opens its order', () => {
    expect(orderSmartButtons(order({ quoteId: QUOTE })).find((b) => b.id === 'quote')).toMatchObject({ to: `/a/ventes/devis/${QUOTE}`, count: null });
    expect(orderSmartButtons(order()).some((b) => b.id === 'quote')).toBe(false);
    expect(quoteSmartButtons({ orderId: ORDER } as Quote)).toEqual([expect.objectContaining({ id: 'order', to: `/a/ventes/commandes/${ORDER}` })]);
    expect(quoteSmartButtons({ orderId: null } as Quote)).toEqual([]);
  });
});

describe('L4 order -> several invoices', () => {
  it('one invoice opens it; several open the customer invoices (never inert)', () => {
    expect(orderSmartButtons(order({ invoices: [invoice(I1)] })).find((b) => b.id === 'invoices')!.to).toBe(`/a/ventes/factures/${I1}`);
    const two = orderSmartButtons(order({ invoices: [invoice(I1), invoice(I2, 'credit_note')] })).find((b) => b.id === 'invoices')!;
    expect(two.inert).toBeUndefined();
    expect(two.to!.startsWith('/a/ventes/factures?')).toBe(true);
    expect(facet(two.to).search).toEqual([{ field: 'customer', text: 'Atelier Atlas & Fils' }]);
  });

  it("the 'over' refusal points to the customer invoices when the order has several live ones", () => {
    const two = invoicesLink(order({ invoices: [invoice(I1), invoice(I2)] }) as never);
    expect(two.startsWith('/a/ventes/factures?')).toBe(true);
    expect(facet(two).search).toEqual([{ field: 'customer', text: 'Atelier Atlas & Fils' }]);
    expect(invoicesLink(order({ invoices: [invoice(I1)] }) as never)).toBe(`/a/ventes/factures/${I1}`);
    expect(invoicesLink(order() as never)).toBe(`/a/ventes/commandes/${ORDER}`);
  });
});

describe('L5 delivery notes to invoice', () => {
  it('a row opens the delivery note (its form under Ventes)', () => {
    expect(LIVRAISONS_A_FACTURER_LIST.rowOpens).not.toBe(false);
    expect(SCREENS['livraisons-a-facturer']!.form).toBe(LIVRAISON_FORM);
  });
});

describe('L6 invoice -> its payments', () => {
  const inv = (payments: Invoice['payments']): Invoice => ({ id: I1, salesOrderId: null, customerName: 'Atlas', payments }) as unknown as Invoice;
  const pay = (paymentId: string, released = false) => ({ allocationId: `${paymentId}-a`, paymentId, number: 1, year: 2026, method: 'cash' as const, status: 'recorded' as const, paidOn: '2026-11-20', amountCentimes: 100, released });

  it('one payment opens it; several open the customer payments; released ones do not count', () => {
    expect(invoiceSmartButtons(inv([]))).toEqual([]);
    expect(invoiceSmartButtons(inv([pay(P1, true)]))).toEqual([]);
    expect(invoiceSmartButtons(inv([pay(P1), pay(P2, true)]))).toEqual([expect.objectContaining({ id: 'payments', count: 1, to: `/a/comptabilite/paiements/${P1}`, needs: ['payments.view'] })]);
    const two = invoiceSmartButtons(inv([pay(P1), pay(P2)]))[0]!;
    expect(two.count).toBe(2);
    expect(facet(two.to).search).toEqual([{ field: 'partner', text: 'Atlas' }]);
  });
});

describe('L7 customer buttons', () => {
  const cust = (patch: Partial<Customer> = {}): Customer => ({ id: 'c', name: 'Atlas', salesCount: 3, invoiceCount: 2, ...patch }) as Customer;

  it('quotes (every quote), orders, invoices and projects open their list on the customer', () => {
    const bs = customerSmartButtons(cust());
    expect(bs.map((b) => b.id)).toEqual(['quotes', 'sales', 'invoices', 'projects']);
    for (const b of bs) {
      expect(b.inert).toBeUndefined();
      expect(facet(b.to).search).toEqual(b.id === 'invoices' ? [{ field: 'customerId', text: 'c' }] : [{ field: 'customer', text: 'Atlas' }]);
      if (b.id === 'invoices') expect(facet(b.to).filters).toEqual(['posted']);
    }
    expect(bs.map((b) => b.to!.split('?')[0])).toEqual(['/a/ventes/devis', '/a/ventes/commandes', '/a/ventes/factures', '/a/projet/projets']);
    // the quotes list's default "Mes devis" is dropped (every quote of the customer)
    expect(facet(bs[0]!.to).filters).toEqual([]);
  });

  it('no sales.view (null counts): no sales button, the projects one stays', () => {
    expect(customerSmartButtons(cust({ salesCount: null, invoiceCount: null })).map((b) => b.id)).toEqual(['projects']);
  });
});

describe('L14 credit note', () => {
  it('opens under Comptabilité › Notes de crédit (its breadcrumb is the credit notes list)', () => {
    expect(creditNotePath(I1)).toBe(`/a/comptabilite/avoirs/${I1}`);
  });
});
