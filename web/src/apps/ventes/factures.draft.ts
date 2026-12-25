// N2 (REVIEW STOP: money): a free-form draft invoice ("Nouveau" on Factures clients, invoices.create) and the edit
// of a DRAFT invoice from its form (invoices.update). What is sent, kept apart from the screens so it can be tested.
// Quantities and prices are parsed from what the person typed (views/form/parse.ts); live preview totals use the
// exact same BigInt half-away-from-zero per-rate VAT allocation as the database (wholesale/pricing.ts documentTotalsOf
// and lineAmountOf), and authoritative saved totals are read back with invoices.get. Both ops need sales.manage.
//
// Money-event rule (as comptabilite/money.tsx): one clientEventId per "Nouvelle facture" dialog, made when it opens.
// The first click fixes the request body; after a lost answer (network, 5xx, a broken answer) "Réessayer" sends the
// SAME id and the SAME body, so the database answers the same draft (0074 app.create_invoice_once: same id + same
// content -> the same draft). Only a refusal certain to have written nothing (the database raised before or during
// its write: the whole transaction, event row included, is rolled back; or the client refused the body before
// sending it) unlocks the fields and makes a new id. invalid_event is never renewed: the same id may already carry
// another content (the screen says to check the list first).
//
// invoices.update is not replay-guarded (the server's own words: sending the same content twice is harmless): no
// event id. It sends a header key only when it changed (absent = unchanged) and the lines only when one changed, so
// changing a date on an invoice made from delivery notes never sends lines (those are refused: document_linked).
// Lines made from an order keep their salesOrderLineId (the database checks what is left to invoice: over_invoiced).
import { invoicesCreate, QTY_MAX, type invoicesGet, type invoicesUpdate, type OpInput, type OpOutput } from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { parseMoney, parseQty, normalizeNumberText } from '../../views/form/parse';
import { documentTotalsOf, lineAmountOf, type DocumentVatLineInput } from './wholesale/pricing';

type Invoice = NonNullable<OpOutput<typeof invoicesGet>>;
export type NewInvoiceInput = Omit<OpInput<typeof invoicesCreate>, 'clientEventId'>;
export type InvoiceLineInput = NewInvoiceInput['lines'][number];
export type UpdateInput = OpInput<typeof invoicesUpdate>;

/** The contract's bounds (contract/src/ops/sales.ts SalesLineInput, invoices.create / update). */
export const MAX_LINES = 200;
export const MAX_DESCRIPTION = 300;

/** One line as typed (text only); parsed when the request is built. */
export interface TypedLine {
  itemId: string | null;
  description: string;
  qty: string;
  unitId: string | null;
  price: string;
  vatRateBp: string | null;
  /** From invoices.get: the order line this line invoices (kept as is; the server checks the ceiling). */
  salesOrderLineId?: string | null;
}

/** Why a request is not built (said under the lines; nothing is sent). 'priceDot': "12.500" (a dot then 3 digits) is ambiguous. */
export type LineProblem = 'noLines' | 'tooMany' | 'description' | 'qty' | 'price' | 'priceDot' | 'vat';
export type NewInvoiceProblem = 'customer' | 'dates' | LineProblem;

/** The quantity's bound (contract/src/ops/common.ts QTY_MAX; the database's numeric(14,3)). */
export const MAX_QTY = QTY_MAX;

/**
 * A typed quantity: a number above 0, at most 3 decimals (the database keeps 3: a 4th decimal is refused here,
 * never rounded silently), not above the contract's bound. null = not valid.
 */
export function qtyOf(text: string): number | null {
  const parsed = parseQty(text);
  if (parsed === null || parsed <= 0 || parsed > MAX_QTY) return null;
  const decimals = normalizeNumberText(text).replace(',', '.').split('.')[1] ?? '';
  return decimals.length > 3 ? null : parsed;
}

/**
 * "12.500" or "1.234": one dot followed by exactly 3 digits. parse.ts reads the dot as a thousands mark (12500,00),
 * a person may have meant 12,50: refused for the price field so the person types a comma for the centimes.
 */
export function priceDotAmbiguous(text: string): boolean {
  return /^\d+\.\d{3}$/.test(normalizeNumberText(text, ',').replace(/(?:dhs|dh|mad)$/i, ''));
}

