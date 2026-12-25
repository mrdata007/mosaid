// Invented invoicing "server" for tests and Playwright (V5): delivery notes of the demo orders, drafts made
// from an order's lines (invoices.create with salesOrderId, 0077: each order line up to its toInvoice
// figure, drafts counted -> over_invoiced) or from posted notes (invoices.create_from_deliveries), both
// replay-safe by clientEventId as 0074 (the same id and content -> the same draft; other content ->
// invalid_event), invoices.get / list, posting with the database's refusals (not_live while the company's
// switch is off, check_required for a customer the Checker has not approved, already_decided when not a
// draft, delivery_required for an item line naming neither an order line nor a note when no location is
// given: 0077 moves no stock for order lines), cancel_draft, request_check,
// credit_notes.create (a draft credit note of a posted invoice by its line ids, replay-safe, over_credit
// above what the invoice still carries) and credit_notes.post (AV-… number). N2: invoices.create with no order
// (a free-form draft, the customer's name from the demo customers) and invoices.update on a draft (keys left out
// unchanged, lines replaced, document_linked on lines of a draft made from notes; the order's ceiling is not
// re-checked here: the api tests own it). Making or
// cancelling a draft moves the order's Facturé / À facturer like the database does (drafts count as
// invoiced). Every answer is parsed by the op's output schema. Test data only: the app never sums.
// 1568: invoices.create_deposit (one open order, locked too; replay-safe; deposit_over_order above the order's
// depositRoomCentimes; one TTC line per VAT rate, largest remainder) moves depositsLiveCentimes / depositRoomCentimes;
// an ordinary draft lowers the room by its TTC; posting a deposit adds its TTC to depositsAvailableCentimes.
import {
  creditNotesCreate,
  creditNotesReturnLots,
  creditNotesPost,
  customersRequestCheck,
  deliveriesGet,
  deliveriesList,
  invoicesCancelDraft,
  invoicesCreate,
  invoicesCreateDeposit,
  invoicesCreateFromDeliveries,
  invoicesAggregate,
  invoicesGet,
  invoicesList,
  invoicesMissingChecks,
  invoicesMissingMentions,
  invoicesNextNumber,
  invoicesPost,
  invoicesRequestCheck,
  invoicesUpdate,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';
import { demoCustomers } from './clients.fixtures';
import { FORM_ORDERS, type DemoOrder, type OrdersState } from './commandes.fixtures';
import { refundsServer } from './refund.fixtures';
import { documentTotalsOf, lineAmountOf } from './wholesale/pricing';

export type DemoInvoice = NonNullable<OpOutput<typeof invoicesGet>>;

/**
 * invoices.aggregate as the server (registry/analysis.ts): no status filter = all but cancelled; credit notes
 * negative; openings (imported balances) left out; date = invoice date, else creation day; both ends kept.
 */
export function invoicesAggregateFixture(all: () => Iterable<DemoInvoice>): FixtureEntry {
  return fixture(invoicesAggregate, (q) => {
    const status = q.filters.filter((f) => f === 'draft' || f === 'posted' || f === 'cancelled') as string[];
    const kinds = q.filters.flatMap((f) => (f === 'invoices' ? ['invoice'] : f === 'credit_notes' ? ['credit_note'] : []));
    const day = (r: DemoInvoice) => r.invoiceDate ?? r.createdAt.slice(0, 10);
    const rows = [...all()].filter(
      (r) =>
        r.kind !== 'opening' &&
        (status.length ? status.includes(r.status) : r.status !== 'cancelled') &&
        (!kinds.length || kinds.includes(r.kind)) &&
        (q.dateFrom === null || day(r) >= q.dateFrom) &&
        (q.dateTo === null || day(r) <= q.dateTo),
    );
    const keyOf = (r: DemoInvoice, dim: string) =>
      dim === 'status' ? { key: r.status, label: r.status } : dim === 'customer' ? { key: r.customerId, label: r.customerName } : dim === 'month' ? { key: day(r).slice(0, 7), label: day(r).slice(0, 7) } : { key: day(r).slice(0, 4), label: day(r).slice(0, 4) };
    const cells = new Map<string, OpOutput<typeof invoicesAggregate>['cells'][number]>();
    const totals = { count: 0, htCentimes: 0, vatCentimes: 0, ttcCentimes: 0 };
    for (const r of rows) {
      const sgn = r.kind === 'credit_note' ? -1 : 1;
      const rk = keyOf(r, q.rows);
      const ck = q.cols ? keyOf(r, q.cols) : null;
      const id = `${rk.key}|${ck?.key ?? ''}`;
      const c = cells.get(id) ?? { rowKey: rk.key, rowLabel: rk.label, colKey: ck?.key ?? null, colLabel: ck?.label ?? null, count: 0, htCentimes: 0, vatCentimes: 0, ttcCentimes: 0 };
      for (const x of [c, totals]) {
        x.count += 1;
        x.htCentimes += sgn * r.htCentimes;
        x.vatCentimes += sgn * r.vatCentimes;
        x.ttcCentimes += sgn * r.ttcCentimes;
      }
      cells.set(id, c);
    }
    return { cells: [...cells.values()], truncated: false, totals };
  });
}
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
  draftZeroVat?: boolean;
  /** The draft of FORM_INVOICES comes from no order (typed lines, no item: nothing to deliver). */
  freeDraft?: boolean;
  /** W2-A: legal mentions the database would report missing per customer (rule keys seller.* / buyer.* / document.*):
   *  posting that customer's invoice answers missing_mentions, invoices.missing_mentions lists them. */
  missingMentions?: Record<string, string[]>;
  /** Block B5a: explicit missing checks override per invoiceId (for testing company_legal / customer / firstInvoice). */
  missingChecks?: Record<string, Partial<OpOutput<typeof invoicesMissingChecks>>>;
}

