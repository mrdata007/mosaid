// Invented invoicing "server" for tests and Playwright (V5): delivery notes of the demo orders, drafts made
// from posted notes (invoices.create_from_deliveries, replay-safe by clientEventId as 0074: the same id and
// the same notes -> the same draft; other notes -> invalid_event), invoices.get / list, posting with the
// database's refusals (not_live while the company's switch is off, check_required for a customer the
// Checker has not approved, already_decided when not a draft), cancel_draft, request_check. Making or
// cancelling a draft moves the order's Facturé / À facturer like the database does (drafts count as
// invoiced). Every answer is parsed by the op's output schema. Test data only: the app never sums.
import {
  deliveriesGet,
  deliveriesList,
  invoicesCancelDraft,
  invoicesCreateFromDeliveries,
  invoicesGet,
  invoicesList,
  invoicesPost,
  invoicesRequestCheck,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';
import { FORM_ORDERS, type DemoOrder, type OrdersState } from './commandes.fixtures';

export type DemoInvoice = NonNullable<OpOutput<typeof invoicesGet>>;
type DeliveryRow = OpOutput<typeof deliveriesList>['rows'][number];

export interface InvoicingOptions {
  /** The company's invoicing switch (me.company.invoicingLive): off -> invoices.post answers not_live. */
  live?: boolean;
  /** Customers the Checker has not approved yet: posting their invoice answers check_required. */
  unchecked?: string[];
  /** The caller holds payments.view: posted invoices carry openCentimes / paymentState (else null). */
  paymentsView?: boolean;
  /** Today for the invoice date (Casablanca), default 2026-11-18. */
  today?: string;
}

const LOCATION = '00000000-0000-4000-8000-000000000071';
const invoiceId = (n: number) => `00000000-0000-4000-8002-${String(n).padStart(12, '0')}`;
const lineId = (deliveryId: string, position: number) => `00000000-0000-4000-8003-${deliveryId.slice(-10)}${String(position).padStart(2, '0')}`;

/** Invoices the form screens open in tests and gates (invented): a draft and a posted one of the invoiced demo order. */
export const FORM_INVOICES = {
  draft: invoiceId(900),
  posted: '00000000-0000-4000-8000-000000003960',
} as const;

/** One demo invoice of the invoiced demo order (FORM_ORDERS.invoiced): its two lines, server totals. */
export function demoInvoice(kind: keyof typeof FORM_INVOICES, order: DemoOrder, paymentsView = true): DemoInvoice {
  const posted = kind === 'posted';
  return {
    id: FORM_INVOICES[kind],
    kind: 'invoice',
    status: posted ? 'posted' : 'draft',
    number: posted ? 12 : null,
    year: posted ? 2026 : null,
    displayNumber: posted ? 'FA-2026-0012' : null,
    invoiceDate: posted ? '2026-11-16' : null,
    dueDate: posted ? '2026-12-16' : null,
    customerId: order.customerId,
    customerName: order.customerName,
    salesOrderId: order.id,
    htCentimes: order.htCentimes,
    vatCentimes: order.vatCentimes,
    ttcCentimes: order.ttcCentimes,
    createdAt: '2026-11-16T12:00:00Z',
    openCentimes: posted && paymentsView ? 704000 : null,
    paymentState: posted && paymentsView ? 'partial' : null,
    overdueDays: null,
    pricesIncludeVat: false,
    creditCentimes: posted && paymentsView ? 0 : null,
    payments:
      posted && paymentsView
        ? [{ allocationId: '00000000-0000-4000-8005-000000000001', paymentId: '00000000-0000-4000-8005-000000000002', number: 4, year: 2026, method: 'transfer', status: 'cleared', paidOn: '2026-11-17', amountCentimes: 1000000, released: false }]
        : [],
    lines: order.lines.map((l) => ({
      position: l.position,
      itemId: l.itemId,
      description: l.description,
      unitId: l.unitId,
      qty: l.qty,
      unitPriceCentimes: l.unitPriceCentimes,
      vatRateBp: l.vatRateBp,
      htCentimes: l.htCentimes,
      vatCentimes: l.vatCentimes,
      ttcCentimes: l.ttcCentimes,
      deliveryNoteLineId: null,
      salesOrderLineId: lineId(order.id, l.position),
    })),
  };
}

const fail = (status: number, code: string): Answer => ({ status, body: { code } });
const data = (d: unknown): Answer => ({ status: 200, body: { data: d } });

export function invoicingServer(orders: OrdersState, opts: InvoicingOptions = {}) {
  const today = opts.today ?? '2026-11-18';
  const invoices = new Map<string, DemoInvoice>();
  /** delivery note id -> the live invoice it is on */
  const linked = new Map<string, string>();
  /** clientEventId -> { content, invoice id } */
  const events = new Map<string, { hash: string; id: string }>();
  /** invoice id -> the orders as they were before the draft (cancel_draft puts them back) */
  const before = new Map<string, DemoOrder[]>();
  const checkRequests: string[] = [];
  // the form invoices (gates and tests open them by id)
  const invoiced = orders.orderOf(FORM_ORDERS.invoiced);
  if (invoiced) for (const kind of ['draft', 'posted'] as const) invoices.set(FORM_INVOICES[kind], demoInvoice(kind, invoiced, opts.paymentsView ?? true));
  let seq = 0;
  let number = 11;

  const noteOf = (deliveryId: string): { order: DemoOrder; note: DemoOrder['deliveries'][number] } | null => {
    for (const order of orders.all()) {
      const note = order.deliveries.find((d) => d.id === deliveryId);
      if (note) return { order, note };
    }
    return null;
  };

  const rowOf = (order: DemoOrder, note: DemoOrder['deliveries'][number]): DeliveryRow => ({
    id: note.id,
    number: note.displayNumber ? Number(note.displayNumber.slice(-4)) : null,
    year: note.displayNumber ? 2026 : null,
    displayNumber: note.displayNumber,
    status: note.status,
    deliveryDate: order.orderDate,
    customerId: order.customerId,
    customerName: order.customerName,
    salesOrderId: order.id,
    toInvoice: note.status === 'posted' && !linked.has(note.id) && order.invoiceStatus === 'to_invoice',
    createdAt: '2026-11-16T11:00:00Z',
  });

  const allNotes = () => orders.all().flatMap((o) => (o.status === 'cancelled' ? [] : o.deliveries.map((n) => rowOf(o, n))));

  /** The order's lines once a draft carries what was to invoice (the database counts drafts as invoiced). */
  const invoicedOrder = (o: DemoOrder, inv: DemoInvoice): DemoOrder => ({
    ...o,
    invoiceStatus: 'fully_invoiced',
    toInvoiceQty: '0.000',
    toInvoiceHtCentimes: 0,
    lines: o.lines.map((l) => ({
      ...l,
      invoicedQty: (Number(l.invoicedQty) + Number(l.toInvoiceQty)).toFixed(3),
      invoicedLineQty: (Number(l.invoicedLineQty) + Number(l.toInvoiceLineQty)).toFixed(3),
      toInvoiceQty: '0.000',
      toInvoiceLineQty: '0.000',
    })),
    invoices: [...o.invoices, { id: inv.id, kind: 'invoice', displayNumber: inv.displayNumber, status: inv.status }],
  });

  const syncOrders = (inv: DemoInvoice) => {
    for (const o of orders.all()) {
      if (!o.invoices.some((x) => x.id === inv.id)) continue;
      orders.put({ ...o, invoices: o.invoices.map((x) => (x.id === inv.id ? { ...x, displayNumber: inv.displayNumber, status: inv.status } : x)) });
    }
  };

  function createFromDeliveries(i: OpInput<typeof invoicesCreateFromDeliveries>): Answer {
    const ids = [...i.deliveryNoteIds].sort();
    const hash = JSON.stringify([ids, i.invoiceDate]);
    const seen = events.get(i.clientEventId);
    if (seen) return seen.hash === hash ? data({ id: seen.id }) : fail(400, 'invalid_event');
    const found = ids.map(noteOf);
    if (found.some((f) => f === null || f.note.status !== 'posted')) return fail(404, 'not_found');
    const notes = found as { order: DemoOrder; note: DemoOrder['deliveries'][number] }[];
    if (notes.some((n) => linked.has(n.note.id))) return fail(409, 'document_linked');
    if (new Set(notes.map((n) => n.order.customerId)).size > 1) return fail(400, 'partner_mismatch');
    const ordersOf = [...new Map(notes.map((n) => [n.order.id, n.order])).values()];
    const lines = notes.flatMap(({ order, note }) =>
      order.lines
        .filter((l) => l.deliveredQty !== null && Number(l.toInvoiceLineQty) > 0)
        .map((l) => {
          const ht = Math.round(Number(l.toInvoiceLineQty) * l.unitPriceCentimes);
          const vat = Math.round((ht * l.vatRateBp) / 10000);
          return {
            position: 0,
            itemId: l.itemId,
            description: l.description,
            unitId: l.unitId,
            qty: l.toInvoiceLineQty,
            unitPriceCentimes: l.unitPriceCentimes,
            vatRateBp: l.vatRateBp,
            htCentimes: ht,
            vatCentimes: vat,
            ttcCentimes: ht + vat,
            deliveryNoteLineId: lineId(note.id, l.position),
            salesOrderLineId: lineId(order.id, l.position),
          };
        }),
    );
    if (lines.length === 0) return fail(409, 'document_linked');
    lines.forEach((l, n) => (l.position = n + 1));
    const sum = (k: 'htCentimes' | 'vatCentimes' | 'ttcCentimes') => lines.reduce((n, l) => n + l[k], 0);
    const first = ordersOf[0]!;
    const inv: DemoInvoice = {
      id: invoiceId(++seq),
      kind: 'invoice',
      status: 'draft',
      number: null,
      year: null,
      displayNumber: null,
      invoiceDate: i.invoiceDate,
      dueDate: null,
      customerId: first.customerId,
      customerName: first.customerName,
      salesOrderId: ordersOf.length === 1 ? first.id : null,
      htCentimes: sum('htCentimes'),
      vatCentimes: sum('vatCentimes'),
      ttcCentimes: sum('ttcCentimes'),
      createdAt: `${today}T09:00:00Z`,
      openCentimes: null,
      paymentState: null,
      overdueDays: null,
      pricesIncludeVat: false,
      creditCentimes: null,
      payments: [],
      lines,
    };
    invoices.set(inv.id, inv);
    events.set(i.clientEventId, { hash, id: inv.id });
    for (const n of notes) linked.set(n.note.id, inv.id);
    before.set(inv.id, ordersOf);
    for (const o of ordersOf) orders.put(invoicedOrder(orders.orderOf(o.id)!, inv));
    return data({ id: inv.id });
  }

  function post(i: OpInput<typeof invoicesPost>): Answer {
    const inv = invoices.get(i.invoiceId);
    if (!inv) return fail(404, 'not_found');
    if (inv.status !== 'draft') return fail(409, 'already_decided');
    if (!opts.live) return fail(409, 'not_live');
    if (opts.unchecked?.includes(inv.customerId)) return fail(409, 'check_required');
    number += 1;
    const pay = opts.paymentsView ?? true;
    const done: DemoInvoice = {
      ...inv,
      status: 'posted',
      number,
      year: 2026,
      displayNumber: `FA-2026-${String(number).padStart(4, '0')}`,
      invoiceDate: inv.invoiceDate ?? today,
      openCentimes: pay ? inv.ttcCentimes : null,
      paymentState: pay ? 'not_paid' : null,
      overdueDays: null,
      creditCentimes: pay ? 0 : null,
    };
    invoices.set(done.id, done);
    syncOrders(done);
    return data({ number });
  }

  function cancelDraft(i: OpInput<typeof invoicesCancelDraft>): Answer {
    const inv = invoices.get(i.invoiceId);
    if (!inv) return fail(404, 'not_found');
    if (inv.status !== 'draft') return fail(409, 'already_decided');
    const done: DemoInvoice = { ...inv, status: 'cancelled' };
    invoices.set(done.id, done);
    for (const [note, id] of linked) if (id === done.id) linked.delete(note);
    // the orders' quantities are to invoice again; the cancelled draft stays in their list
    for (const o of before.get(done.id) ?? []) orders.put({ ...o, invoices: [...o.invoices, { id: done.id, kind: 'invoice', displayNumber: null, status: 'cancelled' }] });
    return data({ ok: true });
  }

  const row = (inv: DemoInvoice): OpOutput<typeof invoicesList>['rows'][number] => {
    const { pricesIncludeVat: _p, creditCentimes: _c, payments: _y, lines: _l, ...r } = inv;
    return r;
  };

  const entries: FixtureEntry[] = [
    fixture(deliveriesList, (q) => {
      let rows = allNotes().filter((r) => (q.filters.includes('to_invoice') ? r.toInvoice : true));
      if (q.search?.field === 'customer') rows = rows.filter((r) => r.customerName.toLowerCase().includes(q.search!.text.toLowerCase()));
      const offset = q.offset ?? 0;
      return { rows: rows.slice(offset, offset + (q.limit ?? 80)), total: rows.length, groups: [], totals: null };
    }),
    fixture(deliveriesGet, (i) => {
      const f = noteOf(i.deliveryNoteId);
      if (!f) return null;
      const lines = f.order.lines
        .filter((l) => l.deliveredLineQty !== null && Number(l.deliveredLineQty) > 0)
        .map((l) => ({ position: l.position, itemId: l.itemId!, description: l.description, unitId: l.unitId!, qty: l.deliveredLineQty!, salesOrderLineId: lineId(f.order.id, l.position) }));
      return { ...rowOf(f.order, f.note), locationId: LOCATION, lines };
    }),
    { op: invoicesCreateFromDeliveries, answer: (i) => createFromDeliveries(i as OpInput<typeof invoicesCreateFromDeliveries>) },
    fixture(invoicesGet, (i) => invoices.get(i.invoiceId) ?? null),
    fixture(invoicesList, (q) => {
      let rows = [...invoices.values()].map(row);
      const status = q.filters.filter((f) => f === 'draft' || f === 'posted' || f === 'cancelled');
      if (status.length) rows = rows.filter((r) => (status as string[]).includes(r.status));
      rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id.localeCompare(a.id)));
      const offset = q.offset ?? 0;
      return { rows: rows.slice(offset, offset + (q.limit ?? 80)), total: rows.length, groups: [], totals: null };
    }),
    { op: invoicesPost, answer: (i) => post(i as OpInput<typeof invoicesPost>) },
    { op: invoicesCancelDraft, answer: (i) => cancelDraft(i as OpInput<typeof invoicesCancelDraft>) },
    {
      op: invoicesRequestCheck,
      answer: (i) => {
        const { invoiceId: id } = i as OpInput<typeof invoicesRequestCheck>;
        if (!invoices.has(id)) return fail(404, 'not_found');
        checkRequests.push(id);
        return data({ checkId: `00000000-0000-4000-8004-${String(checkRequests.length).padStart(12, '0')}` });
      },
    },
  ];

  return { entries, invoices, checkRequests, created: () => seq };
}