/** One typed line -> the op's line, or why not. A blank description is left out only on an item line (the item's name is used). */
export function lineInput(l: TypedLine): InvoiceLineInput | LineProblem {
  const description = l.description.trim();
  if (!l.itemId && !description) return 'description';
  if (description.length > MAX_DESCRIPTION) return 'description';
  const qty = qtyOf(l.qty);
  if (qty === null) return 'qty';
  if (priceDotAmbiguous(l.price)) return 'priceDot';
  const price = parseMoney(l.price);
  if (price === null) return 'price';
  if (l.vatRateBp === null || !/^\d+$/.test(l.vatRateBp)) return 'vat';
  const vatRateBp = Number(l.vatRateBp);
  if (vatRateBp > 10000) return 'vat';
  return {
    ...(l.itemId ? { itemId: l.itemId } : {}),
    ...(description ? { description } : {}),
    ...(l.unitId ? { unitId: l.unitId } : {}),
    qty,
    unitPriceCentimes: price,
    vatRateBp,
    ...(l.salesOrderLineId ? { salesOrderLineId: l.salesOrderLineId } : {}),
  };
}

/**
 * Another item on a line: the old item's name as the description goes (the database writes the new item's name);
 * a description the person typed stays and `kept` says so (the screen tells the person to check it).
 * oldName null = the old item's name is not known: a non-blank description is kept and said.
 */
export function descriptionAfterItemChange(description: string, oldName: string | null): { description: string; kept: boolean } {
  const d = description.trim();
  if (d === '' || (oldName !== null && d === oldName.trim())) return { description: '', kept: false };
  return { description, kept: true };
}

/** Every line, in order, or the first problem. */
export function linesInput(lines: readonly TypedLine[]): { lines: InvoiceLineInput[] } | { error: LineProblem } {
  if (lines.length === 0) return { error: 'noLines' };
  if (lines.length > MAX_LINES) return { error: 'tooMany' };
  const out: InvoiceLineInput[] = [];
  for (const l of lines) {
    const r = lineInput(l);
    if (typeof r === 'string') return { error: r };
    out.push(r);
  }
  return { lines: out };
}

/** A due date before the invoice date (both ISO, so the text order is the date order); the database refuses it too (invalid_date). */
export const datesInvalid = (invoiceDate: string | null, dueDate: string | null): boolean => invoiceDate !== null && dueDate !== null && dueDate < invoiceDate;

/** The "Nouvelle facture" request: a draft with no order (salesOrderId null), or why it is not sent. */
export function planNewInvoice(customerId: string | null, dates: { invoiceDate: string | null; dueDate: string | null }, lines: readonly TypedLine[]): { input: NewInvoiceInput } | { error: NewInvoiceProblem } {
  if (!customerId) return { error: 'customer' };
  const built = linesInput(lines.map((l) => ({ ...l, salesOrderLineId: null })));
  if ('error' in built) return built;
  if (datesInvalid(dates.invoiceDate, dates.dueDate)) return { error: 'dates' };
  return { input: { customerId, lines: built.lines, invoiceDate: dates.invoiceDate, dueDate: dates.dueDate, salesOrderId: null } };
}

// ---- FW1 (UX audit MOS-UX-008 / 013): every problem at once, on its own line and field ------------------------

/** The typed fields of a line that can be wrong (the item and the unit are picked from lists). */
export type LineField = 'description' | 'qty' | 'price' | 'vat';
/** What is wrong with one field: the LineProblem codes, plus a negative price and a too-long description said apart. */
export type FieldProblem = Exclude<LineProblem, 'noLines' | 'tooMany'> | 'priceNegative' | 'descriptionLong';

/**
 * A line the person never touched: no item, no description, no price (the quantity 1 and the VAT 20 % are the
 * defaults). As on the quote form (devis.form.ts isBlankLine), it is left out instead of blocking the creation.
 */
export const untouchedLine = (l: TypedLine): boolean => !l.itemId && !l.description.trim() && !l.price.trim();

/**
 * UX-02: whether a line has ANY user edit compared to a fresh blank line (including quantity, unit, or VAT rate).
 * Used by the leave-guard so changing qty / unit / VAT is never silently discarded on Escape or cancel.
 */
export const lineModified = (l: TypedLine, defaultVatRateBp: string): boolean =>
  !untouchedLine(l) || l.qty.trim() !== '1' || l.unitId !== null || l.vatRateBp !== defaultVatRateBp;

export interface NewInvoiceTotalsPreview {
  htCentimes: number;
  vatCentimes: number;
  ttcCentimes: number;
  byRate: Array<{ vatRateBp: number; htCentimes: number; vatCentimes: number; ttcCentimes: number }>;
  /** Number of lines included in the preview (valid qty, price, and VAT rate). */
  computedCount: number;
  /** True when at least one touched line is missing or has an invalid qty, price, or VAT rate. */
  incomplete: boolean;
}