const LOCATION = '00000000-0000-4000-8000-000000000071';
const invoiceId = (n: number) => `00000000-0000-4000-8002-${String(n).padStart(12, '0')}`;
const noteLineId = (deliveryId: string, position: number) => `00000000-0000-4000-8003-${deliveryId.slice(-10)}${String(position).padStart(2, '0')}`;
/** An invoice line id (invoices.get lineId; credit_notes.create names it as invoiceLineId). */
export const invoiceLineId = (id: string, position: number) => `00000000-0000-4000-8007-${id.slice(-10)}${String(position).padStart(2, '0')}`;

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
    openingRef: null,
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
      lineId: invoiceLineId(FORM_INVOICES[kind], l.position),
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
      salesOrderLineId: l.orderLineId,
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
  if (invoiced) for (const kind of ['draft', 'posted'] as const) {
    const invoice = demoInvoice(kind, invoiced, opts.paymentsView ?? true);
    if (kind === 'draft' && opts.draftZeroVat) {
      const [first, ...rest] = invoice.lines;
      invoice.lines = [{ ...first!, vatRateBp: 0, vatCentimes: 0, ttcCentimes: first!.htCentimes }, ...rest];
      invoice.vatCentimes -= first!.vatCentimes;
      invoice.ttcCentimes -= first!.vatCentimes;
    }
    if (kind === 'draft' && opts.freeDraft) {
      invoice.salesOrderId = null;
      invoice.lines = invoice.lines.map((l) => ({ ...l, itemId: null, salesOrderLineId: null }));
    }
    invoices.set(invoice.id, invoice);
  }
  let seq = 0;
  let number = 11;

  const noteOf = (deliveryId: string): { order: DemoOrder; note: DemoOrder['deliveries'][number] } | null => {
    for (const order of orders.all()) {
      const note = order.deliveries.find((d) => d.id === deliveryId);
      if (note) return { order, note };
    }
    return null;
  };

  const noteInvoices = (noteId: string): DeliveryRow['invoices'] => {
    const inv = linked.has(noteId) ? invoices.get(linked.get(noteId)!) : undefined;
    return inv && inv.status !== 'cancelled' ? [{ id: inv.id, displayNumber: inv.displayNumber, status: inv.status }] : [];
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
    salesOrderDisplayNumber: order.displayNumber,
    toInvoice: note.status === 'posted' && !linked.has(note.id) && order.invoiceStatus === 'to_invoice',
    createdAt: '2026-11-16T11:00:00Z',
    // 0220: the live invoice the note was invoiced on (cancel_draft unlinks it)
    invoices: noteInvoices(note.id),
  });

  const allNotes = () => orders.all().flatMap((o) => (o.status === 'cancelled' ? [] : o.deliveries.map((n) => rowOf(o, n))));

  /**
   * The order once a draft carries `qtyOf(line)` (line unit) of its lines: the database counts drafts as
   * invoiced. Base figures follow the line's base / line ratio. Test data only.
   */
  const invoicedOrder = (o: DemoOrder, inv: DemoInvoice, qtyOf: (l: DemoOrder['lines'][number]) => number): DemoOrder => {
    const lines = o.lines.map((l) => {
      const q = qtyOf(l);
      if (q <= 0) return l;
      const ratio = Number(l.toInvoiceLineQty) > 0 ? Number(l.toInvoiceQty) / Number(l.toInvoiceLineQty) : 1;
      return {
        ...l,
        invoicedQty: (Number(l.invoicedQty) + q * ratio).toFixed(3),
        invoicedLineQty: (Number(l.invoicedLineQty) + q).toFixed(3),
        toInvoiceQty: Math.max(Number(l.toInvoiceQty) - q * ratio, 0).toFixed(3),
        toInvoiceLineQty: Math.max(Number(l.toInvoiceLineQty) - q, 0).toFixed(3),
      };
    });
    const left = lines.some((l) => Number(l.toInvoiceLineQty) > 0);
    const all = lines.every((l) => Number(l.invoicedLineQty) >= Number(l.qty));
    return {
      ...o,
      invoiceStatus: left ? 'to_invoice' : all ? 'fully_invoiced' : 'nothing_to_invoice',
      toInvoiceQty: lines.reduce((n, l) => n + Number(l.toInvoiceQty), 0).toFixed(3),
      toInvoiceHtCentimes: lines.reduce((n, l) => n + Math.round(Number(l.toInvoiceLineQty) * l.unitPriceCentimes), 0),
      lines,
      invoices: [...o.invoices, { id: inv.id, kind: 'invoice', displayNumber: inv.displayNumber, status: inv.status, isDeposit: false }],
      // 1568: ordinary invoicing takes room from a new deposit
      depositRoomCentimes: Math.max((o.depositRoomCentimes ?? 0) - inv.ttcCentimes, 0),
    };
  };

  const amounts = (qty: number, price: number, rate: number) => {
    const ht = lineAmountOf(qty, price);
    const vat = Math.round((ht * rate) / 10000);
    return { htCentimes: ht, vatCentimes: vat, ttcCentimes: ht + vat };
  };

  type NewLine = Omit<DemoInvoice['lines'][number], 'lineId' | 'position'>;

  /** A new draft with its line ids and W3-A4 per-rate VAT totals. */
  const draftOf = (customer: { id: string; name: string }, salesOrderId: string | null, dates: { invoiceDate: string | null; dueDate: string | null }, lines: NewLine[]): DemoInvoice => {
    const id = invoiceId(++seq);
    const doc = documentTotalsOf(
      lines.map((l) => ({ amountCentimes: l.htCentimes, vatRateBp: l.vatRateBp })),
      false,
    );
    const numbered = lines.map((l, n) => ({ ...l, ...doc.lines[n]!, lineId: invoiceLineId(id, n + 1), position: n + 1 }));
    return {
      id,
      kind: 'invoice',
      status: 'draft',
      number: null,
      year: null,
      displayNumber: null,
      openingRef: null,
      invoiceDate: dates.invoiceDate,
      dueDate: dates.dueDate,
      customerId: customer.id,
      customerName: customer.name,
      salesOrderId,
      htCentimes: doc.htCentimes,
      vatCentimes: doc.vatCentimes,
      ttcCentimes: doc.ttcCentimes,
      createdAt: `${today}T09:00:00Z`,
      openCentimes: null,
      paymentState: null,
      overdueDays: null,
      pricesIncludeVat: false,
      creditCentimes: null,
      payments: [],
      lines: numbered,
    };
  };

  /** invoices.create from an order (0077): lines naming its order lines, each up to its toInvoice figure (drafts counted). */
  function create(i: OpInput<typeof invoicesCreate>): Answer {
    const { clientEventId, ...content } = i;
    const hash = JSON.stringify(content);
    const seen = events.get(clientEventId);
    if (seen) return seen.hash === hash ? data({ id: seen.id }) : fail(400, 'invalid_event');
    const order = i.salesOrderId ? orders.orderOf(i.salesOrderId) : null;
    if (i.salesOrderId && (!order || order.status === 'cancelled')) return fail(404, 'not_found');
    if (order && order.customerId !== i.customerId) return fail(400, 'partner_mismatch');
    const asked = new Map<string, number>();
    for (const l of i.lines) {
      if (!l.salesOrderLineId) continue;
      if (!order?.lines.some((x) => x.orderLineId === l.salesOrderLineId)) return fail(404, 'not_found');
      asked.set(l.salesOrderLineId, (asked.get(l.salesOrderLineId) ?? 0) + l.qty);
    }
    for (const [id, q] of asked) if (q > Number(order!.lines.find((x) => x.orderLineId === id)!.toInvoiceLineQty) + 1e-9) return fail(400, 'over_invoiced');
    const lines: NewLine[] = i.lines.map((l) => ({
      itemId: l.itemId ?? null,
      description: l.description ?? '',
      unitId: l.unitId ?? null,
      qty: l.qty.toFixed(3),
      unitPriceCentimes: l.unitPriceCentimes,
      vatRateBp: l.vatRateBp,
      ...amounts(l.qty, l.unitPriceCentimes, l.vatRateBp),
      deliveryNoteLineId: null,
      salesOrderLineId: l.salesOrderLineId ?? null,
    }));
    const name = order?.customerName ?? demoCustomers().find((c) => c.id === i.customerId)?.name;
    if (name === undefined) return fail(404, 'not_found');
    const inv = draftOf({ id: i.customerId, name }, i.salesOrderId, i, lines);
    invoices.set(inv.id, inv);
    events.set(clientEventId, { hash, id: inv.id });
    if (order) {
      before.set(inv.id, [order]);
      orders.put(invoicedOrder(order, inv, (l) => asked.get(l.orderLineId) ?? 0));
    }
    return data({ id: inv.id });
  }

  const syncOrders = (inv: DemoInvoice) => {
    for (const o of orders.all()) {
      if (!o.invoices.some((x) => x.id === inv.id)) continue;
      orders.put({ ...o, invoices: o.invoices.map((x) => (x.id === inv.id ? { ...x, displayNumber: inv.displayNumber, status: inv.status } : x)) });
    }
  };

  /** 1568: a draft facture d'acompte on one open order (test data: same rounding rules as the brief, 0 % rates kept). */
  function createDeposit(i: OpInput<typeof invoicesCreateDeposit>): Answer {
    const { clientEventId, ...content } = i;
    const hash = JSON.stringify(content);
    const seen = events.get(clientEventId);
    if (seen) return seen.hash === hash ? data({ invoiceId: seen.id }) : fail(400, 'invalid_event');
    const order = orders.orderOf(i.salesOrderId);
    if (!order) return fail(404, 'not_found');
    if (order.status !== 'open') return fail(409, 'invalid_transition');
    const ttc = i.mode === 'percent' ? Number((BigInt(order.ttcCentimes) * BigInt(i.percentBp!) * 2n + 10000n) / 20000n) : i.amountTtcCentimes!;
    if (ttc > (order.depositRoomCentimes ?? 0)) return fail(400, 'deposit_over_order');
    // split per rate pro rata to the order's TTC per rate, largest remainder
    const byRate = new Map<number, number>();
    for (const l of order.lines) byRate.set(l.vatRateBp, (byRate.get(l.vatRateBp) ?? 0) + l.ttcCentimes);
    const rates = [...byRate].sort(([a], [b]) => a - b);
    const parts = rates.map(([rate, t]) => ({ rate, exact: (ttc * t) / order.ttcCentimes }));
    const floor = parts.map((x) => ({ ...x, d: Math.floor(x.exact) }));
    let left = ttc - floor.reduce((n, x) => n + x.d, 0);
    for (const x of [...floor].sort((a, b) => b.exact - b.d - (a.exact - a.d))) if (left-- > 0) x.d += 1;
    const pct = i.mode === 'percent' ? `${(i.percentBp! / 100).toString().replace('.', ',')} %` : null;
    const id = invoiceId(++seq);
    const lines = floor.filter((x) => x.d > 0).map((x, n) => {
      const vat = Math.round((x.d * x.rate) / (10000 + x.rate));
      return {
        lineId: invoiceLineId(id, n + 1), position: n + 1, itemId: null,
        // the database's wording (1570 _create_deposit_invoice): "bon de commande", never a bare "commande" (T5)
        description: `${pct ? `Acompte de ${pct}` : 'Acompte'} sur le bon de commande ${order.displayNumber} du ${order.orderDate.split('-').reverse().join('/')} (TVA ${x.rate / 100} %)`,
        unitId: null, qty: '1.000', unitPriceCentimes: x.d, vatRateBp: x.rate, htCentimes: x.d - vat, vatCentimes: vat, ttcCentimes: x.d,
        deliveryNoteLineId: null, salesOrderLineId: null, deductsInvoiceId: null,
      };
    });
    const inv: DemoInvoice = {
      id, kind: 'invoice', status: 'draft', number: null, year: null, displayNumber: null, openingRef: null,
      invoiceDate: i.invoiceDate, dueDate: null, customerId: order.customerId, customerName: order.customerName, salesOrderId: order.id,
      htCentimes: lines.reduce((n, l) => n + l.htCentimes, 0), vatCentimes: lines.reduce((n, l) => n + l.vatCentimes, 0), ttcCentimes: ttc,
      createdAt: `${today}T09:00:00Z`, openCentimes: null, paymentState: null, overdueDays: null, pricesIncludeVat: true, creditCentimes: null, payments: [],
      isDeposit: true,
      depositOf: { salesOrderId: order.id, displayNumber: order.displayNumber, orderDate: order.orderDate, orderTtcCentimes: order.ttcCentimes, percentBp: null }, // 1568 keeps the percentage in the line text only (null today)
      deductions: [],
      lines,
    };
    invoices.set(id, inv);
    events.set(clientEventId, { hash, id });
    orders.put({
      ...order,
      depositsLiveCentimes: (order.depositsLiveCentimes ?? 0) + ttc,
      depositRoomCentimes: Math.max((order.depositRoomCentimes ?? 0) - ttc, 0),
      invoices: [...order.invoices, { id, kind: 'invoice', displayNumber: null, status: 'draft', isDeposit: true }],
    });
    return data({ invoiceId: id });
  }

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
    // the note's delivered lines, each for what is still to invoice of its order line
    const onNote = (l: DemoOrder['lines'][number]) => l.deliveredQty !== null && Number(l.deliveredQty) > 0 && Number(l.toInvoiceLineQty) > 0;
    const lines: NewLine[] = notes.flatMap(({ order, note }) =>
      order.lines.filter(onNote).map((l) => ({
        itemId: l.itemId,
        description: l.description,
        unitId: l.unitId,
        qty: l.toInvoiceLineQty,
        unitPriceCentimes: l.unitPriceCentimes,
        vatRateBp: l.vatRateBp,
        ...amounts(Number(l.toInvoiceLineQty), l.unitPriceCentimes, l.vatRateBp),
        deliveryNoteLineId: noteLineId(note.id, l.position),
        salesOrderLineId: l.orderLineId,
      })),
    );
    if (lines.length === 0) return fail(409, 'document_linked');
    const first = ordersOf[0]!;
    const inv = draftOf({ id: first.customerId, name: first.customerName }, ordersOf.length === 1 ? first.id : null, { invoiceDate: i.invoiceDate, dueDate: null }, lines);
    invoices.set(inv.id, inv);
    events.set(i.clientEventId, { hash, id: inv.id });
    for (const n of notes) linked.set(n.note.id, inv.id);
    before.set(inv.id, ordersOf);
    for (const o of ordersOf) orders.put(invoicedOrder(orders.orderOf(o.id)!, inv, (l) => (onNote(l) ? Number(l.toInvoiceLineQty) : 0)));
    return data({ id: inv.id });
  }

  /** invoices.update (0076): a draft invoice only; a key left out = unchanged; `lines` replaces them all. */
  const updates: OpInput<typeof invoicesUpdate>[] = [];
  function update(i: OpInput<typeof invoicesUpdate>): Answer {
    const inv = invoices.get(i.invoiceId);
    if (!inv) return fail(404, 'not_found');
    if (inv.status !== 'draft') return fail(409, 'already_decided');
    if (inv.kind !== 'invoice') return fail(400, 'invalid_event');
    const invoiceDate = i.invoiceDate !== undefined ? i.invoiceDate : inv.invoiceDate;
    const dueDate = i.dueDate !== undefined ? i.dueDate : inv.dueDate;
    if (invoiceDate && dueDate && dueDate < invoiceDate) return fail(400, 'invalid_date');
    let lines = inv.lines;
    if (i.lines) {
      if (inv.lines.some((l) => l.deliveryNoteLineId)) return fail(409, 'document_linked');
      const doc = documentTotalsOf(
        i.lines.map((l) => ({ amountCentimes: lineAmountOf(l.qty, l.unitPriceCentimes), vatRateBp: l.vatRateBp })),
        inv.pricesIncludeVat,
      );
      lines = i.lines.map((l, n) => ({
        lineId: invoiceLineId(inv.id, n + 1),
        position: n + 1,
        itemId: l.itemId ?? null,
        description: l.description ?? '',
        unitId: l.unitId ?? null,
        qty: l.qty.toFixed(3),
        unitPriceCentimes: l.unitPriceCentimes,
        vatRateBp: l.vatRateBp,
        ...doc.lines[n]!,
        deliveryNoteLineId: null,
        salesOrderLineId: l.salesOrderLineId ?? null,
      }));
    }
    if (i.vatExemptions) {
      const proof = new Map(i.vatExemptions.map((line) => [line.lineId, line]));
      lines = lines.map((line) => {
        const entry = proof.get(line.lineId);
        return entry ? { ...line, vatExemptionArticle: 'article' in entry ? entry.article : null, vatOutOfScope: 'outOfScope' in entry, vatExemptionReference: entry.reference } : line;
      });
    }
    const sum = (key: 'htCentimes' | 'vatCentimes' | 'ttcCentimes') => lines.reduce((n, l) => n + l[key], 0);
    invoices.set(inv.id, { ...inv, invoiceDate, dueDate, lines, htCentimes: sum('htCentimes'), vatCentimes: sum('vatCentimes'), ttcCentimes: sum('ttcCentimes') });
    updates.push(i);
    return data({ ok: true });
  }

  function post(i: OpInput<typeof invoicesPost>): Answer {
    const inv = invoices.get(i.invoiceId);
    if (!inv) return fail(404, 'not_found');
    if (inv.status !== 'draft') return fail(409, 'already_decided');
    if (!opts.live) return fail(409, 'not_live');
    if (opts.unchecked?.includes(inv.customerId)) return fail(409, 'check_required');
    if (opts.missingMentions?.[inv.customerId]?.length) return fail(400, 'missing_mentions');
    if (inv.lines.some((line) => line.vatRateBp === 0 && !line.vatExemptionArticle && !line.vatOutOfScope)) return fail(400, 'vat_exemption_required');
    // 0077: only a counter-sale item line (no order line, no note) ships at post and needs a location
    if (!i.deliverLocationId && inv.lines.some((l) => l.itemId && !l.isService && !l.salesOrderLineId && !l.deliveryNoteLineId)) return fail(400, 'delivery_required');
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
    // 1568: a posted deposit is there to deduct on the order
    if (done.isDeposit && done.salesOrderId) {
      const o = orders.orderOf(done.salesOrderId);
      if (o) orders.put({ ...o, depositsAvailableCentimes: (o.depositsAvailableCentimes ?? 0) + done.ttcCentimes });
    }
    return data({ number });
  }

  /**
   * 1571: a posted deposit's lines say what a credit note may still take (the line TTC minus the live credit notes on
   * it; this invented server makes no deduction from a deposit line).
   */
  function withCreditLeft(inv: DemoInvoice | null): DemoInvoice | null {
    if (!inv || !inv.isDeposit || inv.status !== 'posted') return inv;
    const taken = new Map<string, number>();
    for (const cn of invoices.values()) {
      if (cn.kind !== 'credit_note' || cn.status === 'cancelled') continue;
      for (const l of cn.lines) {
        const of = creditOf.get(l.lineId);
        if (of) taken.set(of, (taken.get(of) ?? 0) + l.ttcCentimes);
      }
    }
    return { ...inv, lines: inv.lines.map((l) => ({ ...l, creditLeftTtcCentimes: Math.max(l.ttcCentimes - (taken.get(l.lineId) ?? 0), 0) })) };
  }

  /** credit note line id -> the invoice line it credits */
  const creditOf = new Map<string, string>();
  let creditNumber = 0;
  /** invoice line id -> quantity on live (not cancelled) credit notes */
  const credited = () => {
    const m = new Map<string, number>();
    for (const cn of invoices.values()) {
      if (cn.kind !== 'credit_note' || cn.status === 'cancelled') continue;
      for (const l of cn.lines) {
        const of = creditOf.get(l.lineId);
        if (of) m.set(of, (m.get(of) ?? 0) + Number(l.qty));
      }
    }
    return m;
  };

  function createCredit(i: OpInput<typeof creditNotesCreate>): Answer {
    const { clientEventId, ...content } = i;
    const hash = JSON.stringify(content);
    const seen = events.get(clientEventId);
    if (seen) return seen.hash === hash ? data({ id: seen.id }) : fail(400, 'invalid_event');
    const inv = invoices.get(i.invoiceId);
    if (!inv || inv.kind !== 'invoice') return fail(404, 'not_found');
    if (inv.status !== 'posted') return fail(409, 'invalid_transition');
    const done = credited();
    const lines: NewLine[] = [];
    for (const want of i.lines) {
      const l = inv.lines.find((x) => x.lineId === want.invoiceLineId);
      if (!l) return fail(404, 'not_found');
      if ((done.get(l.lineId) ?? 0) + want.qty > Number(l.qty) + 1e-9) return fail(400, 'over_credit');
      const { lineId: _id, position: _p, ...copy } = l;
      lines.push({ ...copy, qty: want.qty.toFixed(3), ...amounts(want.qty, l.unitPriceCentimes, l.vatRateBp), deliveryNoteLineId: null, salesOrderLineId: null });
    }
    const cn: DemoInvoice = { ...draftOf({ id: inv.customerId, name: inv.customerName }, inv.salesOrderId, { invoiceDate: i.date, dueDate: null }, lines), kind: 'credit_note' };
    cn.lines.forEach((l, n) => creditOf.set(l.lineId, i.lines[n]!.invoiceLineId));
    invoices.set(cn.id, cn);
    events.set(clientEventId, { hash, id: cn.id });
    return data({ id: cn.id });
  }

  function postCredit(i: OpInput<typeof creditNotesPost>): Answer {
    const seen = events.get(i.clientEventId);
    if (seen) return seen.hash === i.creditNoteId ? data({ id: seen.id }) : fail(400, 'invalid_event');
    const cn = invoices.get(i.creditNoteId);
    if (!cn || cn.kind !== 'credit_note') return fail(404, 'not_found');
    if (cn.status !== 'draft') return fail(409, 'already_decided');
    if (!opts.live) return fail(409, 'not_live');
    creditNumber += 1;
    const pay = opts.paymentsView ?? true;
    invoices.set(cn.id, {
      ...cn,
      status: 'posted',
      number: creditNumber,
      year: 2026,
      displayNumber: `AV-2026-${String(creditNumber).padStart(4, '0')}`,
      invoiceDate: cn.invoiceDate ?? today,
      openCentimes: pay ? cn.ttcCentimes : null,
      paymentState: pay ? 'not_paid' : null,
      creditCentimes: pay ? 0 : null,
    });
    events.set(i.clientEventId, { hash: i.creditNoteId, id: cn.id });
    return data({ id: cn.id });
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
    const { pricesIncludeVat: _p, creditCentimes: _c, payments: _y, lines: _l, depositOf: _d, deductions: _x, ...r } = inv;
    return r;
  };

  const entries: FixtureEntry[] = [
    ...refundsServer().entries,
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
        .map((l) => ({ id: l.orderLineId, position: l.position, itemId: l.itemId!, description: l.description, unitId: l.unitId!, qty: l.deliveredLineQty!, salesOrderLineId: l.orderLineId, returnedQty: '0.000', draftReturnQty: '0.000' }));
      // 0168: no bon de retour in the invoicing fixtures (the line id stands in as the order line's: fixtures only)
      return { ...rowOf(f.order, f.note), locationId: LOCATION, lines, returns: [] };
    }),
    { op: invoicesCreate, answer: (i) => create(i as OpInput<typeof invoicesCreate>) },
    { op: invoicesCreateDeposit, answer: (i) => createDeposit(i as OpInput<typeof invoicesCreateDeposit>) },
    { op: invoicesCreateFromDeliveries, answer: (i) => createFromDeliveries(i as OpInput<typeof invoicesCreateFromDeliveries>) },
    fixture(invoicesGet, (i) => withCreditLeft(invoices.get(i.invoiceId) ?? null)),
    invoicesAggregateFixture(() => invoices.values()),
    { op: invoicesUpdate, answer: (i) => update(i as OpInput<typeof invoicesUpdate>) },
    fixture(invoicesList, (q) => {
      let rows = [...invoices.values()].map(row);
      const status = q.filters.filter((f) => f === 'draft' || f === 'posted' || f === 'cancelled');
      if (status.length) rows = rows.filter((r) => (status as string[]).includes(r.status));
      const kinds = q.filters.flatMap((f) => (f === 'invoices' ? ['invoice', 'opening'] : f === 'credit_notes' ? ['credit_note'] : []));
      if (kinds.length) rows = rows.filter((r) => kinds.includes(r.kind));
      // W3 payment filters, OR-ed (the server matches nothing for a caller without payments.view: open amounts null)
      const pay = q.filters.filter((f) => f === 'unpaid' || f === 'paid' || f === 'overdue');
      if (pay.length)
        rows = rows.filter(
          (r) =>
            (pay.includes('unpaid') && (r.openCentimes ?? 0) > 0) ||
            (pay.includes('paid') && (r.paymentState === 'paid' || r.paymentState === 'in_payment')) ||
            (pay.includes('overdue') && (r.overdueDays ?? 0) > 0),
        );
      if (q.search?.field === 'customer') rows = rows.filter((r) => r.customerName.toLowerCase().includes(q.search!.text.toLowerCase()));
      if (q.search?.field === 'customerId') rows = rows.filter((r) => r.customerId === q.search!.text);
      if (q.search?.field === 'number') rows = rows.filter((r) => r.displayNumber === q.search!.text || r.openingRef === q.search!.text);
      rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id.localeCompare(a.id)));
      const offset = q.offset ?? 0;
      const posted = rows.filter((r) => r.status === 'posted');
      const allOpenings = posted.length > 0 && posted.every((r) => r.kind === 'opening');
      const totals = {
        count: rows.length,
        htCentimes: allOpenings ? null : posted.filter((r) => r.kind !== 'opening').reduce((n, r) => n + r.htCentimes, 0),
        ttcCentimes: posted.reduce((n, r) => n + r.ttcCentimes, 0),
        openCentimes: opts.paymentsView === false ? null : rows.reduce((n, r) => n + (r.openCentimes ?? 0), 0),
      };
      return { rows: rows.slice(offset, offset + (q.limit ?? 80)), total: rows.length, groups: [], totals };
    }),
    { op: invoicesPost, answer: (i) => post(i as OpInput<typeof invoicesPost>) },
    {
      op: invoicesMissingChecks,
      answer: (i) => {
        const inv = invoices.get((i as OpInput<typeof invoicesMissingChecks>).invoiceId);
        if (!inv) return fail(404, 'not_found');
        const custom = opts.missingChecks?.[inv.id];
        const unchecked = (opts.unchecked ?? []).includes(inv.customerId);
        return data({
          companyLegal: custom?.companyLegal ?? false,
          companyLegalStatus: custom?.companyLegalStatus ?? 'approved',
          customer: custom?.customer ?? false,
          customerStatus: custom?.customerStatus ?? 'approved',
          firstInvoice: custom?.firstInvoice ?? unchecked,
          firstInvoiceStatus: custom?.firstInvoiceStatus ?? (unchecked ? 'none' : 'approved'),
          companyId: custom?.companyId ?? '00000000-0000-4000-8000-000000000001',
          customerId: custom?.customerId ?? inv.customerId,
        });
      },
    },
    {
      op: customersRequestCheck,
      answer: (i) => {
        const { customerId } = i as OpInput<typeof customersRequestCheck>;
        checkRequests.push(customerId);
        return data({ checkId: `00000000-0000-4000-8005-${String(checkRequests.length).padStart(12, '0')}` });
      },
    },
    {
      op: invoicesMissingMentions,
      answer: (i) => {
        const inv = invoices.get((i as OpInput<typeof invoicesMissingMentions>).invoiceId);
        if (!inv) return fail(404, 'not_found');
        return data({ missing: inv.status === 'posted' ? [] : (opts.missingMentions?.[inv.customerId] ?? []) });
      },
    },
    // 0946 (FW1): the number a draft would get now (the demo counters; no counter moves)
    {
      op: invoicesNextNumber,
      answer: (i) => {
        const inv = invoices.get((i as OpInput<typeof invoicesNextNumber>).invoiceId);
        if (!inv) return fail(404, 'not_found');
        if (inv.status !== 'draft' || inv.kind === 'opening') return data({ displayNumber: null });
        const credit = inv.kind === 'credit_note';
        return data({ displayNumber: `${credit ? 'AV' : 'FA'}-2026-${String((credit ? creditNumber : number) + 1).padStart(4, '0')}` });
      },
    },
    { op: creditNotesCreate, answer: (i) => createCredit(i as OpInput<typeof creditNotesCreate>) },
    // 0666: no lot-tracked line on the demo invoices (a test answers its own lots first)
    { op: creditNotesReturnLots, answer: () => data([]) },
    { op: creditNotesPost, answer: (i) => postCredit(i as OpInput<typeof creditNotesPost>) },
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

  return { entries, invoices, checkRequests, updates, created: () => seq };
}
