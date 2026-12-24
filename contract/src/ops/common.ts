// Small shared shapes for the operations.
import { z } from 'zod';

export const Id = z.uuid();
export const IdAnswer = z.strictObject({ id: z.uuid() });
export const Ok = z.strictObject({ ok: z.literal(true) });
/**
 * 1608: the content of a draft as one opaque value. A *.get answers it (`revision`) only when asked with
 * `withRevision: true`: a page opened before the update refuses an answer with a key it does not know. The save, and
 * the button that sends / confirms / posts, give it back as `expectedRevision`: the draft changed since -> 409
 * draft_changed, nothing written. Left out (an older page, Mosaid IA, the connector, an import) = not checked. A save
 * asked with it answers the revision it left, and a repeat (same clientEventId) answers that same one again.
 */
export const Revision = z.string().regex(/^[a-f0-9]{64}$/);
export const WithRevision = { withRevision: z.literal(true).optional() };
export const Revised = { revision: Revision.optional() };
export const Expected = { expectedRevision: Revision.optional() };
export const SavedDraft = Ok.extend(Revised);
/** A decimal quantity as the database prints it (e.g. "12.500"): never a float on the way out. */
export const Decimal = z.string().regex(/^-?[0-9]+(\.[0-9]+)?$/);
/** ISO 8601 timestamp. */
export const Timestamp = z.string();
/** A photo reference: `file:<id>` from POST /v1/files, nothing else (0041). */
export const PhotoPath = z.string().trim().regex(/^file:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
export const Name = z.string().trim().min(1).max(120);
/**
 * 0077, invoice policy of an item (like Odoo, per product): order = "Quantités commandées" (an order
 * line may be invoiced up to the ordered quantity, delivered or not; the default for a new item),
 * delivery = "Quantités livrées" (up to the quantity on posted delivery notes). A service line
 * (no item) always follows the ordered quantity.
 */
export const InvoicePolicy = z.enum(['order', 'delivery']);
/** A quantity sent by the app (the database checks the sign and rounds to 3 decimals). */
export const QTY_MAX = 99_999_999_999;
export const Qty = z.number().finite().min(-QTY_MAX).max(QTY_MAX);
/** A quantity that must be above zero (same bound). */
export const PositiveQty = z.number().finite().positive().max(QTY_MAX);

// ---- lists (Plan 4b W-D4: search is not free-form on the server) ---------------------------------
// Every list op takes one ListQuery whose every value is an enum of THAT op; the API maps them inside
// one fixed parameterised statement. How an op's filters combine is written with the op.

type Tuple = readonly [string, ...string[]];
export const SortDir = z.enum(['asc', 'desc']);
export const LIST_MAX = 80;

export function listQuery<const F extends Tuple, const G extends Tuple, const S extends Tuple, const O extends Tuple>(d: {
  filters: F;
  groupBys: G;
  searchFields: S;
  sortFields: O;
  defaultSort: { field: O[number]; dir: 'asc' | 'desc' };
}) {
  return z.strictObject({
    filters: z.array(z.enum(d.filters)).max(d.filters.length).default([]),
    groupBy: z.enum(d.groupBys).nullable().default(null),
    search: z.strictObject({ field: z.enum(d.searchFields), text: z.string().trim().min(1).max(100) }).nullable().default(null),
    sort: z.strictObject({ field: z.enum(d.sortFields), dir: SortDir }).default(d.defaultSort as never),
    offset: z.number().int().min(0).max(1_000_000).default(0),
    limit: z.number().int().min(1).max(LIST_MAX).default(LIST_MAX),
  });
}

/**
 * One group of a grouped list: its key (null = "none"), a label, the row count and server sums
 * (null for lists without amounts, e.g. customers).
 */
export const ListGroup = z.strictObject({
  key: z.string().nullable(),
  label: z.string().nullable(),
  count: z.number().int(),
  htCentimes: z.number().int().nullable(),
  ttcCentimes: z.number().int().nullable(),
  /**
   * invoices.list / bills.list only (0076): the sum of openCentimes of the group's documents ("Montant
   * dû"); null when the caller may not see payment figures (payments.view / supplier_payments.view).
   * Absent on the other lists.
   */
  openCentimes: z.number().int().nullable().optional(),
});

/** Sums over the whole filtered set (all pages): same measures as the groups; null when the op has none. */
export const ListTotals = z.strictObject({
  count: z.number().int(),
  htCentimes: z.number().int().nullable(),
  ttcCentimes: z.number().int().nullable(),
  /** As ListGroup.openCentimes, over the whole filtered set. */
  openCentimes: z.number().int().nullable().optional(),
  /**
   * invoices.list / bills.list only: the posted (confirmed) opening balances of the filtered set. They carry one
   * amount (no HT / VAT split), so they are inside ttcCentimes (the Total column) but outside htCentimes. A summary
   * that shows HT and TTC side by side shows ttcCentimes - openingCentimes as TTC (the same documents as the HT) and
   * this sum apart. Sent only when the input asks for it (withOpening: true), absent otherwise and on the other lists.
   */
  openingCentimes: z.number().int().optional(),
});

/**
 * A page of rows, the total matching the filters, the groups when groupBy is set (else []), and the
 * totals of the whole filtered set (null for lists that do not give them yet).
 */
export function listPage<R extends z.ZodType>(row: R) {
  return z.strictObject({ rows: z.array(row), total: z.number().int(), groups: z.array(ListGroup), totals: ListTotals.nullable() });
}

/**
 * Open one group of a grouped list: only the rows whose key for the chosen groupBy equals `value`
 * (null = the "none" group). The value is a bound parameter compared with the key of that enum
 * dimension, never SQL. Requires groupBy.
 */
export const GroupKey = { groupKey: z.strictObject({ value: z.string().max(200).nullable() }).nullable().default(null) };

/** CGI art. 117: what a company or a customer is when VAT is withheld at the source (0328, 1614). */
export const FiscalKind = z.enum(['PRIVATE_ASSUJETTI', 'PUBLIC_ENTITY', 'LARGE_CORP_ASSUJETTI', 'CREDIT_INSTITUTION', 'INSURER', 'INDIVIDUAL_SUPPLIER', 'OTHER']);
/** The nature of a bill or an invoice for the same rule. */
export const FiscalOperation = z.enum(['GOODS', 'EQUIPMENT_WORKS', 'LISTED_SERVICE']);