/**
 * UX-02: live HT / TVA / TTC preview for "Nouvelle facture", using exact integer-centimes half-away-from-zero math
 * and per-rate VAT rounding (wholesale/pricing.ts lineAmountOf + documentTotalsOf) matching app.create_invoice
 * (0735 app._doc_vat_allocate) to the centime. Untouched empty lines are ignored; partially filled or invalid lines
 * flag `incomplete` without breaking the preview of valid lines.
 */
export function previewNewInvoiceTotals(lines: readonly TypedLine[], pricesIncludeVat = false): NewInvoiceTotalsPreview {
  const entries: DocumentVatLineInput[] = [];
  let incomplete = false;
  for (const l of lines) {
    if (untouchedLine(l)) continue;
    const qty = qtyOf(l.qty);
    if (qty === null || priceDotAmbiguous(l.price)) {
      incomplete = true;
      continue;
    }
    const price = parseMoney(l.price);
    if (price === null || l.vatRateBp === null || !/^\d+$/.test(l.vatRateBp)) {
      incomplete = true;
      continue;
    }
    const vatRateBp = Number(l.vatRateBp);
    if (vatRateBp > 10000) {
      incomplete = true;
      continue;
    }
    const amountCentimes = lineAmountOf(qty, price);
    if (!Number.isSafeInteger(amountCentimes)) {
      incomplete = true;
      continue;
    }
    entries.push({ amountCentimes, vatRateBp });
  }
  if (entries.length === 0) {
    return { htCentimes: 0, vatCentimes: 0, ttcCentimes: 0, byRate: [], computedCount: 0, incomplete };
  }
  const doc = documentTotalsOf(entries, pricesIncludeVat);
  if (!Number.isSafeInteger(doc.htCentimes) || !Number.isSafeInteger(doc.vatCentimes) || !Number.isSafeInteger(doc.ttcCentimes)) {
    return { htCentimes: 0, vatCentimes: 0, ttcCentimes: 0, byRate: [], computedCount: 0, incomplete: true };
  }
  return {
    htCentimes: doc.htCentimes,
    vatCentimes: doc.vatCentimes,
    ttcCentimes: doc.ttcCentimes,
    byRate: doc.byRate,
    computedCount: entries.length,
    incomplete,
  };
}

/** Every problem of one typed line, by field (empty = the line is valid); the same rules as lineInput. */
export function lineFieldProblems(l: TypedLine): Partial<Record<LineField, FieldProblem>> {
  const out: Partial<Record<LineField, FieldProblem>> = {};
  const description = l.description.trim();
  if (!l.itemId && !description) out.description = 'description';
  else if (description.length > MAX_DESCRIPTION) out.description = 'descriptionLong';
  if (qtyOf(l.qty) === null) out.qty = 'qty';
  if (priceDotAmbiguous(l.price)) out.price = 'priceDot';
  else if (parseMoney(l.price) === null) out.price = /^\s*[-−]/.test(l.price) ? 'priceNegative' : 'price';
  if (l.vatRateBp === null || !/^\d+$/.test(l.vatRateBp) || Number(l.vatRateBp) > 10000) out.vat = 'vat';
  return out;
}

/** Everything wrong in the "Nouvelle facture" dialog, said at once (nothing is sent while one is there). */
export interface NewInvoiceCheck {
  customer: boolean;
  dates: boolean;
  /** Over the whole list: no line left once the untouched ones are out, or more than MAX_LINES. */
  list: 'noLines' | 'tooMany' | null;
  /** By line key: the fields that are wrong. Untouched lines are never listed. */
  lines: Record<string, Partial<Record<LineField, FieldProblem>>>;
  /** How many fields are wrong in all (the summary line says it). */
  count: number;
}

export function checkNewInvoice(customerId: string | null, dates: { invoiceDate: string | null; dueDate: string | null }, lines: readonly (TypedLine & { key: string })[]): NewInvoiceCheck {
  const kept = linesToSend(lines);
  const byLine: NewInvoiceCheck['lines'] = {};
  let count = 0;
  for (const l of kept) {
    const p = lineFieldProblems(l);
    const n = Object.keys(p).length;
    if (n > 0) {
      byLine[l.key] = p;
      count += n;
    }
  }
  const list = kept.length === 0 ? 'noLines' : kept.length > MAX_LINES ? 'tooMany' : null;
  const customer = !customerId;
  const badDates = datesInvalid(dates.invoiceDate, dates.dueDate);
  count += (customer ? 1 : 0) + (badDates ? 1 : 0) + (list ? 1 : 0);
  return { customer, dates: badDates, list, lines: byLine, count };
}

