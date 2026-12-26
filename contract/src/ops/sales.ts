// Sales (Plan 4b S1; database: 0028 quotes / orders, 0029 + 0035 invoices). No total, VAT or number
// is computed outside the database: every amount here is read back from it.
// The invoice ops are the minimum the sales flow needs to reach the posting gates (not_live,
// check_required, pin_required); the rest of invoicing (lists, delivery notes) is S2.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, GroupKey, Id, IdAnswer, InvoicePolicy, listPage, listQuery, Expected, Ok, Qty, Revised, SavedDraft, Timestamp, WithRevision } from './common.js';

export const IsoDate = z.iso.date();
export const SalesPriceSource = z.enum(['manual', 'catalog', 'rule']);
export type SalesPriceSource = z.infer<typeof SalesPriceSource>;

/** One line as the app types it. Prices are HT or TTC as the company's setting says (0036: HT). */
export const SalesLineInput = z.strictObject({
  itemId: Id.optional(),
  description: z.string().trim().min(1).max(300).optional(),
  unitId: Id.optional(),
  qty: Qty,
  unitPriceCentimes: z.number().int().min(0),
  vatRateBp: z.number().int().min(0).max(10000),
});
/**
 * A quote line (0089, wholesale G2). unitPriceCentimes is the net (the only number the totals use). The
 * price list supplies defaults. A typed list price and/or discount wins when it gives the submitted net.
 * Rule attribution requires a matching, independently resolved proposal. Explicit edits clear the rule.
 * A net under the proposed price by more than the writer's discount limit -> discount_over_limit
 * (nothing saved; lines unchanged on a quote edit are not judged again). Free-text lines are never limited.
 */
export const QuoteLineInput = SalesLineInput.extend({
  /** An omitted item price uses the catalogue in the document's VAT mode. An unlabelled explicit price is manual. */
  unitPriceCentimes: SalesLineInput.shape.unitPriceCentimes.optional(),
  priceSource: SalesPriceSource.optional(),
  listPriceCentimes: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
  discountBp: z.number().int().min(0).max(10000).nullable().optional(),
  priceRuleId: Id.nullable().optional(),
});
/** On update an id identifies a saved line across moves. Null marks a new line. Omit untouched
 * prices and their source. An unlabelled change to the stored amount or discount is a manual edit. */
export const QuoteLineEdit = QuoteLineInput.extend({ quoteLineId: Id.nullable().optional() });
const Lines = z.array(QuoteLineInput).min(1).max(200);

export const QuoteStatus = z.enum(['draft', 'sent', 'accepted', 'refused', 'expired', 'cancelled']);

/**
 * 0166 (GW3): the document's salesperson (Vendeur) and his name. Always sent by the API; optional only so
 * older fixtures still parse.
 */
const Salesperson = {
  salespersonUserId: Id.nullable().optional(),
  salespersonName: z.string().nullable().optional(),
};

export const QuoteRow = z.strictObject({
  id: Id,
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  /** The printed number built by the database (0056: DV-YYYY-NNNN); null for a draft (shown as Brouillon / Nouveau). */
  displayNumber: z.string().nullable(),
  status: QuoteStatus,
  quoteDate: IsoDate.nullable(),
  validUntil: IsoDate.nullable(),
  customerId: Id,
  customerName: z.string(),
  htCentimes: z.number().int(),
  vatCentimes: z.number().int(),
  ttcCentimes: z.number().int(),
  createdAt: Timestamp,
});

/**
 * The clock of a list row (0057 app.record_activity_states): the worst planned activity of anyone on
 * that record, today = Africa/Casablanca. overdue = due before today, today = due today, planned = later,
 * none = no planned activity.
 */
export const ActivityState = z.enum(['none', 'overdue', 'today', 'planned']);

/** A quotes.list row: QuoteRow plus its activity clock (always sent; api test list-filters-shared). */
export const QuoteListRow = QuoteRow.extend({ activityState: ActivityState });