/** The lines the dialog sends: the untouched ones left out. */
export function linesToSend<L extends TypedLine>(lines: readonly L[]): L[] {
  return lines.filter((l) => !untouchedLine(l));
}

/** ISO day + n days (the due date the customer's payment terms give; display only, the database resolves its own). */
export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ---- refusals of invoices.create ----------------------------------------------------------------

/** The refusals the dialog says in plain French (catalogue ventes:newInvoice.refusal.*); anything else is 'other'. */
export const CREATE_REFUSALS = [
  'network',
  'forbidden',
  'not_found',
  'partner_mismatch',
  'invalid_date',
  'invalid_quantity',
  'invalid_amount',
  'invalid_rate',
  'no_conversion',
  'vat_rate_retired',
  'price_required',
  'price_basis_changed',
  'invalid_input',
  'invalid_event',
  'other',
] as const;
export type CreateRefusal = (typeof CREATE_REFUSALS)[number];

export function createRefusalOf(e: unknown): CreateRefusal {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.status === 403) return 'forbidden';
  // bad_answer (a 2xx with a broken body: it may have been written), unknown_code, anything else: 'other'
  return (CREATE_REFUSALS as readonly string[]).includes(e.code) ? (e.code as CreateRefusal) : 'other';
}

/**
 * Refusals certain to have written nothing: the client refused the body before sending it (invalid_input), the
 * permission check (403), or the database raised (app.create_invoice: customer / item / unit not found, a due date
 * before the invoice date, a quantity, unit, price or rate refused) and rolled back the whole transaction, event row
 * included. Only these make a new event id. Kept: network, 'other' (bad_answer, unknown codes) and invalid_event.
 */
export const CREATE_NOTHING_WRITTEN: readonly CreateRefusal[] = ['forbidden', 'not_found', 'partner_mismatch', 'invalid_date', 'invalid_quantity', 'invalid_amount', 'invalid_rate', 'no_conversion', 'vat_rate_retired', 'price_required', 'price_basis_changed', 'invalid_input'];

/** Asking again with the same id and body can help (and can never make a second draft). */
export const createRetryable = (r: CreateRefusal): boolean => !CREATE_NOTHING_WRITTEN.includes(r) && r !== 'invalid_event';

export type SendResult = { id: string } | { problem: NewInvoiceProblem } | { refusal: CreateRefusal };

/**
 * One "Nouvelle facture" dialog's write: its event id (made when the dialog opens) and the body fixed by the first
 * send. A retry sends both again unchanged; a refusal that wrote nothing frees the body and makes a new id.
 */
export class NewInvoiceWrite {
  private id: string;
  private body: NewInvoiceInput | null = null;
  constructor(private readonly make: () => string = () => crypto.randomUUID()) {
    this.id = make();
  }

  get eventId(): string {
    return this.id;
  }

  /** A body is fixed (sent once without a certain "nothing written"): the fields stay locked. */
  get fixed(): boolean {
    return this.body !== null;
  }

  /** Sends the fixed body, or builds it from `plan` when none is fixed yet (a problem sends nothing). */
  async send(client: ApiClient, plan: () => { input: NewInvoiceInput } | { error: NewInvoiceProblem }): Promise<SendResult> {
    if (!this.body) {
      const p = plan();
      if ('error' in p) return { problem: p.error };
      this.body = p.input;
    }
    try {
      const { id } = await client.callOp(invoicesCreate, { clientEventId: this.id, ...this.body });
      return { id };
    } catch (e) {
      const refusal = createRefusalOf(e);
      if (CREATE_NOTHING_WRITTEN.includes(refusal)) {
        this.body = null;
        this.id = this.make();
      }
      return { refusal };
    }
  }
}

// ---- invoices.update (the draft's form) --------------------------------------------------------------

/** The form's draft of a draft invoice (header and typed lines). */
export interface EditDraft {
  invoiceDate: string | null;
  dueDate: string | null;
  lines: readonly TypedLine[];
}

/**
 * The draft invoices.get gives (lines as the form shows them for typing; nothing rounded). 1568: deduction lines
 * (deductsInvoiceId) are the database's, never typed nor sent: left out.
 */
export function typedLinesOf(rec: Invoice, fmt: { qty: (decimal: string) => string; price: (centimes: number) => string }): TypedLine[] {
  return rec.lines.filter((l) => !l.deductsInvoiceId).map((l) => ({
    itemId: l.itemId,
    description: l.description,
    qty: fmt.qty(l.qty),
    unitId: l.unitId,
    price: fmt.price(l.unitPriceCentimes),
    vatRateBp: String(l.vatRateBp),
    salesOrderLineId: l.salesOrderLineId,
  }));
}

type Totals = Pick<Invoice, 'htCentimes' | 'vatCentimes' | 'ttcCentimes'>;
const sameTotals = (a: Totals, b: Totals): boolean => a.htCentimes === b.htCentimes && a.vatCentimes === b.vatCentimes && a.ttcCentimes === b.ttcCentimes;

/** The same lines with the VAT rounded line by line, as the drafts made before 0735 keep it (invoices.vat_rounding = 'line'). */
function totalsByLine(lines: readonly TypedLine[], pricesIncludeVat: boolean): Totals {
  const each = lines.map((l) => previewNewInvoiceTotals([l], pricesIncludeVat));
  const sum = (key: keyof Totals) => each.reduce((s, x) => s + x[key], 0);
  return { htCentimes: sum('htCentimes'), vatCentimes: sum('vatCentimes'), ttcCentimes: sum('ttcCentimes') };
}

/**
 * HT / TVA / TTC of the draft on screen before it is saved, only when they are certain to be what app.save_invoice_draft
 * then writes; null = not certain, the sheet shows the saved totals and says so. What the database works out itself:
 * - an invoice of an order: the deposits deducted again (_invoice_apply_deposits), the order line's price before
 *   discount and its Rem.% (_write_invoice_lines): never shown;
 * - deduction lines, a deposit invoice's lines, lines of a delivery note: written or refused by the database: never shown;
 * - each line qty x price rounded once, then the VAT, per rate or (older drafts) per line. Which one is not in
 *   invoices.get: it is the one that gives the saved totals; when both do, both must give the same new totals.
 */
export function editedTotals(rec: Invoice, before: readonly TypedLine[], now: readonly TypedLine[]): Totals | null {
  if (!editableInvoice(rec) || rec.isDeposit || rec.salesOrderId || (rec.deductions ?? []).length > 0) return null;
  if (rec.lines.some((l) => l.salesOrderLineId || l.deliveryNoteLineId || l.deductsInvoiceId || l.discountBp || (l.listPriceCentimes ?? null) !== null)) return null;
  if (now.some((l) => l.salesOrderLineId) || 'error' in linesInput(before) || 'error' in linesInput(now)) return null;
  const incl = rec.pricesIncludeVat;
  const [first, ...others] = [previewNewInvoiceTotals, totalsByLine].filter((f) => sameTotals(f(before, incl), rec)).map((f) => f(now, incl));
  if (!first || others.some((o) => !sameTotals(o, first))) return null;
  return { htCentimes: first.htCentimes, vatCentimes: first.vatCentimes, ttcCentimes: first.ttcCentimes };
}

/**
 * The invoices.update request: a header key only when it changed, the lines only when one of them changed (then
 * every line, which replaces them all). `before` = the lines as invoices.get gave them (typedLinesOf).
 */
export function updateInput(rec: Invoice, draft: EditDraft, before: readonly TypedLine[]): { input: UpdateInput } | { error: LineProblem | 'dates' } {
  if (datesInvalid(draft.invoiceDate, draft.dueDate)) return { error: 'dates' };
  const now = linesInput(draft.lines);
  if ('error' in now) return now;
  const was = linesInput(before);
  const changed = 'error' in was || JSON.stringify(was.lines) !== JSON.stringify(now.lines);
  return {
    input: {
      invoiceId: rec.id,
      ...(draft.invoiceDate !== rec.invoiceDate ? { invoiceDate: draft.invoiceDate } : {}),
      ...(draft.dueDate !== rec.dueDate ? { dueDate: draft.dueDate } : {}),
      ...(changed ? { lines: now.lines } : {}),
    },
  };
}

/**
 * The saved lines' text changed (a description, a VAT rate, a line added or removed): 0031 app.update_invoice bumps
 * text_rev and supersedes a waiting check, so the Checker may have to approve the invoice again before Confirmer.
 */
export function textChanged(before: readonly TypedLine[], after: readonly TypedLine[], nameOf: (itemId: string) => string | undefined = () => undefined): boolean {
  // an item line left without a description takes the item's name (the database): compared as that name when known
  const shown = (l: TypedLine) => l.description.trim() || (l.itemId ? (nameOf(l.itemId)?.trim() ?? '') : '');
  const text = (ls: readonly TypedLine[]) => JSON.stringify(ls.map((l) => [shown(l), l.vatRateBp]));
  return text(before) !== text(after);
}

/** The draft form is editable: a draft invoice (not a credit note, not an opening balance). */
export const editableInvoice = (rec: Pick<Invoice, 'kind' | 'status'> | null): boolean => rec !== null && rec.kind === 'invoice' && rec.status === 'draft';