/** Company VAT pick list for non-shop members, including purchase and sale lines. */
export const vatRates = defineOp({
  name: 'vat.rates',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ rateBp: z.number().int(), label: z.string().nullable(), active: z.boolean() })),
});

/**
 * company.edit, fresh PIN. `create` is required. `create: true` ("Nouveau", 0653 app.create_vat_rate): adds the rate active; a rate
 * already in the list -> vat_rate_exists (nothing renamed). Otherwise ("Modifier", 0217 / 0653 app.set_vat_rate):
 * changes the label / active flag of the company's rate with this value (the rate is the key: a rate's value
 * never changes). From 2026 a rate outside 0 / 10 / 20 % cannot be created nor saved active -> vat_rate_retired.
 * No delete: a rate used on lines stays; inactive only hides it from new lines (invalid_rate on a new line).
 * Every company starts with 20, 10 and 0 % active and 14 / 7 % inactive (0217, 0653). Label: at most 60
 * characters; null or blank = none.
 */
export const vatSaveRate = defineOp({
  name: 'vat.save_rate',
  input: z.strictObject({
    rateBp: z.number().int().min(0).max(10000),
    label: z.string().trim().max(60).regex(/^[^\p{Cc}]*$/u).nullable(),
    active: z.boolean(),
    // required (review of PR #61): only the Taxes screen calls this op; no caller may rename by accident
    create: z.boolean(),
  }),
  output: IdAnswer,
  stepUp: true,
});

/**
 * sales.view. Filters: 'mine' (made by me) AND (any of the status filters, OR-ed). Search: customer
 * name (contains, case-insensitive) or number (DV-2026-0211, 2026-211, 211 or 0211; 0056). Groups: per customer or per status, with
 * count and HT / TTC sums from the database.
 */
export const QuotesQuery = listQuery({
  filters: ['mine', 'draft', 'sent', 'accepted', 'refused', 'expired', 'cancelled'],
  groupBys: ['customer', 'status'],
  searchFields: ['customer', 'number'],
  sortFields: ['date', 'number', 'customer', 'total', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
}).extend(GroupKey);
export const quotesList = defineOp({ name: 'quotes.list', input: QuotesQuery, output: listPage(QuoteListRow) });

export const QuoteLine = z.strictObject({
  position: z.number().int(),
  itemId: Id.nullable(),
  description: z.string(),
  unitId: Id.nullable(),
  qty: Decimal,
  unitPriceCentimes: z.number().int(),
  vatRateBp: z.number().int(),
  htCentimes: z.number().int(),
  vatCentimes: z.number().int(),
  ttcCentimes: z.number().int(),
  /** 0089: always sent by the API (null when not used); optional only so older fixtures still parse. */
  listPriceCentimes: z.number().int().nullable().optional(),
  discountBp: z.number().int().nullable().optional(),
  priceRuleId: Id.nullable().optional(),
  /** 0566: older lines and servers without this field use the catalogue. */
  priceSource: SalesPriceSource.optional(),
});

/** sales.view. One quote with its lines; null when it does not exist (or another company's). */
export const quotesGet = defineOp({
  name: 'quotes.get',
  input: z.strictObject({ quoteId: Id, withConfirmRevision: z.literal(true).optional(), ...WithRevision }),
  output: QuoteRow.extend({
    ...Revised,
    confirmRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    pricesIncludeVat: z.boolean(),
    projectId: Id.nullable(),
    /** The sales order made when the quote was accepted (quotes.accept / quotes.confirm), else null. */
    orderId: Id.nullable(),
    /** That order's printed number (BC-YYYY-NNNN), else null. */
    orderDisplayNumber: z.string().nullable(),
    cancelledAt: Timestamp.nullable(),
    lines: z.array(QuoteLine.extend({ quoteLineId: Id.optional() })),
    ...Salesperson,
    /** 0166: who wrote it ('rep' = drafted on the rep's phone) and when the rep submitted it to the office. */
    source: z.enum(['office', 'rep']).optional(),
    submittedAt: Timestamp.nullable().optional(),
  }).nullable(),
});

/** sales.manage. A draft quote; totals come from the database. */
export const quotesCreate = defineOp({
  name: 'quotes.create',
  input: z.strictObject({
    expectedPricesIncludeVat: z.boolean().optional(),
    customerId: Id,
    lines: Lines,
    projectId: Id.nullable().default(null),
    validUntil: IsoDate.nullable().default(null),
    /** Optional (0223): with it a repeat of the same call returns the same quote (app.create_quote_once). */
    clientEventId: Id.optional(),
  }),
  output: IdAnswer,
});

/** sales.manage. Omit lines for a header-only edit. clientEventId (1608, optional): a repeat is answered, not done twice. */
export const quotesUpdate = defineOp({
  name: 'quotes.update',
  input: z.strictObject({ quoteId: Id, lines: z.array(QuoteLineEdit).min(1).max(200).optional(), validUntil: IsoDate.nullable().default(null), clientEventId: Id.optional(), ...Expected }),
  output: SavedDraft,
});

/** sales.manage. draft -> sent: dated today, numbered by the database. */
export const quotesSend = defineOp({
  name: 'quotes.send',
  input: z.strictObject({ quoteId: Id, ...Expected }),
  output: z.strictObject({ number: z.number().int() }),
});

/** sales.manage. sent -> accepted: the database makes the sales order ("Bon de commande"). */
export const quotesAccept = defineOp({
  name: 'quotes.accept',
  input: z.strictObject({ quoteId: Id }),
  output: z.strictObject({ orderId: Id }),
});

/** sales.manage. sent -> refused. */
export const quotesRefuse = defineOp({ name: 'quotes.refuse', input: z.strictObject({ quoteId: Id }), output: Ok });

export const OrderRow = z.strictObject({
  id: Id,
  number: z.number().int(),
  year: z.number().int(),
  /** The printed number built by the database (0056: BC-YYYY-NNNN). */
  displayNumber: z.string(),
  status: z.enum(['open', 'closed', 'cancelled']),
  orderDate: IsoDate,
  customerId: Id,
  customerName: z.string(),
  quoteId: Id.nullable(),
  htCentimes: z.number().int(),
  vatCentimes: z.number().int(),
  ttcCentimes: z.number().int(),
  /** Invoice status badge ("À facturer" / "Entièrement facturé" / "Rien à facturer"); rule in the registry SQL. */
  invoiceStatus: z.enum(['to_invoice', 'fully_invoiced', 'nothing_to_invoice']),
  /** Quantity left to invoice, all lines (base units for items). */
  toInvoiceQty: Decimal,
  /** HT left to invoice, in proportion to each line's HT (rounded by the database). */
  toInvoiceHtCentimes: z.number().int(),
});

/**
 * sales.view. Sales orders. Filters: 'mine' AND (any status filter, OR-ed) AND 'to_invoice'
 * (invoiceStatus = to_invoice: the "Commandes à facturer" list). Search: customer name
 * (contains) or number (BC-2026-0211, 2026-211, 211 or 0211; 0056). Groups: per customer or status, with server sums.
 */
/** An orders.list row: OrderRow plus its activity clock (same rule as QuoteListRow). */
export const OrderListRow = OrderRow.extend({ activityState: ActivityState });

export const OrdersQuery = listQuery({
  filters: ['mine', 'open', 'closed', 'cancelled', 'to_invoice'],
  groupBys: ['customer', 'status'],
  searchFields: ['customer', 'number'],
  sortFields: ['date', 'number', 'customer', 'total', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
}).extend(GroupKey);
export const ordersList = defineOp({ name: 'orders.list', input: OrdersQuery, output: listPage(OrderListRow) });

/**
 * sales.view. One sales order (the same row and invoice status rule as orders.list) with its lines and
 * their progress: deliveredQty = on posted delivery notes (item lines; null for a service line: a line
 * without an item, or, since 1604, an item of type "service", which is never delivered),
 * invoicedQty = on live invoices (drafts included) minus POSTED credit notes (0077),
 * toInvoiceQty = max(basis - invoiced, 0), basis by the item's invoicePolicy (0077): delivered for
 * 'delivery', ordered for 'order' and for a service line (app.order_line_invoicing, the same figures
 * as the server's ceiling on invoices.create / update / post). Quantities in base units for
 * item lines. Its delivery notes and invoices / credit notes (all of them, cancelled ones too, with
 * their status) for the smart buttons. Null when it does not exist (or another company's).
 */
export const ordersGet = defineOp({
  name: 'orders.get',
  input: z.strictObject({ orderId: Id }),
  output: OrderRow.extend({
    /** 0059: locked beside the status (badge "Verrouillé"); cancel / close refused while true. */
    locked: z.boolean(),
    ...Salesperson,
    quoteDisplayNumber: z.string().nullable(),
    /** Price basis stored on the accepted order. Older replies do not support copying prices. */
    pricesIncludeVat: z.boolean().optional(),
    projectId: Id.nullable(),
    createdAt: Timestamp,
    lines: z.array(
      QuoteLine.extend({
        /** The order line id: invoices.create lines name it as salesOrderLineId (service lines included). */
        orderLineId: Id,
        orderedQty: Decimal,
        factorToBase: Decimal.nullable().optional(),
        /** 0077: the item's policy (the basis of toInvoiceQty); null for a service line. */
        invoicePolicy: InvoicePolicy.nullable(),
        deliveredQty: Decimal.nullable(),
        invoicedQty: Decimal,
        toInvoiceQty: Decimal,
        /**
         * The same three figures in the LINE unit (the unit of qty), to show beside qty: base figure
         * x qty / qty_base, 3 decimals; equal to the base figure when the line has no base quantity
         * (service line). deliveredLineQty is null where deliveredQty is null. The web never converts.
         */
        deliveredLineQty: Decimal.nullable(),
        availableLineQty: Decimal.nullable().optional(),
        invoicedLineQty: Decimal,
        toInvoiceLineQty: Decimal,
        /** Posted returns (delivery returns + credit notes with return to stock) in the line unit; returned goods are not re-delivered on the same line. */
        returnedLineQty: Decimal.optional(),
      }),
    ),
    deliveries: z.array(z.strictObject({ id: Id, displayNumber: z.string().nullable(), status: z.enum(['draft', 'posted', 'cancelled']) })),
    invoices: z.array(
      z.strictObject({
        id: Id,
        kind: z.enum(['invoice', 'credit_note']),
        displayNumber: z.string().nullable(),
        status: z.enum(['draft', 'posted', 'cancelled']),
        /** 1570: a facture d'acompte (invoices.create_deposit). Always sent by this API; optional so older answers still parse. */
        isDeposit: z.boolean().optional(),
      }),
    ),
    /**
     * 1570: TTC of the order's POSTED deposit invoices not yet taken by deduction lines on live (draft or posted)
     * invoices, credited deductions given back (what the next final invoice will deduct). 0 when none. Always sent by
     * this API; optional so older answers still parse.
     */
    depositsAvailableCentimes: z.number().int().nonnegative().optional(),
    /**
     * 1568 (app.order_deposit_totals): depositsLiveCentimes = TTC of the order's live deposits (draft + posted, minus
     * posted credit notes on them); depositRoomCentimes = the LARGEST TTC a new deposit may have now, inclusive
     * (max_new_deposit_ttc_centimes: order TTC minus live ordinary invoicing minus what live deposits still hold,
     * minus 1 centime because deposits stay strictly under; 0 = no deposit possible). The web shows these; it never
     * computes them. Always sent by this API; optional so older answers still parse.
     */
    depositsLiveCentimes: z.number().int().nonnegative().optional(),
    depositRoomCentimes: z.number().int().nonnegative().optional(),
  }).nullable(),
});

/** sales.manage. A draft invoice typed by hand or from an order (no number until posted). */
export const invoicesCreate = defineOp({
  name: 'invoices.create',
  input: z.strictObject({
    expectedPricesIncludeVat: z.boolean().optional(),
    /** 0074: replay-safe (a double click makes one draft). Same id + same content -> the same draft; other content -> invalid_event. */
    clientEventId: Id,
    customerId: Id,
    /** Lines may name the order line they invoice (invoice from an order, S2). */
    lines: z.array(SalesLineInput.extend({ salesOrderLineId: Id.optional() })).min(1).max(200),
    invoiceDate: IsoDate.nullable().default(null),
    dueDate: IsoDate.nullable().default(null),
    /** Invoice from a sales order (S2): the database checks customer and quantities (0077: each order line up to its basis by the item invoicePolicy, other live drafts counted -> 400 over_invoiced, no draft made). */
    salesOrderId: Id.nullable().default(null),
    /** 1627: the project (Marchés > Dossiers) it bills, same client; a project's invoice from an order takes the order's. */
    projectId: Id.optional(),
  }).refine((i) => i.projectId === undefined || i.salesOrderId === null),
  output: IdAnswer,
});

/**
 * sales.manage, no PIN (1568 app.create_deposit_invoice_once). A DRAFT facture d'acompte on one open (confirmed; locked
 * allowed) sales order: 'percent' -> TTC = round(order TTC x percentBp / 10000); 'amount' -> the typed TTC. Split over
 * the order's VAT rates pro rata to its TTC per rate (one line per rate, prices TTC). Same series and numbering as
 * every invoice; posted with invoices.post. Its HT goes to 4421 (customer advances) until a final invoice of the
 * order deducts it. Exactly one of percentBp / amountTtcCentimes, the one of the mode.
 * Errors: not_found (order); invalid_transition (order not open; a LOCKED open order takes deposits, it is still
 * invoiced, 0059); invalid_amount; deposit_over_order (above orders.get depositRoomCentimes: order TTC minus live
 * ordinary invoicing minus live deposits, strictly under; nothing made);
 * invalid_event (same clientEventId with other content). Same clientEventId + same content -> the same draft.
 */
export const invoicesCreateDeposit = defineOp({
  name: 'invoices.create_deposit',
  input: z
    .strictObject({
      clientEventId: Id,
      salesOrderId: Id,
      mode: z.enum(['percent', 'amount']),
      /** 1..9999 basis points (0,01 % .. 99,99 %); only with mode 'percent'. */
      percentBp: z.number().int().min(1).max(9999).optional(),
      /** TTC the customer pays, centimes > 0; only with mode 'amount'. */
      amountTtcCentimes: z.number().int().positive().optional(),
      invoiceDate: IsoDate.nullable().default(null),
    })
    .refine((i) =>
      i.mode === 'percent'
        ? i.percentBp !== undefined && i.amountTtcCentimes === undefined
        : i.amountTtcCentimes !== undefined && i.percentBp === undefined,
    ),
  output: z.strictObject({ invoiceId: Id }),
});

/**
 * sales.manage, no PIN (0076 app.update_invoice_draft over app.update_invoice). Edits a DRAFT invoice
 * (else 409 already_decided; a credit note -> 400 invalid_event). A key left out = unchanged; null
 * clears invoiceDate / dueDate / paymentTermsText. `lines` replaces every line (not on an invoice
 * made from delivery notes: 409 document_linked). Lines naming an order line may not take that line
 * above what is left to invoice (orders.get toInvoiceQty, this draft's own lines counted once):
 * 400 over_invoiced, nothing changed. A changed text (description, rate, terms) needs a new Checker
 * approval (invoices.request_check). clientEventId (1608, optional): a repeat is answered, not done twice.
 */
export const SalesVatExemptionArticle = z.enum(['91', '92', '94']);
const salesVatProof = { lineId: Id, reference: z.string().trim().min(1).max(300) };
const SalesVatExemptions = z.array(z.union([
  z.strictObject({ ...salesVatProof, article: SalesVatExemptionArticle }),
  z.strictObject({ ...salesVatProof, outOfScope: z.literal(true) }),
])).min(1);

export const invoicesUpdate = defineOp({
  name: 'invoices.update',
  input: z.strictObject({
    invoiceId: Id,
    invoiceDate: IsoDate.nullable().optional(),
    dueDate: IsoDate.nullable().optional(),
    paymentTermsText: z.string().trim().min(1).max(300).nullable().optional(),
    vatExemptions: SalesVatExemptions.optional(),
    lines: z.array(SalesLineInput.extend({ salesOrderLineId: Id.optional() })).min(1).max(200).optional(),
    clientEventId: Id.optional(),
    ...Expected,
  }),
  output: SavedDraft,
});

/** sales.manage. Sends the draft's text to the Checker (needed before a customer's first invoice). */
export const invoicesRequestCheck = defineOp({
  name: 'invoices.request_check',
  input: z.strictObject({ invoiceId: Id }),
  output: z.strictObject({ checkId: Id }),
});

const CheckState = z.enum(['none', 'waiting', 'approved', 'rejected', 'superseded']);

/**
 * sales.view (0773). Which of the three pre-posting checks (company_legal, customer, first invoice)
 * are still missing for a draft invoice, with each check's current status so the UI can explain
 * and request the exact missing one(s).
 */
export const invoicesMissingChecks = defineOp({
  name: 'invoices.missing_checks',
  input: z.strictObject({ invoiceId: Id }),
  output: z.strictObject({
    companyLegal: z.boolean(),
    companyLegalStatus: CheckState,
    customer: z.boolean(),
    customerStatus: CheckState,
    firstInvoice: z.boolean(),
    firstInvoiceStatus: CheckState,
    companyId: Id,
    customerId: Id,
  }),
});

/**
 * sales.view (0029 app.invoice_missing_mentions; 0654). The required legal mentions an invoice / credit note still
 * lacks, as rule keys: 'seller.<field>' (our company's legal details), 'buyer.<field>' (the customer's),
 * 'document.due_date'. A draft is read from the live company / customer data, a posted one from its snapshots;
 * an opening item -> []. Read after a missing_mentions refusal to say which field is missing and whose.
 */
export const invoicesMissingMentions = defineOp({
  name: 'invoices.missing_mentions',
  input: z.strictObject({ invoiceId: Id }),
  output: z.strictObject({ missing: z.array(z.string().regex(/^(seller|buyer|document)\.[a-z0-9_.]+$/)) }),
});

/**
 * sales.post (0946 app.invoice_next_number; FW1, UX audit MOS-UX-004). The printed number a DRAFT invoice or credit
 * note will get if it is confirmed now: its counter's next number for the year of the date the posting will use,
 * in the company's format. A read: no lock, nothing written (another posting first takes it). Posted, cancelled or
 * opening -> displayNumber null. Shown on the confirmation sheet before invoices.post / credit_notes.post.
 */
export const invoicesNextNumber = defineOp({
  name: 'invoices.next_number',
  input: z.strictObject({ invoiceId: Id }),
  output: z.strictObject({ displayNumber: z.string().nullable() }),
});

/** sales.post (no PIN since the 2026-12-04 PIN reduction). Posts (numbers) the invoice; refused with not_live until the company's switch; 0077: 400 over_invoiced when an order line went above its basis since the draft (e.g. a delivery note cancelled). */
export const invoicesPost = defineOp({
  name: 'invoices.post',
  input: z.strictObject({
    invoiceId: Id,
    deliverLocationId: Id.nullable().default(null),
    vatExemptions: SalesVatExemptions.optional(),
    ...Expected,
  }),
  output: z.strictObject({ number: z.number().int() }),
});

/**
 * sales.manage. Confirmer: draft OR sent -> accepted + sales order in one transaction (a draft is
 * numbered and dated today exactly as quotes.send, then accepted; a failure leaves it a draft).
 * Errors: those of quotes.send / quotes.accept (already_decided on a decided or cancelled quote).
 * expectedRevision alone (1608, the screen): changed since -> draft_changed. With a clientEventId (1541, Mosaid IA): value_changed.
 */
export const quotesConfirm = defineOp({
  name: 'quotes.confirm',
  input: z.strictObject({ quoteId: Id, clientEventId: Id.optional(), ...Expected })
    .refine(i => i.clientEventId === undefined || i.expectedRevision !== undefined),
  output: z.strictObject({ orderId: Id }),
});

/** sales.manage. Annuler allows sent quotes. Supprimer requires a draft under the row lock. */
export const quotesCancel = defineOp({
  name: 'quotes.cancel',
  input: z.strictObject({ quoteId: Id, draftOnly: z.boolean().optional() }),
  output: Ok,
});

/**
 * sales.manage. Annuler: open -> cancelled (app.cancel_sales_order). The BC number is kept; the quote
 * behind it stays accepted. Errors: not_found; invalid_transition (not open, e.g. a second call, or
 * locked: unlock it first, 0059);
 * document_linked (a posted delivery note, or a draft / posted invoice made from it). No PIN and no
 * clientEventId: it moves no money or stock and goes one way only.
 */
export const ordersCancel = defineOp({ name: 'orders.cancel', input: z.strictObject({ orderId: Id }), output: Ok });

/**
 * sales.manage. NOT the lock (that is orders.lock): closes the undelivered rest, open -> closed
 * (app.close_sales_order), one way; draft delivery notes are cancelled with it (0058). No web button
 * any more (plan 4b lock verdict; may come back as "Solder le reliquat"). Errors: not_found,
 * invalid_transition (not open, or locked: 0059). A closed order takes no new delivery note but can
 * still be invoiced (api/test/orders-v4.test.ts, db/gaps/orders-cancel-close.md).
 */
export const ordersClose = defineOp({ name: 'orders.close', input: z.strictObject({ orderId: Id }), output: Ok });

/**
 * sales.manage. Verrouiller (0059, as Odoo): open AND unlocked -> locked. The order stays "Bon de
 * commande"; while locked, orders.cancel / orders.close answer invalid_transition; deliveries and
 * invoicing go on. Touches no delivery note. Errors: not_found, invalid_transition (already locked,
 * cancelled or closed). No PIN, no clientEventId (reversible, no money or stock).
 */
export const ordersLock = defineOp({ name: 'orders.lock', input: z.strictObject({ orderId: Id }), output: Ok });

/** sales.manage. Déverrouiller (0059): locked -> unlocked. Errors: not_found, invalid_transition (not locked). */
export const ordersUnlock = defineOp({ name: 'orders.unlock', input: z.strictObject({ orderId: Id }), output: Ok });

export const SALES_OPS = [
  ordersCancel,
  ordersClose,
  ordersLock,
  ordersUnlock,
  quotesConfirm,
  quotesCancel,
  vatRates,
  vatSaveRate,
  quotesList,
  quotesGet,
  quotesCreate,
  quotesUpdate,
  quotesSend,
  quotesAccept,
  quotesRefuse,
  ordersList,
  ordersGet,
  invoicesCreate,
  invoicesCreateDeposit,
  invoicesUpdate,
  invoicesRequestCheck,
  invoicesMissingChecks,
  invoicesMissingMentions,
  invoicesNextNumber,
  invoicesPost,
] as const;
